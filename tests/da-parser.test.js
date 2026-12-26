import test from "node:test";
import assert from "node:assert/strict";
import { parseDaFile, parseDaLoader, selectDa } from "../src/da/da-parser.js";

function makeDa({ oldLdr = false, v6 = false, regionCount = 2, count = 1, fileSize = 0x500 } = {}) {
  const stride = oldLdr ? 0xd8 : 0xdc;
  const bytes = new Uint8Array(Math.max(fileSize, 0x6c + count * stride));
  const view = new DataView(bytes.buffer);
  view.setUint32(0x68, count, true);

  if (v6) bytes.set(new TextEncoder().encode("MTK_DA_v6"), 0x20);

  for (let entryIndex = 0; entryIndex < count; entryIndex++) {
    const offset = 0x6c + entryIndex * stride;
    view.setUint16(offset, 0x1234, true);
    view.setUint16(offset + 2, 0x6761 + entryIndex, true);
    view.setUint16(offset + 4, 0x0001, true);
    view.setUint16(offset + 6, 0x0002, true);

    const regionTableOffset = oldLdr ? 16 : 20;
    if (oldLdr) {
      view.setUint16(offset + 8, 0x0200, true);
      view.setUint16(offset + 12, 1, true);
      view.setUint16(offset + 14, regionCount, true);
    } else {
      view.setUint16(offset + 8, 0x0003, true);
      view.setUint16(offset + 10, 0x0000, true);
      view.setUint16(offset + 12, 0x0200, true);
      view.setUint16(offset + 16, 1, true);
      view.setUint16(offset + 18, regionCount, true);
    }

    for (let regionIndex = 0; regionIndex < Math.min(regionCount, 10); regionIndex++) {
      const regionOffset = offset + regionTableOffset + regionIndex * 20;
      view.setUint32(regionOffset, 0x300, true);
      view.setUint32(regionOffset + 4, 0x80, true);
      view.setUint32(regionOffset + 8, 0x20100000 + regionIndex * 0x1000, true);
      view.setUint32(regionOffset + 12, 0x100 + regionIndex * 0x80, true);
      view.setUint32(regionOffset + 16, 0x20, true);
    }
  }

  if (oldLdr) {
    bytes[0x6c + 0xd8] = 0xda;
    bytes[0x6c + 0xd8 + 1] = 0xda;
  }
  return bytes;
}

test("parses modern DA metadata and EntryRegion fields", () => {
  const result = parseDaFile(makeDa(), "test-v5.bin");
  assert.equal(result.format, "modern");
  assert.equal(result.version, "V5/legacy");
  assert.equal(result.entryCount, 1);
  assert.equal(result.entries[0].hwCode, 0x6761);
  assert.equal(result.entries[0].swVersion, 3);
  assert.equal(result.entries[0].regions[0].bufferOffset, 0x300);
  assert.equal(result.entries[0].regions[0].m_buf, 0x300);
});

test("parses old loader format and keeps legacy field offsets", () => {
  const result = parseDaFile(makeDa({ oldLdr: true, count: 2 }), "old-da.bin");
  assert.equal(result.oldLdr, true);
  assert.equal(result.format, "legacy");
  assert.equal(result.entries[0].swVersion, 0);
  assert.equal(result.entries[0].pageSize, 0x200);
  assert.equal(result.entries[0].regionCount, 2);
});

test("detects the V6 marker in the DA header", () => {
  const result = parseDaFile(makeDa({ v6: true }), "v6.bin");
  assert.equal(result.version, "V6");
  assert.equal(result.v6, true);
});

test("accepts a Uint8Array view with a non-zero byteOffset", () => {
  const source = makeDa();
  const padded = new Uint8Array(source.length + 16);
  padded.set(source, 8);
  const view = padded.subarray(8, 8 + source.length);
  assert.equal(parseDaLoader(view, "view.bin").entries[0].hwCode, 0x6761);
});

test("rejects a truncated entry table", () => {
  const bytes = makeDa({ fileSize: 0x6c + 0xdc });
  new DataView(bytes.buffer).setUint32(0x68, 2, true);
  assert.throws(() => parseDaFile(bytes), /entry table is truncated/i);
});

test("rejects region counts larger than the entry can hold", () => {
  const bytes = makeDa({ regionCount: 11 });
  assert.throws(() => parseDaFile(bytes), /exceeds this entry's capacity/i);
});

test("rejects DA regions that point outside the complete file", () => {
  const bytes = makeDa();
  const regionOffset = 0x6c + 20;
  new DataView(bytes.buffer).setUint32(regionOffset, 0x4f0, true);
  new DataView(bytes.buffer).setUint32(regionOffset + 4, 0x80, true);
  assert.throws(() => parseDaFile(bytes), /points outside the file/i);
});

test("rejects signature lengths larger than their region", () => {
  const bytes = makeDa();
  const regionOffset = 0x6c + 20;
  new DataView(bytes.buffer).setUint32(regionOffset + 16, 0x81, true);
  assert.throws(() => parseDaFile(bytes), /signature length larger/i);
});

test("selects a DA entry using HW, SubCode and version bounds", () => {
  const result = parseDaLoader(makeDa({ count: 2 }), "catalog.bin");
  const selected = selectDa(result, {
    hardwareCode: 0x6762,
    hardwareSubCode: 1,
    hardwareVersion: 2,
    softwareVersion: 3
  });
  assert.equal(selected.hwCode, 0x6762);
  assert.equal(selected.hwVersion, 2);
});


test("does not misidentify a single modern entry from marker-like trailing bytes", () => {
  const bytes = makeDa({ count: 1 });
  bytes[0x6c + 0xd8] = 0xda;
  bytes[0x6c + 0xd8 + 1] = 0xda;
  const result = parseDaLoader(bytes, "single-modern-entry.bin");
  assert.equal(result.oldLdr, false);
  assert.equal(result.stride, 0xdc);
});

test("recognizes the legacy marker when a second entry is present", () => {
  const result = parseDaLoader(makeDa({ oldLdr: true, count: 2 }), "two-entry-old-da.bin");
  assert.equal(result.oldLdr, true);
  assert.equal(result.stride, 0xd8);
});
