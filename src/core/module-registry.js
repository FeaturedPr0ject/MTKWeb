const VALID_STATES = new Set([
  "registered",
  "loaded",
  "enabled",
  "disabled",
  "error"
]);

const TRANSITIONS = Object.freeze({
  registered: new Set(["loaded", "disabled", "error"]),
  loaded: new Set(["enabled", "disabled", "error"]),
  enabled: new Set(["disabled", "error"]),
  disabled: new Set(["loaded", "error"]),
  error: new Set()
});

function stateError(from, to) {
  const error = new Error(`Invalid module state transition: ${from} -> ${to}`);
  error.code = "MODULE_STATE_TRANSITION_INVALID";
  return error;
}

function snapshot(record) {
  return Object.freeze({
    manifest: record.manifest,
    state: record.state,
    error: record.error
  });
}

export class ModuleRegistry {
  #records = new Map();

  register(manifest) {
    if (this.#records.has(manifest.id)) {
      const error = new Error(`Module "${manifest.id}" is already registered.`);
      error.code = "MODULE_ALREADY_REGISTERED";
      throw error;
    }

    const record = {
      manifest,
      state: "registered",
      error: null
    };
    this.#records.set(manifest.id, record);
    return snapshot(record);
  }

  get(moduleId) {
    const record = this.#records.get(moduleId);
    return record ? snapshot(record) : null;
  }

  list() {
    return [...this.#records.values()].map(snapshot);
  }

  setState(moduleId, nextState, error = null) {
    const record = this.#records.get(moduleId);
    if (!record) {
      const missing = new Error(`Module "${moduleId}" is not registered.`);
      missing.code = "MODULE_NOT_FOUND";
      throw missing;
    }
    if (!VALID_STATES.has(nextState) || !TRANSITIONS[record.state].has(nextState)) {
      throw stateError(record.state, nextState);
    }
    if (nextState === "error" && !(error instanceof Error)) {
      throw new TypeError("An Error instance is required when setting module state to error.");
    }

    record.state = nextState;
    record.error = nextState === "error"
      ? Object.freeze({ name: error.name, message: error.message, code: error.code ?? null })
      : null;
    return snapshot(record);
  }

  unregister(moduleId) {
    const record = this.#records.get(moduleId);
    if (!record) return false;
    if (record.state === "enabled") {
      const error = new Error("Disable a module before unregistering it.");
      error.code = "MODULE_MUST_BE_DISABLED";
      throw error;
    }
    return this.#records.delete(moduleId);
  }
}
