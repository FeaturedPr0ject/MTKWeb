const DEFAULT_REQUEST_TIMEOUT_MS = 5000;
const DEFAULT_MAX_PENDING_REQUESTS = 32;
const MAX_REQUEST_ID_LENGTH = 128;

function runtimeError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isWorkerLike(worker) {
  return worker &&
    typeof worker.postMessage === "function" &&
    typeof worker.terminate === "function" &&
    typeof worker.addEventListener === "function" &&
    typeof worker.removeEventListener === "function";
}

export class JavaScriptModuleRuntime {
  #manager;
  #moduleId;
  #bridge;
  #workerFactory;
  #timeoutMs;
  #maxPending;
  #onState;
  #onError;
  #worker = null;
  #state = "stopped";
  #pending = 0;
  #generation = 0;
  #listeners = null;

  constructor({
    moduleManager,
    moduleId,
    bridge,
    workerFactory,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    maxPendingRequests = DEFAULT_MAX_PENDING_REQUESTS,
    onState = () => {},
    onError = () => {}
  } = {}) {
    if (!moduleManager || typeof moduleManager.assertEnabled !== "function" ||
        typeof moduleManager.get !== "function" || typeof moduleManager.markError !== "function") {
      throw new TypeError("A compatible ModuleManager is required.");
    }
    if (typeof moduleId !== "string" || moduleId.length === 0) {
      throw new TypeError("A module id is required.");
    }
    if (!bridge || typeof bridge.handleMessage !== "function") {
      throw new TypeError("A compatible ModuleApiBridge is required.");
    }
    if (typeof workerFactory !== "function") {
      throw new TypeError("A Worker factory is required.");
    }
    if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs > 120000) {
      throw new RangeError("requestTimeoutMs must be between 1 and 120000.");
    }
    if (!Number.isSafeInteger(maxPendingRequests) || maxPendingRequests < 1 || maxPendingRequests > 1024) {
      throw new RangeError("maxPendingRequests must be between 1 and 1024.");
    }

    this.#manager = moduleManager;
    this.#moduleId = moduleId;
    this.#bridge = bridge;
    this.#workerFactory = workerFactory;
    this.#timeoutMs = requestTimeoutMs;
    this.#maxPending = maxPendingRequests;
    this.#onState = onState;
    this.#onError = onError;
  }

  get state() {
    return this.#state;
  }

  get pendingRequests() {
    return this.#pending;
  }

  async start() {
    if (this.#state !== "stopped") {
      throw runtimeError("JavaScript runtime is not stopped.", "MODULE_RUNTIME_INVALID_STATE");
    }

    this.#manager.assertEnabled(this.#moduleId);
    const record = this.#manager.get(this.#moduleId);
    if (record?.manifest?.runtime !== "javascript") {
      throw runtimeError("Module does not use the JavaScript runtime.", "MODULE_RUNTIME_UNSUPPORTED");
    }

    this.#setState("starting");
    const generation = ++this.#generation;
    let worker;

    try {
      worker = this.#workerFactory(record.manifest);
      if (!isWorkerLike(worker)) {
        throw runtimeError("Worker factory returned an invalid Worker.", "MODULE_RUNTIME_WORKER_INVALID");
      }
      if (generation !== this.#generation || this.#state !== "starting") {
        worker.terminate();
        return false;
      }

      this.#worker = worker;
      this.#listeners = {
        message: event => this.#handleMessage(event, generation),
        error: event => this.#fail(
          runtimeError(event?.message || "Module Worker crashed.", "MODULE_RUNTIME_WORKER_ERROR"),
          generation
        ),
        messageerror: () => this.#fail(
          runtimeError("Module Worker message could not be deserialized.", "MODULE_RUNTIME_MESSAGE_ERROR"),
          generation
        )
      };
      worker.addEventListener("message", this.#listeners.message);
      worker.addEventListener("error", this.#listeners.error);
      worker.addEventListener("messageerror", this.#listeners.messageerror);
      this.#setState("running");
      return true;
    } catch (error) {
      if (worker && isWorkerLike(worker)) worker.terminate();
      this.#worker = null;
      this.#listeners = null;
      this.#setState("failed");
      this.#notifyError(error);
      this.#markModuleError(error);
      throw error;
    }
  }

  async stop() {
    if (this.#state === "stopped") return false;
    ++this.#generation;
    this.#detachWorker();
    this.#pending = 0;

    const record = this.#manager.get(this.#moduleId);
    if (record?.state === "enabled") {
      this.#manager.disable(this.#moduleId);
    }

    this.#setState("stopped");
    return true;
  }

  #handleMessage(event, generation) {
    if (this.#state !== "running" || generation !== this.#generation) return;
    const worker = this.#worker;

    if (this.#pending >= this.#maxPending) {
      this.#postResponse(worker, {
        type: "response",
        id: typeof event?.data?.id === "string" ? event.data.id.slice(0, MAX_REQUEST_ID_LENGTH) : null,
        ok: false,
        error: {
          code: "MODULE_RPC_BUSY",
          message: "Module runtime has too many pending requests."
        }
      });
      return;
    }

    this.#pending += 1;
    let settled = false;
    const finish = response => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      this.#pending = Math.max(0, this.#pending - 1);
      if (this.#state === "running" && generation === this.#generation && worker === this.#worker) {
        this.#postResponse(worker, response);
      }
    };

    const timer = setTimeout(() => {
      finish({
        type: "response",
        id: typeof event?.data?.id === "string" ? event.data.id.slice(0, MAX_REQUEST_ID_LENGTH) : null,
        ok: false,
        error: {
          code: "MODULE_RPC_TIMEOUT",
          message: "Core API request timed out."
        }
      });
    }, this.#timeoutMs);

    Promise.resolve()
      .then(() => this.#bridge.handleMessage(event?.data))
      .then(finish)
      .catch(error => finish({
        type: "response",
        id: typeof event?.data?.id === "string" ? event.data.id.slice(0, MAX_REQUEST_ID_LENGTH) : null,
        ok: false,
        error: {
          code: "MODULE_RUNTIME_BRIDGE_ERROR",
          message: typeof error?.message === "string" ? error.message.slice(0, 2000) : "Core API bridge failed."
        }
      }));
  }

  #postResponse(worker, response) {
    try {
      worker.postMessage(response);
    } catch (error) {
      this.#fail(runtimeError("Failed to post a Core API response to the Worker.", "MODULE_RUNTIME_POST_MESSAGE_FAILED"), this.#generation);
    }
  }

  #fail(error, generation) {
    if (generation !== this.#generation || this.#state === "failed" || this.#state === "stopped") return;
    ++this.#generation;
    this.#detachWorker();
    this.#pending = 0;
    this.#setState("failed");
    this.#notifyError(error);
    this.#markModuleError(error);
  }

  #markModuleError(error) {
    try {
      if (this.#manager.get(this.#moduleId)?.state === "enabled") {
        this.#manager.markError(this.#moduleId, error);
      }
    } catch (markError) {
      this.#notifyError(markError);
    }
  }

  #detachWorker() {
    const worker = this.#worker;
    const listeners = this.#listeners;
    this.#worker = null;
    this.#listeners = null;
    if (!worker) return;

    if (listeners) {
      worker.removeEventListener("message", listeners.message);
      worker.removeEventListener("error", listeners.error);
      worker.removeEventListener("messageerror", listeners.messageerror);
    }
    worker.terminate();
  }

  #setState(state) {
    this.#state = state;
    try {
      this.#onState(state, this.#moduleId);
    } catch {}
  }

  #notifyError(error) {
    try {
      this.#onError(error, this.#moduleId);
    } catch {}
  }
}

