import test from "node:test";
import assert from "node:assert/strict";
import {
  validateModuleManifest
} from "../src/core/module-manifest.js";
import {
  ModulePermissionError,
  MODULE_PERMISSIONS
} from "../src/core/module-permissions.js";
import { ModuleManager } from "../src/core/module-manager.js";

function manifest(overrides = {}) {
  return {
    id: "sample-module",
    name: "Sample Module",
    version: "1.0.0",
    runtime: "javascript",
    entry: "index.js",
    permissions: ["logger"],
    ...overrides
  };
}

test("validates and freezes a JavaScript module manifest", () => {
  const result = validateModuleManifest(manifest());
  assert.equal(result.id, "sample-module");
  assert.equal(result.runtime, "javascript");
  assert.equal(result.apiVersion, 1);
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.permissions));
});

test("accepts the Python runtime without loading Python code", () => {
  const result = validateModuleManifest(manifest({
    runtime: "python",
    entry: "main.py"
  }));
  assert.equal(result.runtime, "python");
});

test("rejects invalid ids, runtimes, versions, and entry traversal", () => {
  assert.throws(() => validateModuleManifest(manifest({ id: "Bad ID" })), {
    code: "MODULE_MANIFEST_INVALID"
  });
  assert.throws(() => validateModuleManifest(manifest({ runtime: "wasm" })), {
    code: "MODULE_MANIFEST_INVALID"
  });
  assert.throws(() => validateModuleManifest(manifest({ version: "latest" })), {
    code: "MODULE_MANIFEST_INVALID"
  });
  assert.throws(() => validateModuleManifest(manifest({ entry: "../outside.js" })), {
    code: "MODULE_MANIFEST_INVALID"
  });
  assert.throws(() => validateModuleManifest(manifest({ entry: "/root.js" })), {
    code: "MODULE_MANIFEST_INVALID"
  });
});

test("rejects unknown manifest fields and unknown permissions", () => {
  assert.throws(() => validateModuleManifest(manifest({ arbitrary: true })), {
    code: "MODULE_MANIFEST_INVALID"
  });
  assert.throws(() => validateModuleManifest(manifest({
    permissions: ["device.flash"]
  })), {
    code: "MODULE_PERMISSION_INVALID"
  });
  assert.throws(() => validateModuleManifest(manifest({
    permissions: ["logger", "logger"]
  })), {
    code: "MODULE_PERMISSION_DUPLICATE"
  });
  assert.ok(MODULE_PERMISSIONS.includes("device.info"));
});

test("registers modules and rejects duplicate ids", () => {
  const manager = new ModuleManager();
  assert.equal(manager.register(manifest()).state, "registered");
  assert.throws(() => manager.register(manifest()), {
    code: "MODULE_ALREADY_REGISTERED"
  });
  assert.equal(manager.list().length, 1);
});

test("enforces the module lifecycle", () => {
  const manager = new ModuleManager();
  manager.register(manifest());
  assert.throws(() => manager.enable("sample-module"), {
    code: "MODULE_NOT_LOADED"
  });
  assert.equal(manager.markLoaded("sample-module").state, "loaded");
  assert.equal(manager.enable("sample-module").state, "enabled");
  assert.throws(() => manager.unregister("sample-module"), {
    code: "MODULE_MUST_BE_DISABLED"
  });
  assert.equal(manager.disable("sample-module").state, "disabled");
  assert.equal(manager.unregister("sample-module"), true);
  assert.equal(manager.get("sample-module"), null);
});

test("enforces declared permissions", () => {
  const manager = new ModuleManager();
  manager.register(manifest({ permissions: ["logger", "device.info"] }));
  assert.equal(manager.requirePermission("sample-module", "device.info"), true);
  assert.throws(() => manager.requirePermission("sample-module", "device.security.read"),
    ModulePermissionError);
});

test("records module errors without losing manifest metadata", () => {
  const manager = new ModuleManager();
  manager.register(manifest());
  const failure = new Error("Synthetic runtime failure");
  failure.code = "RUNTIME_FAILED";
  const record = manager.markError("sample-module", failure);
  assert.equal(record.state, "error");
  assert.equal(record.error.code, "RUNTIME_FAILED");
  assert.equal(manager.get("sample-module").manifest.id, "sample-module");
});

test("rejects invalid state transitions", () => {
  const manager = new ModuleManager();
  manager.register(manifest());
  assert.throws(() => manager.enable("sample-module"), {
    code: "MODULE_NOT_LOADED"
  });
  assert.throws(() => manager.markLoaded("missing-module"), {
    code: "MODULE_NOT_FOUND"
  });
});
