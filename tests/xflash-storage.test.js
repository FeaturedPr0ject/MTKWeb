import test from "node:test";
import assert from "node:assert/strict";
import { MtkXFlash, XFLASH_PARTITIONS, XFLASH_STORAGE } from "../src/mtk/xflash.js";

function makeFlash(storage, options = {}) {
  const calls = { beginRead: 0, acknowledge: 0, io: 0 };
  const transport = {
    async runExclusive(operation) { return operation(); },
    async write() { calls.io++; },
    async readExact() { calls.io++; return new Uint8Array(); }
  };
  const flash = new MtkXFlash(transport, {
    security: { configurationKnown: true, memoryReadAuth: false },
    ...options
  });
  flash.stage2Ready = true;
  flash.storage = storage;
  flash.beginRead = async () => { calls.beginRead++; };
  flash.acknowledge = async () => { calls.acknowledge++; };
  return { flash, calls };
}

test("eMMC partitions resolve to their reported capacities and protocol IDs", () => {
  const { flash } = makeFlash({
    flashType: "emmc",
    emmc: {
      userSize: 4096, boot1Size: 1024, boot2Size: 2048, rpmbSize: 512,
      gp1Size: 128, gp2Size: 256, gp3Size: 384, gp4Size: 448
    }
  });
  assert.deepEqual(flash.resolveStorage("user", 512), {
    storage: XFLASH_STORAGE.EMMC, partType: XFLASH_PARTITIONS.EMMC_USER, capacity: 4096, length: 512
  });
  assert.equal(flash.resolveStorage("boot1").capacity, 1024);
  assert.equal(flash.resolveStorage("boot2").capacity, 2048);
  assert.equal(flash.resolveStorage("rpmb").capacity, 512);
  assert.equal(flash.resolveStorage("gp1").capacity, 128);
  assert.equal(flash.resolveStorage("gp2").capacity, 256);
  assert.equal(flash.resolveStorage("gp3").capacity, 384);
  assert.equal(flash.resolveStorage("gp4").capacity, 448);
  assert.throws(() => flash.resolveStorage("unknown"), /Unsupported eMMC partition/);
});

test("eMMC zero-capacity partitions, including RPMB, are rejected", () => {
  const { flash } = makeFlash({
    flashType: "emmc",
    emmc: { userSize: 4096, boot1Size: 0, boot2Size: 0, rpmbSize: 0, gp1Size: 0, gp2Size: 0, gp3Size: 0, gp4Size: 0 }
  });
  for (const partition of ["boot1", "boot2", "rpmb", "gp1", "gp2", "gp3", "gp4"]) {
    assert.throws(() => flash.resolveStorage(partition), /invalid or zero capacity/);
  }
});

test("UFS LU0, LU1 and LU2 map correctly while unverified LU3 is explicitly unavailable", () => {
  const { flash } = makeFlash({
    flashType: "ufs",
    ufs: { lu0Size: 8192, lu1Size: 1024, lu2Size: 2048, blockSize: 4096 }
  });
  assert.equal(flash.resolveStorage("user").partType, XFLASH_PARTITIONS.UFS_USER);
  assert.equal(flash.resolveStorage("lu0").capacity, 8192);
  assert.equal(flash.resolveStorage("boot1").partType, XFLASH_PARTITIONS.UFS_BOOT1);
  assert.equal(flash.resolveStorage("lu1").capacity, 1024);
  assert.equal(flash.resolveStorage("boot2").partType, XFLASH_PARTITIONS.UFS_BOOT2);
  assert.equal(flash.resolveStorage("lu2").capacity, 2048);
  assert.throws(() => flash.resolveStorage("rpmb"), /LU3\/RPMB capacity is not available/);
  assert.throws(() => flash.resolveStorage("lu3"), /LU3\/RPMB capacity is not available/);
});

test("UFS logical units with zero capacity are rejected", () => {
  const { flash } = makeFlash({
    flashType: "ufs",
    ufs: { lu0Size: 0, lu1Size: 1024, lu2Size: 2048 }
  });
  assert.throws(() => flash.resolveStorage("user"), /invalid or zero capacity/);
});

