import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { ModuleManager } from "../src/core/module-manager.js";
import { validateModuleManifest } from "../src/core/module-manifest.js";
import {
  ModuleLoader,
  calculateModuleIntegrity
} from "../src/core/module-loader.js";
import {
  calculatePythonPackageIntegrity,
  normalizePythonPackage
} from "../src/core/python-package.js";

class FakeWorker {
  listeners = new Map();
  sent = [];
  terminated = false;

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener);
  }

  postMessage(message) {
    if (this.terminated) throw new Error("Worker terminated");
    this.sent.push(message);
  }

  terminate() {
    this.terminated = true;
  }

  emit(type, data) {
    for (const listener of this.listeners.get(type) ?? []) listener({ data });
  }
}

class ReadyWorker extends FakeWorker {
  postMessage(message) {
    super.postMessage(message);
    if (message?.type === "initialize") {
      queueMicrotask(() => this.emit("message", { type: "ready" }));
    }
  }
}

const source = "export const moduleName = 'verified-module';";

async function createFixture(overrides = {}) {
  const moduleSource = overrides.source ?? source;
  const integrity = await calculateModuleIntegrity(moduleSource, webcrypto.subtle);
  const manifest = {
    id: "verified-module",
    name: "Verified Module",
    version: "1.0.0",
    runtime: "javascript",
    entry: "index.js",
    permissions: ["logger"],
    integrity,
    ...overrides.manifest
  };
  const manager = new ModuleManager();
  const worker = overrides.worker ?? new FakeWorker();
  const loader = new ModuleLoader({
    moduleManager: manager,
    fetchModule: overrides.fetchModule ?? (async () => ({
      manifest,
      source: moduleSource,
      ...(overrides.files === undefined ? {} : { files: overrides.files })
    })),
    workerFactory: overrides.workerFactory ?? (() => worker),
    bridgeFactory: () => ({ handleMessage: async () => ({ ok: true }) }),
    pythonWorkerFactory: overrides.pythonWorkerFactory,
    trustedModules: overrides.trustedModules ?? [{
      id: "verified-module",
      version: manifest.version,
      runtime: manifest.runtime,
      entry: manifest.entry,
      apiVersion: manifest.apiVersion ?? 1,
      permissions: manifest.permissions,
      pythonPackages: manifest.pythonPackages ?? [],
      integrity: manifest.integrity
    }],
    subtle: webcrypto.subtle,
    onPythonConsole: overrides.onPythonConsole,
    ...overrides.loaderOptions
  });
  return { integrity, manifest, manager, worker, loader };
}

test("validates an optional SHA-256 integrity field in the manifest", () => {
  const valid = validateModuleManifest({
    id: "verified-module",
    name: "Verified Module",
    version: "1.0.0",
    runtime: "javascript",
    entry: "index.js",
    integrity: "sha256:" + "a".repeat(64)
  });
  assert.equal(valid.integrity, "sha256:" + "a".repeat(64));
  assert.throws(() => validateModuleManifest({
    id: "verified-module",
    name: "Verified Module",
    version: "1.0.0",
    runtime: "javascript",
    entry: "index.js",
    integrity: "sha256:bad"
  }), { code: "MODULE_MANIFEST_INVALID" });
});

test("calculates a stable SHA-256 integrity value", async () => {
  const first = await calculateModuleIntegrity(source, webcrypto.subtle);
  const second = await calculateModuleIntegrity(source, webcrypto.subtle);
  assert.equal(first, second);
  assert.match(first, /^sha256:[a-f0-9]{64}$/);
});

test("loads only a trusted, integrity-verified JavaScript module into Worker runtime", async () => {
  const { loader, manager, worker, manifest } = await createFixture();
  const loaded = await loader.load("verified-module");
  assert.equal(loaded.manifest.id, manifest.id);
  assert.equal(loaded.runtime.state, "running");
  assert.equal(manager.get("verified-module").state, "enabled");
  assert.equal(loader.list().length, 1);
  assert.equal(worker.terminated, false);
  await loader.unload("verified-module");
  assert.equal(manager.get("verified-module"), null);
  assert.equal(worker.terminated, true);
  assert.equal(loader.list().length, 0);
});

test("rejects a source whose bytes do not match the pinned integrity", async () => {
  const { loader, manager } = await createFixture({
    fetchModule: async () => ({
      manifest: {
        id: "verified-module",
        name: "Verified Module",
        version: "1.0.0",
        runtime: "javascript",
        entry: "index.js",
        permissions: ["logger"],
        integrity: await calculateModuleIntegrity(source, webcrypto.subtle)
      },
      source: source + " "
    })
  });
  await assert.rejects(() => loader.load("verified-module"), {
    code: "MODULE_INTEGRITY_MISMATCH"
  });
  assert.equal(manager.get("verified-module"), null);
});

test("rejects modules that do not match the complete trusted manifest pin", async () => {
  const { loader } = await createFixture({
    trustedModules: [{
      id: "verified-module",
      version: "9.9.9",
      runtime: "javascript",
      entry: "index.js",
      apiVersion: 1,
      permissions: ["logger"],
      integrity: "sha256:" + "b".repeat(64)
    }]
  });
  await assert.rejects(() => loader.load("verified-module"), {
    code: "MODULE_NOT_TRUSTED"
  });
});

