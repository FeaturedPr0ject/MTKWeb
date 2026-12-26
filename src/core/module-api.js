import { assertModulePermission } from "./module-permissions.js";

const MAX_TEXT_LENGTH = 2000;
const MAX_CONTEXT_DEPTH = 8;
const MAX_CONTEXT_KEYS = 128;
const MAX_ARRAY_LENGTH = 256;
const MAX_VALUE_STRING_LENGTH = 8192;
const STORAGE_SECTOR_SIZE = 512;
const MAX_STORAGE_READ_SECTORS = 2048;

function apiError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function requireFunction(value, name) {
  if (typeof value !== "function") {
    throw new TypeError(`Core provider "${name}" is not configured.`);
  }
  return value;
}

function requireText(value, name, maxLength = MAX_TEXT_LENGTH) {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) {
    throw apiError(`${name} must be a non-empty string of at most ${maxLength} characters.`, "MODULE_API_INVALID_ARGUMENT");
  }
  return value;
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validateStorageReadResult(value, expectedBytes) {
  if (!isPlainObject(value) || typeof value.data !== "string") {
    throw apiError("Storage provider must return a base64 data string.", "MODULE_API_RESULT_INVALID");
  }
  const data = value.data;
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) {
    throw apiError("Storage provider returned invalid base64 data.", "MODULE_API_RESULT_INVALID");
  }
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  const decodedBytes = data.length / 4 * 3 - padding;
  if (decodedBytes !== expectedBytes) {
    throw apiError("Storage provider returned an unexpected byte count.", "MODULE_API_RESULT_INVALID");
  }
  return Object.freeze({ data, byteLength: expectedBytes });
}

function sanitizeValue(value, depth = 0, seen = new WeakSet()) {
  if (depth > MAX_CONTEXT_DEPTH) {
    throw apiError("Core API result exceeds the maximum nesting depth.", "MODULE_API_RESULT_INVALID");
  }
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value.length > MAX_VALUE_STRING_LENGTH) {
      throw apiError("Core API result contains an oversized string.", "MODULE_API_RESULT_INVALID");
    }
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw apiError("Core API result contains a non-finite number.", "MODULE_API_RESULT_INVALID");
    }
    return value;
  }
  if (typeof value !== "object" || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    throw apiError("Core API result contains an unsupported value.", "MODULE_API_RESULT_INVALID");
  }
  if (seen.has(value)) {
    throw apiError("Core API result contains a circular reference.", "MODULE_API_RESULT_INVALID");
  }

  seen.add(value);
  let output;
  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY_LENGTH) {
      throw apiError("Core API result array is too large.", "MODULE_API_RESULT_INVALID");
    }
    output = value.map(item => sanitizeValue(item, depth + 1, seen));
  } else {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw apiError("Core API result must contain only plain objects.", "MODULE_API_RESULT_INVALID");
    }
    const entries = Object.entries(value);
    if (entries.length > MAX_CONTEXT_KEYS) {
      throw apiError("Core API result object has too many properties.", "MODULE_API_RESULT_INVALID");
    }
    output = {};
    for (const [key, item] of entries) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        throw apiError("Core API result contains a forbidden property name.", "MODULE_API_RESULT_INVALID");
      }
      output[key] = sanitizeValue(item, depth + 1, seen);
    }
  }
  seen.delete(value);
  return output;
}

function sanitizeError(error) {
  return Object.freeze({
    code: typeof error?.code === "string" ? error.code : "MODULE_API_ERROR",
    message: typeof error?.message === "string"
      ? error.message.slice(0, MAX_TEXT_LENGTH)
      : "Core API request failed."
  });
}

