import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { ModuleManager } from "../src/core/module-manager.js";
import { validateModuleManifest } from "../src/core/module-manifest.js";
import {
  ModuleLoader,
  calculateModuleIntegrity
} from "../src/core/module-loader.js";

class FakeWorker {
  listeners = new Map();
  terminated = false;

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener);
  }

  postMessage() {
    if (this.terminated) throw new Error("Worker terminated");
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
    fetchModule: overrides.fetchModule ?? (async () => ({ manifest, source: moduleSource })),
    workerFactory: overrides.workerFactory ?? (() => worker),
    bridgeFactory: () => ({ handleMessage: async () => ({ ok: true }) }),
    pythonWorkerFactory: overrides.pythonWorkerFactory,
    trustedModules: overrides.trustedModules ?? [{
      id: "verified-module",
      version: "1.0.0",
      integrity
    }],
    subtle: webcrypto.subtle,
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

test("rejects modules that are not present in the trust pin set", async () => {
  const { loader } = await createFixture({
    trustedModules: [{
      id: "verified-module",
      version: "9.9.9",
      integrity: "sha256:" + "b".repeat(64)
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
  await loader.unload("verified-module");
  assert.equal(worker.terminated, true);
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
