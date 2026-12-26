export const MODULE_PERMISSIONS = Object.freeze([
  "device.info",
  "device.security.read",
  "device.da.session",
  "storage.read",
  "logger",
  "progress"
]);

const permissionSet = new Set(MODULE_PERMISSIONS);

export class ModulePermissionError extends Error {
  constructor(permission, moduleId) {
    super(`Module "${moduleId}" does not have permission "${permission}".`);
    this.name = "ModulePermissionError";
    this.code = "MODULE_PERMISSION_DENIED";
    this.permission = permission;
    this.moduleId = moduleId;
  }
}

export function validateModulePermissions(permissions) {
  if (!Array.isArray(permissions)) {
    throw new TypeError("Module permissions must be an array.");
  }

  const seen = new Set();
  for (const permission of permissions) {
    if (typeof permission !== "string" || !permissionSet.has(permission)) {
      const error = new TypeError(`Unsupported module permission: ${String(permission)}`);
      error.code = "MODULE_PERMISSION_INVALID";
      throw error;
    }
    if (seen.has(permission)) {
      const error = new TypeError(`Duplicate module permission: ${permission}`);
      error.code = "MODULE_PERMISSION_DUPLICATE";
      throw error;
    }
    seen.add(permission);
  }

  return Object.freeze([...permissions]);
}

export function hasModulePermission(manifest, permission) {
  return Boolean(manifest?.permissions?.includes(permission));
}

export function assertModulePermission(manifest, permission) {
  if (!hasModulePermission(manifest, permission)) {
    throw new ModulePermissionError(permission, manifest?.id ?? "unknown");
  }
}