export function createModuleApi({ moduleManager, moduleId, providers = {} } = {}) {
  if (!moduleManager || typeof moduleManager.assertEnabled !== "function" ||
      typeof moduleManager.requirePermission !== "function") {
    throw new TypeError("A compatible ModuleManager is required.");
  }
  if (typeof moduleId !== "string" || moduleId.length === 0) {
    throw new TypeError("A module id is required.");
  }

  const device = providers.device ?? {};
  const da = providers.da ?? {};
  const storage = providers.storage ?? {};
  const logger = providers.logger ?? {};
  const progress = providers.progress ?? {};

  function authorize(permission) {
    moduleManager.assertEnabled(moduleId);
    moduleManager.requirePermission(moduleId, permission);
  }

  async function deviceCall(permission, providerName, args = []) {
    authorize(permission);
    const provider = requireFunction(device[providerName], `device.${providerName}`);
    return sanitizeValue(await provider(...args));
  }

  async function daCall(providerName, args = []) {
    authorize("device.da.session");
    const provider = requireFunction(da[providerName], `da.${providerName}`);
    return sanitizeValue(await provider(...args));
  }

  async function logCall(level, message, context) {
    authorize("logger");
    const text = requireText(message, "Log message");
    const safeContext = context === undefined ? undefined : sanitizeValue(context);
    const writer = requireFunction(logger[level], `logger.${level}`);
    await writer(text, safeContext);
    return true;
  }

  return Object.freeze({
    device: Object.freeze({
      getInfo: () => deviceCall("device.info", "getInfo"),
      getChip: () => deviceCall("device.info", "getChip"),
      getSecurity: () => deviceCall("device.security.read", "getSecurity")
    }),
    da: Object.freeze({
      connect: async directory => {
        const safeDirectory = directory === undefined ? "." : requireText(directory, "DA working directory", 240);
        return daCall("connect", [safeDirectory]);
      },
      configure: () => daCall("configure")
    }),
    storage: Object.freeze({
      read: async ({ start, sectors, parttype = "user" } = {}) => {
        authorize("storage.read");
        if (!Number.isSafeInteger(start) || start < 0) {
          throw apiError("Storage start sector must be a non-negative safe integer.", "MODULE_API_INVALID_ARGUMENT");
        }
        if (!Number.isSafeInteger(sectors) || sectors < 1 || sectors > MAX_STORAGE_READ_SECTORS) {
          throw apiError(`Storage reads are limited to 1–${MAX_STORAGE_READ_SECTORS} sectors per request.`, "MODULE_API_INVALID_ARGUMENT");
        }
        if (parttype !== "user") {
          throw apiError("Only the user storage region is available through this API.", "MODULE_API_INVALID_ARGUMENT");
        }
        const reader = requireFunction(storage.read, "storage.read");
        const expectedBytes = sectors * STORAGE_SECTOR_SIZE;
        const addressBytes = start * STORAGE_SECTOR_SIZE;
        if (!Number.isSafeInteger(addressBytes) ||
            !Number.isSafeInteger(addressBytes + expectedBytes)) {
          throw apiError("Storage byte range exceeds the safe integer limit.", "MODULE_API_INVALID_ARGUMENT");
        }
        const result = await reader({ start, sectors, parttype });
        return validateStorageReadResult(result, expectedBytes);
      }
    }),
    logger: Object.freeze({
      info: (message, context) => logCall("info", message, context),
      warn: (message, context) => logCall("warn", message, context),
      error: (message, context) => logCall("error", message, context)
    }),
    progress: Object.freeze({
      update: async ({ percent, message } = {}) => {
        authorize("progress");
        if (typeof percent !== "number" || !Number.isFinite(percent) ||
            percent < 0 || percent > 100) {
          throw apiError("Progress percent must be between 0 and 100.", "MODULE_API_INVALID_ARGUMENT");
        }
        const safeMessage = message === undefined
          ? undefined
          : requireText(message, "Progress message", 500);
        const update = requireFunction(progress.update, "progress.update");
        await update({ percent, ...(safeMessage === undefined ? {} : { message: safeMessage }) });
        return true;
      }
    })
  });
}

export const MODULE_API_METHODS = Object.freeze([
  "device.getInfo",
  "device.getChip",
  "device.getSecurity",
  "da.connect",
  "da.configure",
  "storage.read",
  "logger.info",
  "logger.warn",
  "logger.error",
  "progress.update"
]);

export function serializeModuleApiError(error) {
  return sanitizeError(error);
}