test("rejects manifest permission escalation beyond the trusted pin", async () => {
  const integrity = await calculateModuleIntegrity(source, webcrypto.subtle);
  const { loader } = await createFixture({
    manifest: { permissions: ["logger", "storage.read"] },
    trustedModules: [{
      id: "verified-module",
      version: "1.0.0",
      runtime: "javascript",
      entry: "index.js",
      apiVersion: 1,
      permissions: ["logger"],
      pythonPackages: [],
      integrity
    }]
  });
  await assert.rejects(() => loader.load("verified-module"), {
    code: "MODULE_NOT_TRUSTED"
  });
});

test("rejects path traversal before registering the module", async () => {
  const { loader, manager } = await createFixture({
    manifest: { entry: "../outside.js" }
  });
  await assert.rejects(() => loader.load("verified-module"), {
    code: "MODULE_MANIFEST_INVALID"
  });
  assert.equal(manager.get("verified-module"), null);
});

test("loads a trusted Python module through the Pyodide Worker runtime", async () => {
  const worker = new ReadyWorker();
  const { loader, manager } = await createFixture({
    source: "print('hello from python')",
    worker,
    manifest: { runtime: "python", entry: "main.py" },
    pythonWorkerFactory: () => worker
  });
  const loaded = await loader.load("verified-module");
  assert.equal(loaded.manifest.runtime, "python");
  assert.equal(loaded.runtime.state, "running");
  assert.equal(manager.get("verified-module").state, "enabled");
  assert.equal(worker.sent[0].entry, "main.py");
  assert.deepEqual(worker.sent[0].files, { "main.py": "print('hello from python')" });
  await loader.unload("verified-module");
  assert.equal(worker.terminated, true);
});

test("loads an integrity-pinned Python package with multiple importable files", async () => {
  const source = "from sample.helper import value\nprint(value)";
  const files = {
    "sample/__init__.py": "",
    "sample/helper.py": "value = 42"
  };
  const normalized = normalizePythonPackage({
    entry: "main.py",
    source,
    files
  });
  const integrity = await calculatePythonPackageIntegrity(normalized.files, webcrypto.subtle);
  const worker = new ReadyWorker();
  const output = [];
  const { loader } = await createFixture({
    source,
    files,
    worker,
    manifest: {
      runtime: "python",
      entry: "main.py",
      permissions: ["logger"],
      pythonPackages: ["pycryptodome"],
      integrity
    },
    trustedModules: [{
      id: "verified-module",
      version: "1.0.0",
      runtime: "python",
      entry: "main.py",
      apiVersion: 1,
      permissions: ["logger"],
      pythonPackages: ["pycryptodome"],
      integrity
    }],
    pythonWorkerFactory: () => worker,
    onPythonConsole: event => output.push(event)
  });
  const loaded = await loader.load("verified-module");
  assert.equal(loaded.runtime.state, "running");
  assert.equal(worker.sent[0].entry, "main.py");
  assert.deepEqual(worker.sent[0].pythonPackages, ["pycryptodome"]);
  assert.equal(worker.sent[0].files["sample/helper.py"], "value = 42");
  worker.emit("message", { type: "console", stream: "stdout", text: "42" });
  assert.deepEqual(output, [{
    moduleId: "verified-module",
    stream: "stdout",
    text: "42"
  }]);
  await loader.unload("verified-module");
});

test("rejects a modified file inside a multi-file Python package", async () => {
  const source = "from helper import value";
  const files = { "helper.py": "value = 1" };
  const normalized = normalizePythonPackage({
    entry: "main.py",
    source,
    files
  });
  const integrity = await calculatePythonPackageIntegrity(normalized.files, webcrypto.subtle);
  const { loader } = await createFixture({
    source,
    files: { "helper.py": "value = 2" },
    manifest: {
      runtime: "python",
      entry: "main.py",
      integrity
    },
    trustedModules: [{
      id: "verified-module",
      version: "1.0.0",
      runtime: "python",
      entry: "main.py",
      apiVersion: 1,
      permissions: ["logger"],
      integrity
    }]
  });
  await assert.rejects(() => loader.load("verified-module"), {
    code: "MODULE_INTEGRITY_MISMATCH"
  });
});

test("rejects API version mismatches", async () => {
  const { loader } = await createFixture({
    manifest: { apiVersion: 2 }
  });
  await assert.rejects(() => loader.load("verified-module"), {
    code: "MODULE_API_VERSION_UNSUPPORTED"
  });
});

test("rejects oversized module source before starting a Worker", async () => {
  const { loader } = await createFixture({
    loaderOptions: { maxSourceBytes: 10 }
  });
  await assert.rejects(() => loader.load("verified-module"), {
    code: "MODULE_SOURCE_TOO_LARGE"
  });
});

test("unloads all active modules and is idempotent for missing modules", async () => {
  const { loader } = await createFixture();
  await loader.load("verified-module");
  assert.deepEqual(await loader.unloadAll(), [true]);
  assert.equal(await loader.unload("verified-module"), false);
});
