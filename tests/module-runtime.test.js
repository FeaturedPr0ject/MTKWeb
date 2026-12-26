import test from "node:test";
import assert from "node:assert/strict";
import { ModuleManager } from "../src/core/module-manager.js";
import { ModuleApiBridge } from "../src/core/module-bridge.js";
import {
  JavaScriptModuleRuntime,
  createModuleWorkerApi
} from "../src/core/module-runtime.js";

class FakeWorker {
  listeners = new Map();
  sent = [];
  terminated = false;

  addEventListener(type, listener) {
    const entries = this.listeners.get(type) ?? new Set();
    entries.add(listener);
    this.listeners.set(type, entries);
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
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data, message: type === "error" ? "synthetic worker failure" : undefined });
    }
  }
}

function setup({ permissions = ["device.info", "logger", "progress"], worker = new FakeWorker(), bridge } = {}) {
  const manager = new ModuleManager();
  manager.register({
    id: "runtime-test",
    name: "Runtime Test",
    version: "1.0.0",
    runtime: "javascript",
    entry: "index.js",
    permissions
  });
  manager.markLoaded("runtime-test");
  manager.enable("runtime-test");
  const apiBridge = bridge ?? new ModuleApiBridge({
    moduleManager: manager,
    moduleId: "runtime-test",
    providers: {
      device: {
        getInfo: async () => ({ vendorId: 0x0e8d, productId: 0x0003 }),
        getChip: async () => ({ hwCode: 0x0717 }),
        getSecurity: async () => ({ available: true })
      },
      logger: { info: async () => true, warn: async () => true, error: async () => true },
      progress: { update: async () => true }
    }
  });
  const runtime = new JavaScriptModuleRuntime({
    moduleManager: manager,
    moduleId: "runtime-test",
    bridge: apiBridge,
    workerFactory: () => worker,
    requestTimeoutMs: 30
  });
  return { manager, runtime, worker };
}

test("starts an enabled JavaScript module in a Worker", async () => {
  const { runtime, worker } = setup();
  assert.equal(await runtime.start(), true);
  assert.equal(runtime.state, "running");
  assert.equal(worker.terminated, false);
  await runtime.stop();
  assert.equal(runtime.state, "stopped");
  assert.equal(worker.terminated, true);
});

test("rejects starting a module that is not enabled", async () => {
  const { manager, runtime } = setup();
  manager.disable("runtime-test");
  await assert.rejects(() => runtime.start(), { code: "MODULE_NOT_ENABLED" });
});

test("rejects a non-JavaScript module", async () => {
  const manager = new ModuleManager();
  manager.register({
    id: "runtime-test",
    name: "Runtime Test",
    version: "1.0.0",
    runtime: "python",
    entry: "main.py",
    permissions: []
  });
  manager.markLoaded("runtime-test");
  manager.enable("runtime-test");
  const runtime = new JavaScriptModuleRuntime({
    moduleManager: manager,
    moduleId: "runtime-test",
    bridge: { handleMessage: async () => ({}) },
    workerFactory: () => new FakeWorker()
  });
  await assert.rejects(() => runtime.start(), { code: "MODULE_RUNTIME_UNSUPPORTED" });
});

test("routes Worker RPC requests through the fixed Core API bridge", async () => {
  const { runtime, worker } = setup();
  await runtime.start();
  worker.emit("message", {
    type: "request",
    id: "read-1",
    method: "device.getInfo",
    args: []
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(worker.sent[0], {
    type: "response",
    id: "read-1",
    ok: true,
    result: { vendorId: 0x0e8d, productId: 0x0003 }
  });
  await runtime.stop();
});

test("rejects unknown methods through the bridge", async () => {
  const { runtime, worker } = setup();
  await runtime.start();
  worker.emit("message", {
    type: "request",
    id: "write-1",
    method: "device.erase",
    args: []
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(worker.sent[0].error.code, "MODULE_RPC_METHOD_NOT_FOUND");
  await runtime.stop();
});

test("returns a timeout response when a Core API provider stalls", async () => {
  const { runtime, worker } = setup({
    bridge: { handleMessage: () => new Promise(() => {}) }
  });
  await runtime.start();
  worker.emit("message", {
    type: "request",
    id: "slow-1",
    method: "device.getInfo",
    args: []
  });
  await new Promise(resolve => setTimeout(resolve, 45));
  assert.equal(worker.sent[0].error.code, "MODULE_RPC_TIMEOUT");
  assert.equal(runtime.pendingRequests, 0);
  await runtime.stop();
});

test("terminates and marks the module failed after a Worker crash", async () => {
  const { manager, runtime, worker } = setup();
  await runtime.start();
  worker.emit("error");
  assert.equal(runtime.state, "failed");
  assert.equal(worker.terminated, true);
  assert.equal(manager.get("runtime-test").state, "error");
});

test("cleans up the Worker and disables the module on stop", async () => {
  const { manager, runtime, worker } = setup();
  await runtime.start();
  assert.equal(await runtime.stop(), true);
  assert.equal(manager.get("runtime-test").state, "disabled");
  assert.equal(worker.terminated, true);
  assert.equal(await runtime.stop(), false);
});

class FakePort {
  listeners = new Set();
  sent = [];

  addEventListener(type, listener) {
    if (type === "message") this.listeners.add(listener);
  }

  removeEventListener(type, listener) {
    if (type === "message") this.listeners.delete(listener);
  }

  postMessage(message) {
    this.sent.push(message);
  }

  emit(message) {
    for (const listener of this.listeners) listener({ data: message });
  }
}

test("Worker API client sends RPC and resolves the matching response", async () => {
  const port = new FakePort();
  const api = createModuleWorkerApi(port);
  const resultPromise = api.device.getChip();
  assert.equal(port.sent[0].method, "device.getChip");
  port.emit({
    type: "response",
    id: port.sent[0].id,
    ok: true,
    result: { hwCode: 0x0717 }
  });
  assert.deepEqual(await resultPromise, { hwCode: 0x0717 });
  api.dispose();
  assert.equal(port.listeners.size, 0);
});

test("Worker API client rejects remote errors and pending calls on disposal", async () => {
  const port = new FakePort();
  const api = createModuleWorkerApi(port);
  const failure = api.device.getInfo();
  port.emit({
    type: "response",
    id: port.sent[0].id,
    ok: false,
    error: { code: "MODULE_PERMISSION_DENIED", message: "Denied" }
  });
  await assert.rejects(failure, { code: "MODULE_PERMISSION_DENIED" });

  const pending = api.device.getChip();
  api.dispose();
  await assert.rejects(pending, { code: "MODULE_RPC_CLIENT_DISPOSED" });
});
