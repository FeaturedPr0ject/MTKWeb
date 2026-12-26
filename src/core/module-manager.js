import { validateModuleManifest } from "./module-manifest.js";
import { assertModulePermission } from "./module-permissions.js";
import { ModuleRegistry } from "./module-registry.js";

export class ModuleManager {
  #registry;

  constructor({ registry = new ModuleRegistry() } = {}) {
    this.#registry = registry;
  }

  register(manifestInput) {
    const manifest = validateModuleManifest(manifestInput);
    return this.#registry.register(manifest);
  }

  markLoaded(moduleId) {
    return this.#registry.setState(moduleId, "loaded");
  }

  enable(moduleId) {
    const record = this.#requireRecord(moduleId);
    if (record.state !== "loaded") {
      const error = new Error(`Module "${moduleId}" must be loaded before it can be enabled.`);
      error.code = "MODULE_NOT_LOADED";
      throw error;
    }
    return this.#registry.setState(moduleId, "enabled");
  }

  disable(moduleId) {
    const record = this.#requireRecord(moduleId);
    if (record.state === "disabled") return record;
    if (record.state !== "registered" &&
        record.state !== "loaded" &&
        record.state !== "enabled") {
      const error = new Error(`Module "${moduleId}" cannot be disabled from state "${record.state}".`);
      error.code = "MODULE_DISABLE_INVALID_STATE";
      throw error;
    }
    return this.#registry.setState(moduleId, "disabled");
  }

  markError(moduleId, error) {
    return this.#registry.setState(moduleId, "error", error);
  }

  requirePermission(moduleId, permission) {
    const record = this.#requireRecord(moduleId);
    assertModulePermission(record.manifest, permission);
    return true;
  }

  assertEnabled(moduleId) {
    const record = this.#requireRecord(moduleId);
    if (record.state !== "enabled") {
      const error = new Error(`Module "${moduleId}" is not enabled.`);
      error.code = "MODULE_NOT_ENABLED";
      throw error;
    }
    return record;
  }

  get(moduleId) {
    return this.#registry.get(moduleId);
  }

  list() {
    return this.#registry.list();
  }

  unregister(moduleId) {
    return this.#registry.unregister(moduleId);
  }

  #requireRecord(moduleId) {
    const record = this.#registry.get(moduleId);
    if (!record) {
      const error = new Error(`Module "${moduleId}" is not registered.`);
      error.code = "MODULE_NOT_FOUND";
      throw error;
    }
    return record;
  }
}
