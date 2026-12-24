import test from "node:test";
import assert from "node:assert/strict";
import {
  checksum16Xor,
  checksum32SumLE,
  concatBytes,
  readU16BE,
  readU16LE,
  readU32BE,
  readU32LE,
  readU64LE,
  swapBytes16,
  writeU16BE,
  writeU16LE,
  writeU32BE,
  writeU32LE,
  writeU64LE
} from "../src/mtk/binary.js";

test("16-bit and 32-bit endian helpers round-trip", () => {
  assert.equal(readU16LE(writeU16LE(0x1234)), 0x1234);
  assert.equal(readU16BE(writeU16BE(0x1234)), 0x1234);
  assert.equal(readU32LE(writeU32LE(0x12345678)), 0x12345678);
  assert.equal(readU32BE(writeU32BE(0x12345678)), 0x12345678);
});

test("64-bit little-endian helper round-trips BigInt", () => {
  assert.equal(readU64LE(writeU64LE(0x123456789abcdef0n)), 0x123456789abcdef0n);
});

test("swapBytes16 swaps adjacent bytes without mutating input", () => {
  const source = new Uint8Array([0x11, 0x22, 0x33, 0x44]);
  assert.deepEqual([...swapBytes16(source)], [0x22, 0x11, 0x44, 0x33]);
  assert.deepEqual([...source], [0x11, 0x22, 0x33, 0x44]);
  assert.throws(() => swapBytes16(new Uint8Array([1])), RangeError);
});

test("checksum helpers handle full words and trailing bytes", () => {
  assert.equal(checksum16Xor(new Uint8Array([0x34, 0x12, 0x78])), 0x124c);
  assert.equal(checksum32SumLE(new Uint8Array([1, 0, 0, 0, 2])), 3);
});

test("concatBytes preserves byte order", () => {
  assert.deepEqual([...concatBytes(new Uint8Array([1, 2]), new Uint8Array([3]))], [1, 2, 3]);
});

test("binary readers reject out-of-range reads", () => {
  assert.throws(() => readU32LE(new Uint8Array([1, 2]), 0), RangeError);
});