export function createModuleWorkerApi(port, { requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS } = {}) {
  if (!port || typeof port.postMessage !== "function" ||
      typeof port.addEventListener !== "function" ||
      typeof port.removeEventListener !== "function") {
    throw new TypeError("A Worker message port is required.");
  }
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs > 120000) {
    throw new RangeError("requestTimeoutMs must be between 1 and 120000.");
  }

  let sequence = 0;
  let disposed = false;
  const pending = new Map();

  const onMessage = event => {
    const message = event?.data;
    if (!message || message.type !== "response" ||
        typeof message.id !== "string" || !pending.has(message.id)) return;

    const request = pending.get(message.id);
    pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.ok === true) {
      request.resolve(message.result);
    } else {
      const error = new Error(
        typeof message.error?.message === "string" ? message.error.message : "Core API request failed."
      );
      error.code = typeof message.error?.code === "string" ? message.error.code : "MODULE_API_ERROR";
      request.reject(error);
    }
  };

  port.addEventListener("message", onMessage);

  function call(method, args = []) {
    if (disposed) return Promise.reject(runtimeError("Module Worker API client is disposed.", "MODULE_RPC_CLIENT_DISPOSED"));
    if (pending.size >= DEFAULT_MAX_PENDING_REQUESTS) {
      return Promise.reject(runtimeError("Too many pending Core API requests.", "MODULE_RPC_BUSY"));
    }

    sequence += 1;
    const id = "module-" + sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(runtimeError("Core API request timed out.", "MODULE_RPC_TIMEOUT"));
      }, requestTimeoutMs);
      pending.set(id, { resolve, reject, timer });

      try {
        port.postMessage({ type: "request", id, method, args });
      } catch {
        clearTimeout(timer);
        pending.delete(id);
        reject(runtimeError("Could not send Core API request.", "MODULE_RPC_POST_MESSAGE_FAILED"));
      }
    });
  }

  return Object.freeze({
    device: Object.freeze({
      getInfo: () => call("device.getInfo"),
      getChip: () => call("device.getChip"),
      getSecurity: () => call("device.getSecurity")
    }),
    logger: Object.freeze({
      info: (message, context) => call("logger.info", [message, context]),
      warn: (message, context) => call("logger.warn", [message, context]),
      error: (message, context) => call("logger.error", [message, context])
    }),
    progress: Object.freeze({
      update: value => call("progress.update", [value])
    }),
    dispose() {
      if (disposed) return;
      disposed = true;
      port.removeEventListener("message", onMessage);
      for (const request of pending.values()) {
        clearTimeout(request.timer);
        request.reject(runtimeError("Module Worker API client was disposed.", "MODULE_RPC_CLIENT_DISPOSED"));
      }
      pending.clear();
    }
  });
}
