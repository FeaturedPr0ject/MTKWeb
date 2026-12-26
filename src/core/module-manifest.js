import { validateModulePermissions } from "./module-permissions.js";

const MODULE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const VERSION_PATTERN = /^(0|[1-9][0-9]*)[.](0|[1-9][0-9]*)[.](0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:[+][0-9A-Za-z.-]+)?$/;
const INTEGRITY_PATTERN = /^sha256:[a-f0-9]{64}$/;
export const MODULE_PYODIDE_PACKAGES = Object.freeze([
  "pycryptodome"
]);
const PYODIDE_PACKAGE_SET = new Set(MODULE_PYODIDE_PACKAGES);
const ALLOWED_FIELDS = new Set([
  "id",
  "name",
  "version",
  "runtime",
  "entry",
  "permissions",
  "apiVersion",
  "description",
  "integrity",
  "pythonPackages"
]);

function manifestError(message, code = "MODULE_MANIFEST_INVALID") {
  const error = new TypeError(message);
  error.code = code;
  throw error;
}

function validateEntry(entry) {
  if (typeof entry !== "string" || entry.length === 0 || entry.length > 240) {
    throw manifestError("Module entry must be a non-empty relative path.");
  }
  if (entry.startsWith("/") || entry.startsWith("\\") || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(entry)) {
    throw manifestError("Module entry must be a relative path.");
  }

  const segments = entry.replaceAll("\\", "/").split("/");
  if (segments.some(segment => !segment || segment === "." || segment === "..")) {
    throw manifestError("Module entry cannot contain empty, dot, or parent path segments.");
  }
  if (segments.some(segment => segment.startsWith("."))) {
    throw manifestError("Hidden module entry paths are not allowed.");
  }
  return segments.join("/");
}

export function validatePythonPackages(input = []) {
  if (!Array.isArray(input) || input.length > 16) {
    throw manifestError("Python packages must be an array with at most 16 entries.");
  }
  const seen = new Set();
  for (const name of input) {
    if (typeof name !== "string" || !PYODIDE_PACKAGE_SET.has(name)) {
      throw manifestError("Unsupported Pyodide package: " + String(name));
    }
    if (seen.has(name)) {
      throw manifestError("Duplicate Pyodide package: " + name);
    }
    seen.add(name);
  }
  return Object.freeze([...input].sort());
}

export function validateModuleManifest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw manifestError("Module manifest must be a JSON object.");
  }

  for (const key of Object.keys(input)) {
    if (!ALLOWED_FIELDS.has(key)) {
      throw manifestError("Unknown module manifest field: " + key);
    }
  }

  const { id, name, version, runtime, entry } = input;
  if (typeof id !== "string" || !MODULE_ID_PATTERN.test(id)) {
    throw manifestError("Module id must be 2–64 lowercase letters, numbers, dots, underscores, or hyphens.");
  }
  if (typeof name !== "string" || name.trim().length === 0 || name.length > 100) {
    throw manifestError("Module name must contain 1–100 characters.");
  }
  if (typeof version !== "string" || !VERSION_PATTERN.test(version)) {
    throw manifestError("Module version must use semantic versioning.");
  }
  if (runtime !== "javascript" && runtime !== "python") {
    throw manifestError('Module runtime must be "javascript" or "python".');
  }
  if (typeof input.apiVersion !== "undefined" &&
      (!Number.isSafeInteger(input.apiVersion) || input.apiVersion < 1)) {
    throw manifestError("Module apiVersion must be a positive integer.");
  }
  if (typeof input.description !== "undefined" &&
      (typeof input.description !== "string" || input.description.length > 500)) {
    throw manifestError("Module description must be a string of at most 500 characters.");
  }
  if (typeof input.integrity !== "undefined" &&
      (typeof input.integrity !== "string" || !INTEGRITY_PATTERN.test(input.integrity))) {
    throw manifestError("Module integrity must use sha256 followed by 64 lowercase hexadecimal characters.");
  }
  if (runtime !== "python" && input.pythonPackages?.length) {
    throw manifestError("pythonPackages can only be used by Python modules.");
  }

  return Object.freeze({
    id,
    name: name.trim(),
    version,
    runtime,
    entry: validateEntry(entry),
    permissions: validateModulePermissions(input.permissions ?? []),
    pythonPackages: validatePythonPackages(input.pythonPackages ?? []),
    apiVersion: input.apiVersion ?? 1,
    ...(typeof input.description === "string" ? { description: input.description } : {}),
    ...(typeof input.integrity === "string" ? { integrity: input.integrity } : {})
  });
}
