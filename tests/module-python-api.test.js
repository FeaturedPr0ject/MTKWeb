import test from "node:test";
import assert from "node:assert/strict";
import { ModuleManager } from "../src/core/module-manager.js";
import { ModuleApiBridge } from "../src/core/module-bridge.js";

function setup({ permissions = ["device.da.session", "storage.read"], providers = {} } = {}) {
  const manager = new ModuleManager();
  manager.register({
    id: "python-mtkclient",
    name: "Python MTKClient Compatibility",
    version: "1.0.0",
    runtime: "python",
    entry: "main.py",
    permissions
  });
  manager.markLoaded("python-mtkclient");
  manager.enable("python-mtkclient");
  const bridge = new ModuleApiBridge({
    moduleManager: manager,
    moduleId: "python-mtkclient",
    providers: {
      da: {
        connect: async directory => ({ connected: true, directory }),
        configure: async () => ({ configured: true })
      },
      storage: {
        read: async ({ sectors }) => ({
          data: Buffer.alloc(sectors * 512, 0x5a).toString("base64")
        })
      },
      ...providers
    }
  });
  return { manager, bridge };
}

async function request(bridge, method, args = []) {
  return bridge.handleMessage({
    type: "request",
    id: "python-test-1",
    method,
    args
  });
}

test("routes DA connection and configuration through explicit host providers", async () => {
  const { bridge } = setup();
  const connected = await request(bridge, "da.connect", ["."]);
  const configured = await request(bridge, "da.configure");
  assert.equal(connected.ok, true);
  assert.deepEqual(connected.result, { connected: true, directory: "." });
  assert.equal(configured.ok, true);
  assert.deepEqual(configured.result, { configured: true });
});

test("reads a bounded user-storage block as validated base64", async () => {
  const { bridge } = setup();
  const result = await request(bridge, "storage.read", [{
    start: 12,
    sectors: 2,
    parttype: "user"
  }]);
  assert.equal(result.ok, true);
  assert.equal(result.result.byteLength, 1024);
  assert.equal(Buffer.from(result.result.data, "base64").byteLength, 1024);
});

test("rejects DA access when the module lacks the DA session permission", async () => {
  const { bridge } = setup({ permissions: ["storage.read"] });
  const result = await request(bridge, "da.connect", ["."]);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "MODULE_PERMISSION_DENIED");
});

test("rejects storage reads without permission or beyond the chunk bound", async () => {
  const denied = setup({ permissions: ["device.da.session"] });
  const deniedResult = await request(denied.bridge, "storage.read", [{
    start: 0,
    sectors: 1,
    parttype: "user"
  }]);
  assert.equal(deniedResult.error.code, "MODULE_PERMISSION_DENIED");

  const allowed = setup();
  const oversized = await request(allowed.bridge, "storage.read", [{
    start: 0,
    sectors: 2049,
    parttype: "user"
  }]);
  assert.equal(oversized.error.code, "MODULE_API_INVALID_ARGUMENT");
});

test("rejects unsupported partition types and malformed provider data", async () => {
  const { bridge } = setup();
  const wrongPart = await request(bridge, "storage.read", [{
    start: 0,
    sectors: 1,
    parttype: "boot1"
  }]);
  assert.equal(wrongPart.error.code, "MODULE_API_INVALID_ARGUMENT");

  const malformed = setup({
    providers: {
      storage: {
        read: async () => ({ data: "not-base64" })
      }
    }
  });
  const result = await request(malformed.bridge, "storage.read", [{
    start: 0,
    sectors: 1,
    parttype: "user"
  }]);
  assert.equal(result.error.code, "MODULE_API_RESULT_INVALID");
});

test("does not expose storage write, erase, or arbitrary DA command methods", () => {
  const { bridge } = setup();
  assert.equal(bridge.allowedMethods.includes("storage.read"), true);
  assert.equal(bridge.allowedMethods.includes("storage.write"), false);
  assert.equal(bridge.allowedMethods.includes("device.erase"), false);
  assert.equal(bridge.allowedMethods.includes("da.execute"), false);
});
