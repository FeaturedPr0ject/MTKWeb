import test from "node:test";
import assert from "node:assert/strict";
import { ModuleManager } from "../src/core/module-manager.js";
import { ModuleApiBridge } from "../src/core/module-bridge.js";
import { createModuleApi, MODULE_API_METHODS } from "../src/core/module-api.js";

function createEnabledModule(permissions = ["device.info", "logger", "progress"]) {
  const manager = new ModuleManager();
  manager.register({
    id: "bridge-test",
    name: "Bridge Test",
    version: "1.0.0",
    runtime: "javascript",
    entry: "index.js",
    permissions
  });
  manager.markLoaded("bridge-test");
  manager.enable("bridge-test");
  return manager;
}

function providers(overrides = {}) {
  const calls = [];
  return {
    calls,
    device: {
      getInfo: async () => ({ vendorId: 0x0e8d, productId: 0x0003 }),
      getChip: async () => ({ name: "Test MTK", hwCode: 0x0717 }),
      getSecurity: async () => ({ available: true, sbc: true }),
      ...overrides.device
    },
    da: {
      connect: async directory => ({ connected: true, directory }),
      configure: async () => ({ configured: true }),
      ...overrides.da
    },
    storage: {
      read: async ({ sectors }) => ({
        data: Buffer.alloc(sectors * 512).toString("base64")
      }),
      ...overrides.storage
    },
    logger: {
      info: async (message, context) => calls.push(["info", message, context]),
      warn: async (message, context) => calls.push(["warn", message, context]),
      error: async (message, context) => calls.push(["error", message, context]),
      ...overrides.logger
    },
    progress: {
      update: async value => calls.push(["progress", value]),
      ...overrides.progress
    }
  };
}

test("exposes only the documented Core API methods", () => {
  assert.deepEqual(MODULE_API_METHODS, [
    "device.getInfo",
    "device.getChip",
    "device.getSecurity",
    "da.connect",
    "da.configure",
    "storage.read",
    "logger.info",
    "logger.warn",
    "logger.error",
    "progress.update"
  ]);
});

test("requires a registered enabled module before using Core APIs", async () => {
  const manager = new ModuleManager();
  manager.register({
    id: "bridge-test",
    name: "Bridge Test",
    version: "1.0.0",
    runtime: "javascript",
    entry: "index.js",
    permissions: ["device.info"]
  });
  const api = createModuleApi({
    moduleManager: manager,
    moduleId: "bridge-test",
    providers: providers()
  });
  await assert.rejects(api.device.getInfo, { code: "MODULE_NOT_ENABLED" });
});

test("checks permission before invoking a provider", async () => {
  const manager = createEnabledModule(["logger"]);
  const source = providers();
  const bridge = new ModuleApiBridge({
    moduleManager: manager,
    moduleId: "bridge-test",
    providers: source
  });
  const result = await bridge.handleMessage({
    type: "request",
    id: "1",
    method: "device.getInfo",
    args: []
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "MODULE_PERMISSION_DENIED");
  assert.equal(source.calls.length, 0);
});

test("returns device metadata through the read-only API", async () => {
  const manager = createEnabledModule();
  const bridge = new ModuleApiBridge({
    moduleManager: manager,
    moduleId: "bridge-test",
    providers: providers()
  });
  const result = await bridge.handleMessage({
    type: "request",
    id: "device-1",
    method: "device.getInfo",
    args: []
  });
  assert.equal(result.ok, true);
  assert.equal(result.id, "device-1");
  assert.deepEqual(result.result, { vendorId: 0x0e8d, productId: 0x0003 });
});

test("does not accept a caller-supplied module identity", async () => {
  const manager = createEnabledModule(["logger"]);
  const bridge = new ModuleApiBridge({
    moduleManager: manager,
    moduleId: "bridge-test",
    providers: providers()
  });
  const result = await bridge.handleMessage({
    type: "request",
    id: "identity-1",
    moduleId: "another-module",
    method: "device.getInfo",
    args: []
  });
  assert.equal(result.error.code, "MODULE_PERMISSION_DENIED");
});

test("rejects unknown methods without invoking providers", async () => {
  const manager = createEnabledModule();
  const source = providers();
  const bridge = new ModuleApiBridge({
    moduleManager: manager,
    moduleId: "bridge-test",
    providers: source
  });
  const result = await bridge.handleMessage({
    type: "request",
    id: "unknown-1",
    method: "device.flash",
    args: []
  });
  assert.equal(result.error.code, "MODULE_RPC_METHOD_NOT_FOUND");
  assert.equal(source.calls.length, 0);
});

test("validates malformed RPC messages and request ids", async () => {
  const manager = createEnabledModule();
  const bridge = new ModuleApiBridge({
    moduleManager: manager,
    moduleId: "bridge-test",
    providers: providers()
  });
  assert.equal((await bridge.handleMessage(null)).error.code, "MODULE_RPC_INVALID_REQUEST");
  assert.equal((await bridge.handleMessage({
    type: "request",
    id: "bad",
    method: "logger.info",
    args: "not-an-array"
  })).error.code, "MODULE_RPC_INVALID_REQUEST");
  assert.equal((await bridge.handleMessage({
    type: "request",
    id: "x".repeat(129),
    method: "device.getInfo",
    args: []
  })).error.code, "MODULE_RPC_INVALID_REQUEST");
});

test("routes logger and progress calls through their permission checks", async () => {
  const manager = createEnabledModule();
  const source = providers();
  const bridge = new ModuleApiBridge({
    moduleManager: manager,
    moduleId: "bridge-test",
    providers: source
  });
  const log = await bridge.handleMessage({
    type: "request",
    id: "log-1",
    method: "logger.info",
    args: ["Read-only inspection started"]
  });
  const progress = await bridge.handleMessage({
    type: "request",
    id: "progress-1",
    method: "progress.update",
    args: [{ percent: 50, message: "Inspecting" }]
  });
  assert.equal(log.ok, true);
  assert.equal(progress.ok, true);
  assert.equal(source.calls.length, 2);
});

test("rejects invalid progress values and oversized log messages", async () => {
  const manager = createEnabledModule();
  const bridge = new ModuleApiBridge({
    moduleManager: manager,
    moduleId: "bridge-test",
    providers: providers()
  });
  const progress = await bridge.handleMessage({
    type: "request",
    id: "progress-bad",
    method: "progress.update",
    args: [{ percent: 101 }]
  });
  const log = await bridge.handleMessage({
    type: "request",
    id: "log-bad",
    method: "logger.info",
    args: ["x".repeat(2001)]
  });
  assert.equal(progress.error.code, "MODULE_API_INVALID_ARGUMENT");
  assert.equal(log.error.code, "MODULE_API_INVALID_ARGUMENT");
});

test("rejects binary and unsafe provider result values", async () => {
  const manager = createEnabledModule();
  const bridge = new ModuleApiBridge({
    moduleManager: manager,
    moduleId: "bridge-test",
    providers: providers({
      device: {
        getInfo: async () => new Uint8Array([1, 2, 3])
      }
    })
  });
  const result = await bridge.handleMessage({
    type: "request",
    id: "unsafe-1",
    method: "device.getInfo",
    args: []
  });
  assert.equal(result.error.code, "MODULE_API_RESULT_INVALID");
});

test("does not expose destructive storage or arbitrary DA command methods", () => {
  const forbidden = [
    "storage.write",
    "storage.erase",
    "da.upload",
    "da.execute",
    "da.flash",
    "device.erase",
    "device.payload"
  ];
  for (const method of forbidden) {
    assert.equal(MODULE_API_METHODS.includes(method), false);
  }
});
