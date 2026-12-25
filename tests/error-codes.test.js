import test from "node:test";
import assert from "node:assert/strict";
import { decodeMtkError, formatMtkError } from "../src/mtk/error-codes.js";

test("decodes XFlash status codes", () => {
  const result = decodeMtkError("0xC0020004");
  assert.equal(result.known, true);
  assert.equal(result.category, "XFlash");
  assert.equal(result.label, "DL forbidden");
});

test("decodes the special SLA request status", () => {
  const result = decodeMtkError(0x1d0d);
  assert.equal(result.known, true);
  assert.equal(result.category, "Boot ROM");
});

test("accepts decimal and hexadecimal strings", () => {
  assert.equal(decodeMtkError("1001").code, 1001);
  assert.equal(decodeMtkError("0x0").label, "OK");
});

test("returns a safe unknown result for unmapped values", () => {
  const result = decodeMtkError("0xDEADBEEF");
  assert.equal(result.known, false);
  assert.equal(result.category, "Unknown");
});

test("rejects invalid status inputs", () => {
  assert.throws(() => decodeMtkError(""), TypeError);
  assert.throws(() => decodeMtkError(-1), RangeError);
  assert.throws(() => decodeMtkError("not-a-code"), TypeError);
});

test("formats decoded codes for display", () => {
  assert.match(formatMtkError("0xC0020004"), /DL forbidden/);
});