test("raw NAND and NOR reads remain disabled until protocol semantics are verified", () => {
  const nand = makeFlash({
    flashType: "nand",
    nand: { totalSize: 8192, availableSize: 4096, pageSize: 2048, badBlockTableExists: true }
  }).flash;
  const nor = makeFlash({
    flashType: "nor",
    nor: { availableSize: 8192, pageSize: 256 }
  }).flash;
  assert.throws(() => nand.resolveStorage("user", 512), /Raw NAND reads are disabled/);
  assert.throws(() => nor.resolveStorage("user", 512), /Raw NOR reads are disabled/);
});

test("NAND and NOR zero available capacity are rejected when raw-read capability is enabled", () => {
  const nand = makeFlash({
    flashType: "nand",
    nand: { totalSize: 8192, availableSize: 0, supportsRawRead: true }
  }).flash;
  const nor = makeFlash({
    flashType: "nor",
    nor: { availableSize: 0, supportsRawRead: true }
  }).flash;
  assert.throws(() => nand.resolveStorage("user"), /invalid or zero capacity/);
  assert.throws(() => nor.resolveStorage("user"), /invalid or zero capacity/);
});

test("four-byte READ_DATA payload is treated as data, not an intermediate status", async () => {
  const { flash, calls } = makeFlash({
    flashType: "emmc",
    emmc: { userSize: 4096 }
  });
  const frames = [
    { dataType: 0, data: new Uint8Array([1, 2, 3, 4]) },
    { dataType: 1, data: new Uint8Array([0, 0, 0, 0]) }
  ];
  flash.readFrame = async () => frames.shift();
  const data = await flash.readFlash({ partition: "user", address: 0, length: 4 });
  assert.deepEqual(data, new Uint8Array([1, 2, 3, 4]));
  assert.equal(calls.acknowledge, 1);
});

test("oversized READ_DATA packet is rejected before ACK", async () => {
  const { flash, calls } = makeFlash({
    flashType: "emmc",
    emmc: { userSize: 4096 }
  });
  flash.readFrame = async () => ({ dataType: 0, data: new Uint8Array([1, 2, 3, 4, 5]) });
  await assert.rejects(
    () => flash.readFlash({ partition: "user", address: 0, length: 4 }),
    /more data than requested/
  );
  assert.equal(calls.acknowledge, 0);
});

test("read length must be a positive safe integer before READ_DATA is sent", async () => {
  const { flash, calls } = makeFlash({
    flashType: "emmc",
    emmc: { userSize: Number.MAX_SAFE_INTEGER }
  });
  for (const length of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(() => flash.readFlash({ address: 0, length }), /Invalid flash read length/);
  }
  assert.equal(calls.beginRead, 0);
});

test("read bounds use subtraction and reject an out-of-range address before READ_DATA", async () => {
  const { flash, calls } = makeFlash({
    flashType: "emmc",
    emmc: { userSize: Number.MAX_SAFE_INTEGER }
  });
  await assert.rejects(
    () => flash.readFlash({ address: Number.MAX_SAFE_INTEGER - 1, length: 2 }),
    /Read range exceeds/
  );
  assert.equal(calls.beginRead, 0);
});

test("transport failures are rethrown by storage metadata parsers", async () => {
  const { flash } = makeFlash({ flashType: "emmc", emmc: { userSize: 4096 } });
  flash.getDeviceControlData = async () => { throw new Error("USB read timed out; session invalidated."); };
  await assert.rejects(() => flash.getEmmcInfo(), /USB read timed out/);
});

test("truncated storage metadata remains a structured unsupported result", async () => {
  const { flash } = makeFlash({ flashType: "emmc", emmc: { userSize: 4096 } });
  flash.getDeviceControlData = async () => new Uint8Array(8);
  const result = await flash.getEmmcInfo();
  assert.equal(result.type, 0);
  assert.match(result.error, /truncated/);
});
