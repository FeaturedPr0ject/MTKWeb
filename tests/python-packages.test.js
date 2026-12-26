import test from "node:test";
import assert from "node:assert/strict";
import { validateModuleManifest } from "../src/core/module-manifest.js";

function manifest(overrides = {}) {
  return {
    id: "python-tools",
    name: "Python Tools",
    version: "1.0.0",
    runtime: "python",
    entry: "main.py",
    permissions: [],
    ...overrides
  };
}

test("accepts the Pyodide-built pycryptodome package", () => {
  const result = validateModuleManifest(manifest({
    pythonPackages: ["pycryptodome"]
  }));
  assert.deepEqual(result.pythonPackages, ["pycryptodome"]);
  assert.equal(Object.isFrozen(result.pythonPackages), true);
});

test("defaults Python package dependencies to an empty frozen list", () => {
  const result = validateModuleManifest(manifest());
  assert.deepEqual(result.pythonPackages, []);
  assert.equal(Object.isFrozen(result.pythonPackages), true);
});

test("rejects packages that are not in the pinned Pyodide allowlist", () => {
  assert.throws(() => validateModuleManifest(manifest({
    pythonPackages: ["capstone"]
  })), { code: "MODULE_MANIFEST_INVALID" });
});

test("rejects duplicate and excessive Python package declarations", () => {
  assert.throws(() => validateModuleManifest(manifest({
    pythonPackages: ["pycryptodome", "pycryptodome"]
  })), { code: "MODULE_MANIFEST_INVALID" });
  assert.throws(() => validateModuleManifest(manifest({
    pythonPackages: Array(17).fill("pycryptodome")
  })), { code: "MODULE_MANIFEST_INVALID" });
});

test("does not allow Python package dependencies on JavaScript modules", () => {
  assert.throws(() => validateModuleManifest(manifest({
    runtime: "javascript",
    entry: "index.js",
    pythonPackages: ["pycryptodome"]
  })), { code: "MODULE_MANIFEST_INVALID" });
});
