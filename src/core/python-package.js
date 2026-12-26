const DEFAULT_MAX_FILES = 256;
const DEFAULT_MAX_TOTAL_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_FILE_BYTES = 1024 * 1024;
const encoder = new TextEncoder();

function packageError(message, code = "PYTHON_PACKAGE_INVALID") {
  const error = new TypeError(message);
  error.code = code;
  return error;
}

function validatePath(path) {
  if (typeof path !== "string" || path.length === 0 || path.length > 240 ||
      path.startsWith("/") || path.includes("\\") || path.includes(":") || path.includes("\0")) {
    throw packageError("Python package paths must be short relative POSIX paths.");
  }
  const segments = path.split("/");
  if (segments.some(segment =>
    !segment ||
    segment === "." ||
    segment === ".." ||
    segment === "__pycache__" ||
    !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(segment)
  )) {
    throw packageError("Python package path contains an unsupported segment.");
  }
  return path;
}

export function normalizePythonPackage(
  { entry, source, files } = {},
  {
    maxFiles = DEFAULT_MAX_FILES,
    maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES,
    maxFileBytes = DEFAULT_MAX_FILE_BYTES
  } = {}
) {
  const normalizedEntry = validatePath(entry);
  if (typeof source !== "string" || source.length === 0) {
    throw packageError("Python entry source must be a non-empty string.");
  }
  if (!Number.isSafeInteger(maxFiles) || maxFiles < 1 ||
      !Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 1 ||
      !Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1) {
    throw new RangeError("Python package limits must be positive safe integers.");
  }

  const suppliedFiles = files === undefined ? {} : files;
  if (!suppliedFiles || typeof suppliedFiles !== "object" ||
      Array.isArray(suppliedFiles) ||
      (Object.getPrototypeOf(suppliedFiles) !== Object.prototype &&
       Object.getPrototypeOf(suppliedFiles) !== null)) {
    throw packageError("Python package files must be a plain object.");
  }

  const names = Object.keys(suppliedFiles);
  if (names.length > maxFiles) {
    throw packageError("Python package contains too many files.", "PYTHON_PACKAGE_TOO_MANY_FILES");
  }

  const normalized = {};
  let totalBytes = 0;

  for (const name of names.sort()) {
    const path = validatePath(name);
    const content = suppliedFiles[name];
    if (typeof content !== "string") {
      throw packageError("Python package files must contain UTF-8 text.");
    }
    const size = encoder.encode(content).byteLength;
    if (size > maxFileBytes) {
      throw packageError("A Python package file exceeds the per-file size limit.", "PYTHON_PACKAGE_FILE_TOO_LARGE");
    }
    totalBytes += size;
    if (totalBytes > maxTotalBytes) {
      throw packageError("Python package exceeds the total size limit.", "PYTHON_PACKAGE_TOO_LARGE");
    }
    Object.defineProperty(normalized, path, {
      value: content,
      enumerable: true,
      configurable: false,
      writable: false
    });
  }

  if (Object.hasOwn(normalized, normalizedEntry)) {
    if (normalized[normalizedEntry] !== source) {
      throw packageError("Python entry source does not match the entry file.");
    }
  } else {
    const size = encoder.encode(source).byteLength;
    if (size > maxFileBytes) {
      throw packageError("Python entry file exceeds the per-file size limit.", "PYTHON_PACKAGE_FILE_TOO_LARGE");
    }
    totalBytes += size;
    if (totalBytes > maxTotalBytes) {
      throw packageError("Python package exceeds the total size limit.", "PYTHON_PACKAGE_TOO_LARGE");
    }
    Object.defineProperty(normalized, normalizedEntry, {
      value: source,
      enumerable: true,
      configurable: false,
      writable: false
    });
  }

  if (Object.keys(normalized).length > maxFiles) {
    throw packageError("Python package contains too many files.", "PYTHON_PACKAGE_TOO_MANY_FILES");
  }

  return Object.freeze({
    entry: normalizedEntry,
    files: Object.freeze(normalized),
    totalBytes
  });
}

export async function calculatePythonPackageIntegrity(files, subtle = globalThis.crypto?.subtle) {
  if (!files || typeof files !== "object" || Array.isArray(files)) {
    throw packageError("Python package files must be an object.");
  }
  if (!subtle || typeof subtle.digest !== "function") {
    const error = new Error("Web Crypto SHA-256 is unavailable.");
    error.code = "MODULE_CRYPTO_UNAVAILABLE";
    throw error;
  }
  const entries = Object.keys(files).sort().map(path => [path, files[path]]);
  const canonical = JSON.stringify(entries);
  const digest = await subtle.digest("SHA-256", encoder.encode(canonical));
  return "sha256:" + [...new Uint8Array(digest)]
    .map(value => value.toString(16).padStart(2, "0"))
    .join("");
}
