import { validatePythonPackages } from "./module-manifest.js";

const DEFAULT_START_TIMEOUT_MS = 30000;
const DEFAULT_REQUEST_TIMEOUT_MS = 5000;

function pythonRuntimeError(message, code) {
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

function normalizeStartPayload(input) {
  if (typeof input === "string") {
    if (!input.trim()) throw pythonRuntimeError("Python source is empty.", "MODULE_SOURCE_INVALID");
    return { source: input };
  }
  if (!input || typeof input !== "object" ||
      typeof input.entry !== "string" ||
      !input.files || typeof input.files !== "object" || Array.isArray(input.files)) {
    throw pythonRuntimeError("Python package payload is invalid.", "PYTHON_PACKAGE_INVALID");
  }
  const source = input.files[input.entry];
  if (typeof source !== "string" || !source.trim()) {
    throw pythonRuntimeError("Python package entry file is missing or empty.", "PYTHON_PACKAGE_INVALID");
  }
  return {
    source,
    entry: input.entry,
    files: input.files
  };
}

export class PythonModuleRuntime {
  #manager;
  #moduleId;
  #bridge;
  #workerFactory;
  #pyodideIndexURL;
  #startTimeoutMs;
  #requestTimeoutMs;
  #pythonPackages;
  #onConsole;
  #onComplete;
  #onError;
  #worker = null;
  #listeners = null;
  #state = "stopped";
  #pending = 0;
  #startTimer = null;
  #readyResolve = null;
  #readyReject = null;
  #generation = 0;

  constructor({
    moduleManager,
    moduleId,
    bridge,
    workerFactory,
    pyodideIndexURL = "https://cdn.jsdelivr.net/pyodide/v0.27.7/full/",
    startTimeoutMs = DEFAULT_START_TIMEOUT_MS,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    pythonPackages = [],
    onConsole = () => {},
    onComplete = () => {},
    onError = () => {}
  } = {}) {
    if (!moduleManager || typeof moduleManager.assertEnabled !== "function" ||
        typeof moduleManager.get !== "function" || typeof moduleManager.markError !== "function") {
      throw new TypeError("A compatible ModuleManager is required.");
    }
    if (typeof moduleId !== "string" || !moduleId) throw new TypeError("A module id is required.");
    if (!bridge || typeof bridge.handleMessage !== "function") throw new TypeError("A Core API bridge is required.");
    if (typeof workerFactory !== "function") throw new TypeError("A Python Worker factory is required.");
    if (typeof pyodideIndexURL !== "string" || !/^https:\/\//.test(pyodideIndexURL)) {
      throw new TypeError("Pyodide index URL must use HTTPS.");
    }
    if (!Number.isSafeInteger(startTimeoutMs) || startTimeoutMs < 1000 || startTimeoutMs > 120000) {
      throw new RangeError("startTimeoutMs must be between 1000 and 120000.");
    }
    if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs > 120000) {
      throw new RangeError("requestTimeoutMs must be between 1 and 120000.");
    }
    if (typeof onConsole !== "function") throw new TypeError("onConsole must be a function.");
    if (typeof onComplete !== "function") throw new TypeError("onComplete must be a function.");
    if (typeof onError !== "function") throw new TypeError("onError must be a function.");
    this.#manager = moduleManager;
    this.#moduleId = moduleId;
    this.#bridge = bridge;
    this.#workerFactory = workerFactory;
    this.#pyodideIndexURL = pyodideIndexURL.endsWith("/") ? pyodideIndexURL : pyodideIndexURL + "/";
    this.#startTimeoutMs = startTimeoutMs;
    this.#requestTimeoutMs = requestTimeoutMs;
    this.#pythonPackages = validatePythonPackages(pythonPackages);
    this.#onConsole = onConsole;
    this.#onComplete = onComplete;
    this.#onError = onError;
  }

  get state() { return this.#state; }
  get pendingRequests() { return this.#pending; }

  async start(input) {
    if (this.#state !== "stopped") throw pythonRuntimeError("Python runtime is not stopped.", "MODULE_RUNTIME_INVALID_STATE");
    const payload = normalizeStartPayload(input);
    this.#manager.assertEnabled(this.#moduleId);
    const record = this.#manager.get(this.#moduleId);
    if (record?.manifest?.runtime !== "python") {
      throw pythonRuntimeError("Module does not use the Python runtime.", "MODULE_RUNTIME_UNSUPPORTED");
    }

    this.#state = "starting";
    const generation = ++this.#generation;
    let worker;
    try {
      worker = this.#workerFactory(Object.freeze({
        moduleId: this.#moduleId,
        pyodideIndexURL: this.#pyodideIndexURL
      }));
      if (!isWorkerLike(worker)) throw pythonRuntimeError("Python Worker factory returned an invalid Worker.", "MODULE_RUNTIME_WORKER_INVALID");
      this.#worker = worker;
      this.#listeners = {
        message: event => this.#handleMessage(event, generation),
        error: event => this.#fail(pythonRuntimeError(event?.message || "Python Worker crashed.", "MODULE_RUNTIME_WORKER_ERROR"), generation),
        messageerror: () => this.#fail(pythonRuntimeError("Python Worker message could not be deserialized.", "MODULE_RUNTIME_MESSAGE_ERROR"), generation)
      };
      worker.addEventListener("message", this.#listeners.message);
      worker.addEventListener("error", this.#listeners.error);
      worker.addEventListener("messageerror", this.#listeners.messageerror);

      const ready = new Promise((resolve, reject) => {
        this.#readyResolve = resolve;
        this.#readyReject = reject;
        this.#startTimer = setTimeout(() => {
          reject(pythonRuntimeError("Pyodide initialization timed out.", "PYTHON_RUNTIME_START_TIMEOUT"));
        }, this.#startTimeoutMs);
      });
      worker.postMessage({
        type: "initialize",
        ...payload,
        pyodideIndexURL: this.#pyodideIndexURL,
        pythonPackages: this.#pythonPackages
      });
      await ready;
      if (generation !== this.#generation || this.#state !== "starting") {
        throw pythonRuntimeError("Python runtime startup was canceled.", "MODULE_RUNTIME_START_CANCELED");
      }
      this.#state = "running";
      return true;
    } catch (error) {
      clearTimeout(this.#startTimer);
      this.#detachWorker();
      this.#state = "failed";
      this.#markError(error);
      throw error;
    } finally {
      this.#readyResolve = null;
      this.#readyReject = null;
    }
  }

  async stop() {
    if (this.#state === "stopped") return false;
    ++this.#generation;
    clearTimeout(this.#startTimer);
    this.#readyReject?.(pythonRuntimeError("Python runtime stopped during startup.", "MODULE_RUNTIME_START_CANCELED"));
    this.#detachWorker();
    this.#pending = 0;
    if (this.#manager.get(this.#moduleId)?.state === "enabled") this.#manager.disable(this.#moduleId);
    this.#state = "stopped";
    return true;
  }

  #handleMessage(event, generation) {
    if (generation !== this.#generation) return;
    const message = event?.data;
    if (message?.type === "ready" && this.#state === "starting") {
      clearTimeout(this.#startTimer);
      this.#readyResolve?.(true);
      return;
    }
    if (message?.type === "completed") {
      try { this.#onComplete(); } catch {}
      return;
    }
    if (message?.type === "console") {
      if ((message.stream === "stdout" || message.stream === "stderr") &&
          typeof message.text === "string") {
        try {
          this.#onConsole(Object.freeze({
            stream: message.stream,
            text: message.text.slice(0, 8192)
          }));
        } catch {}
      }
      return;
    }
    if (message?.type === "runtime-error") {
      const error = pythonRuntimeError(
        typeof message.message === "string" ? message.message.slice(0, 2000) : "Python module failed.",
        typeof message.code === "string" ? message.code : "PYTHON_RUNTIME_ERROR"
      );
      if (this.#state === "starting") {
        try { this.#onError(error); } catch {}
        this.#readyReject?.(error);
      } else {
        this.#fail(error, generation);
      }
      return;
    }
    if (message?.type !== "request" || this.#state !== "running") return;
    if (this.#pending >= 32) {
      this.#worker.postMessage({ type: "response", id: message.id, ok: false, error: { code: "MODULE_RPC_BUSY", message: "Too many pending requests." } });
      return;
    }
    this.#pending++;
    let settled = false;
    const finish = response => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      this.#pending = Math.max(0, this.#pending - 1);
      if (generation === this.#generation && this.#worker) this.#worker.postMessage(response);
    };
    const timer = setTimeout(() => finish({
      type: "response",
      id: message.id,
      ok: false,
      error: { code: "MODULE_RPC_TIMEOUT", message: "Core API request timed out." }
    }), this.#requestTimeoutMs);
    Promise.resolve(this.#bridge.handleMessage(message))
      .then(finish)
      .catch(error => finish({
        type: "response",
        id: message.id,
        ok: false,
        error: { code: "MODULE_RUNTIME_BRIDGE_ERROR", message: String(error?.message || "Core API bridge failed.").slice(0, 2000) }
      }));
  }

  #fail(error, generation) {
    if (generation !== this.#generation || this.#state === "failed" || this.#state === "stopped") return;
    ++this.#generation;
    this.#readyReject?.(error);
    this.#detachWorker();
    this.#pending = 0;
    this.#state = "failed";
    this.#markError(error);
    try { this.#onError(error); } catch {}
  }

  #markError(error) {
    try {
      if (this.#manager.get(this.#moduleId)?.state === "enabled") this.#manager.markError(this.#moduleId, error);
    } catch {}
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
}
