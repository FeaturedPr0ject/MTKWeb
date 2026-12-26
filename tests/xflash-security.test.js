import test from "node:test";
import assert from "node:assert/strict";
import { MtkXFlash } from "../src/mtk/xflash.js";

function createTransport() {
  const calls = [];
  return {
    calls,
    async runExclusive(operation) { return operation(); },
    async write(data) { calls.push(["write", new Uint8Array(data).byteLength]); },
    async readExact(length) { calls.push(["readExact", length]); return new Uint8Array(length); }
  };
}

test("XFlash storage reads are blocked when memory-read authorization is required", async () => {
  const transport = createTransport();
  const flash = new MtkXFlash(transport, {
    readOnly: false,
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
  const flash = new MtkXFlash(transport, { readOnly: false, chip: { security: { configurationKnown: false } } });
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
    readOnly: false,
    chip: { security: { configurationKnown: true, sbc: true } }
  });

  await assert.rejects(
    () => flash.uploadStage1({
      initialized: true,
      info: { chip: {}, security: { configurationKnown: true, sbc: true } }
    }, {}),
    /blocked by target security: SBC/
  );
  assert.equal(transport.calls.length, 0);
});

test("XFlash DA Stage 2 execution is blocked when security is unknown", async () => {
  const transport = createTransport();
  const flash = new MtkXFlash(transport, {
    readOnly: false,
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
    readOnly: false,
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
  const flash = new MtkXFlash(transport, {
    readOnly: false,
    security: { configurationKnown: true, sbc: false }
  });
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


test("XFlash defaults to read-only and blocks confirmed flash writes and erases", async () => {
  const transport = createTransport();
  const flash = new MtkXFlash(transport, {
    security: { configurationKnown: true, sbc: false, sla: false, daa: false, certificateRequired: false, memoryWriteAuth: false }
  });
  flash.stage2Ready = true;
  flash.storage = { flashType: "emmc", emmc: { blockSize: 512, userSize: 4096 } };

  await assert.rejects(
    () => flash.writeFlash({ confirmed: true, address: 0, data: new Uint8Array(512) }),
    /Read-only XFlash session/
  );
  await assert.rejects(
    () => flash.eraseFlash({ confirmed: true, address: 0, length: 512 }),
    /Read-only XFlash session/
  );
  assert.equal(transport.calls.length, 0);
});

test("sendEmi requires Stage 1 readiness and verified write authorization", async () => {
  const transport = createTransport();
  const flash = new MtkXFlash(transport, {
    readOnly: false,
    security: { configurationKnown: true, sbc: false, sla: false, daa: false, certificateRequired: false, memoryWriteAuth: false }
  });

  await assert.rejects(() => flash.sendEmi(new Uint8Array([1])), /Stage 1 must be ready/);
  assert.equal(transport.calls.length, 0);

  flash.stage1Ready = true;
  flash.security.configurationKnown = false;
  await assert.rejects(() => flash.sendEmi(new Uint8Array([1])), /security configuration is unknown/);
  assert.equal(transport.calls.length, 0);
});

test("XFlash refreshes its canonical security context from each Preloader", async () => {
  const transport = createTransport();
  const flash = new MtkXFlash(transport, {
    readOnly: false,
    security: { configurationKnown: true, sbc: false }
  });
  const preloader = {
    initialized: true,
    info: { chip: {}, security: { configurationKnown: true, sbc: true } }
  };

  await assert.rejects(() => flash.uploadStage1(preloader, {}), /blocked by target security: SBC/);
  assert.equal(flash.security, preloader.info.security);
  assert.equal(transport.calls.length, 0);
});

test("XFlash flash reads use the canonical security context only", async () => {
  const transport = createTransport();
  const flash = new MtkXFlash(transport, {
    security: { configurationKnown: true, memoryReadAuth: false }
  });
  flash.stage2Ready = true;
  flash.storage = {};
  flash.resolveStorage = () => ({ storage: 1, partType: 1, capacity: 2, length: 2 });
  flash.beginRead = async () => {};
  let frame = 0;
  flash.readFrame = async () => {
    frame++;
    return { data: frame === 1 ? new Uint8Array([7, 8]) : new Uint8Array(4) };
  };
  flash.acknowledge = async () => {};

  const result = await flash.readFlash({ address: 0, length: 2 });
  assert.deepEqual(Array.from(result), [7, 8]);
});

test("failed Stage 2 storage discovery leaves stage2Ready false and clears stale storage", async () => {
  const transport = createTransport();
  const flash = new MtkXFlash(transport, {
    readOnly: false,
    security: { configurationKnown: true, sbc: false, sla: false, daa: false, certificateRequired: false, memoryWriteAuth: false }
  });
  flash.stage1Ready = true;
  flash.stage2Data = new Uint8Array([1]);
  flash.stage2Address = 0x200000;
  flash.bootTo = async () => true;
  flash.sendDeviceControl = async () => new Uint8Array([112, 114, 101, 108, 111, 97, 100, 101, 114]);
  flash.readStatus = async () => 0;
  flash.getStorageInfo = async () => ({ flashType: "emmc" });
  flash.getPacketLength = async () => { throw new Error("mock packet length failure"); };

  await assert.rejects(() => flash.bootStage2(), /mock packet length failure/);
  assert.equal(flash.stage2Ready, false);
  assert.equal(flash.storage, null);
  assert.deepEqual(flash.packetLength, { write: 0x10000, read: 0x100000 });
});

test("a failed new Stage 1 attempt clears all previous stage state", async () => {
  const flash = new MtkXFlash(createTransport(), {
    readOnly: false,
    security: { configurationKnown: true, sbc: false, sla: false, daa: false, certificateRequired: false, memoryWriteAuth: false }
  });
  flash.stage1Ready = true;
  flash.stage2Ready = true;
  flash.stage2Address = 0x200000;
  flash.stage2Size = 128;
  flash.stage2Data = new Uint8Array([1, 2, 3]);
  flash.connectionAgent = "preloader";
  flash.storage = { flashType: "emmc" };

  await assert.rejects(() => flash.uploadStage1(null, null), /Preloader must be initialized/);
  assert.equal(flash.stage1Ready, false);
  assert.equal(flash.stage2Ready, false);
  assert.equal(flash.stage2Address, null);
  assert.equal(flash.stage2Size, 0);
  assert.equal(flash.stage2Data, null);
  assert.equal(flash.connectionAgent, null);
  assert.equal(flash.storage, null);
  assert.equal(flash.stage1InFlight, false);
});

test("Stage 2 initialization rejects concurrent attempts and clears partial state on failure", async () => {
  const flash = new MtkXFlash(createTransport(), {
    readOnly: false,
    security: { configurationKnown: true, sbc: false, sla: false, daa: false, certificateRequired: false, memoryWriteAuth: false }
  });
  flash.stage1Ready = true;
  flash.stage2Data = new Uint8Array([1, 2, 3]);
  flash.stage2Address = 0x200000;
  flash.stage2Ready = true;
  flash.storage = { flashType: "emmc" };
  flash.connectionAgent = "stale";
  let releaseFirst;
  const gate = new Promise(resolve => { releaseFirst = resolve; });
  let calls = 0;
  flash.sendDeviceControl = async () => {
    calls++;
    if (calls === 1) await gate;
    if (calls === 3) return new TextEncoder().encode("preloader");
    return new Uint8Array();
  };
  flash.readStatus = async () => 0;
  flash.bootTo = async () => { throw new Error("mock Stage 2 boot failure"); };

  const first = flash.bootStage2();
  await new Promise(resolve => setTimeout(resolve, 0));
  await assert.rejects(() => flash.bootStage2(), /already in progress/);
  releaseFirst();
  await assert.rejects(() => first, /mock Stage 2 boot failure/);

  assert.equal(flash.stage2Ready, false);
  assert.equal(flash.storage, null);
  assert.equal(flash.connectionAgent, null);
  assert.equal(flash.stage2InFlight, false);
});
