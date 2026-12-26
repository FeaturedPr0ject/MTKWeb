import test from "node:test";
import assert from "node:assert/strict";
import { MtkXFlash } from "../src/mtk/xflash.js";

function createTransport() {
  const calls = [];
  return {
    calls,
    async write(data) { calls.push(["write", new Uint8Array(data).byteLength]); },
    async readExact(length) { calls.push(["readExact", length]); return new Uint8Array(length); }
  };
}

test("XFlash storage reads are blocked when memory-read authorization is required", async () => {
  const transport = createTransport();
  const flash = new MtkXFlash(transport, {
    chip: { security: { configurationKnown: true, memoryReadAuth: true } }
  });
  flash.stage2Ready = true;
  flash.storage = {};

  await assert.rejects(
    () => flash.readFlash({ address: 0, length: 512 }),
    /memory-read authorization is required/
  );
  assert.equal(transport.calls.length, 0);
});

test("XFlash storage reads are blocked when security configuration is unknown", async () => {
  const transport = createTransport();
  const flash = new MtkXFlash(transport, { chip: { security: { configurationKnown: false } } });
  flash.stage2Ready = true;
  flash.storage = {};

  await assert.rejects(
    () => flash.readFlash({ address: 0, length: 512 }),
    /security configuration is unknown/
  );
  assert.equal(transport.calls.length, 0);
});

test("XFlash DA Stage 1 upload is blocked by active target protections before USB I/O", async () => {
  const transport = createTransport();
  const flash = new MtkXFlash(transport, {
    chip: { security: { configurationKnown: true, sbc: true } }
  });

  await assert.rejects(
    () => flash.uploadStage1({ initialized: true, info: { chip: {} } }, {}),
    /blocked by target security: SBC/
  );
  assert.equal(transport.calls.length, 0);
});

test("XFlash DA Stage 2 execution is blocked when security is unknown", async () => {
  const transport = createTransport();
  const flash = new MtkXFlash(transport, {
    chip: { security: { configurationKnown: false } }
  });

  await assert.rejects(
    () => flash.bootStage2(),
    /security configuration is unknown/
  );
  assert.equal(transport.calls.length, 0);
});

test("XFlash flash writes remain blocked when memory-write authorization is required", async () => {
  const transport = createTransport();
  const flash = new MtkXFlash(transport, {
    chip: { security: { configurationKnown: true, memoryWriteAuth: true } }
  });
  flash.stage2Ready = true;
  flash.storage = {};

  await assert.rejects(
    () => flash.writeFlash({ confirmed: true, address: 0, data: new Uint8Array(512) }),
    /memory-write authorization/
  );
  assert.equal(transport.calls.length, 0);
});


test("XFlash inherits the verified security context from the Preloader before DA upload", async () => {
  const transport = createTransport();
  const flash = new MtkXFlash(transport);
  const preloader = {
    initialized: true,
    info: {
      chip: {},
      security: { configurationKnown: true, sbc: true }
    }
  };

  await assert.rejects(
    () => flash.uploadStage1(preloader, {}),
    /blocked by target security: SBC/
  );
  assert.equal(transport.calls.length, 0);
});
