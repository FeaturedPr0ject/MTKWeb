import {
  createModuleApi,
  MODULE_API_METHODS,
  serializeModuleApiError
} from "./module-api.js";

const MAX_REQUEST_ID_LENGTH = 128;
const MAX_ARGUMENTS = 4;

function response(id, ok, payload) {
  return Object.freeze({
    type: "response",
    id,
    ok,
    ...(ok ? { result: payload } : { error: payload })
  });
}

export class ModuleApiBridge {
  #moduleId;
  #api;
  #methods;

  constructor({ moduleManager, moduleId, providers = {} } = {}) {
    this.#moduleId = moduleId;
    this.#api = createModuleApi({ moduleManager, moduleId, providers });
    this.#methods = new Map([
      ["device.getInfo", () => this.#api.device.getInfo()],
      ["device.getChip", () => this.#api.device.getChip()],
      ["device.getSecurity", () => this.#api.device.getSecurity()],
      ["da.connect", args => this.#api.da.connect(args[0])],
      ["da.configure", () => this.#api.da.configure()],
      ["storage.read", args => this.#api.storage.read(args[0])],
      ["logger.info", args => this.#api.logger.info(args[0], args[1])],
      ["logger.warn", args => this.#api.logger.warn(args[0], args[1])],
      ["logger.error", args => this.#api.logger.error(args[0], args[1])],
      ["progress.update", args => this.#api.progress.update(args[0])]
    ]);
  }

  get moduleId() {
    return this.#moduleId;
  }

  get allowedMethods() {
    return MODULE_API_METHODS;
  }

  async handleMessage(message) {
    const id = message?.id;
    if (typeof id !== "string" || id.length === 0 || id.length > MAX_REQUEST_ID_LENGTH) {
      return response(null, false, {
        code: "MODULE_RPC_INVALID_REQUEST",
        message: "Request id must be a non-empty string of at most 128 characters."
      });
    }

    if (!message || message.type !== "request" ||
        typeof message.method !== "string" ||
        !Array.isArray(message.args) ||
        message.args.length > MAX_ARGUMENTS) {
      return response(id, false, {
        code: "MODULE_RPC_INVALID_REQUEST",
        message: "Invalid module RPC request."
      });
    }

    const handler = this.#methods.get(message.method);
    if (!handler) {
      return response(id, false, {
        code: "MODULE_RPC_METHOD_NOT_FOUND",
        message: "Requested Core API method is not available."
      });
    }

    try {
      const result = await handler(message.args);
      return response(id, true, result);
    } catch (error) {
      return response(id, false, serializeModuleApiError(error));
    }
  }
}
