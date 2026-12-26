import test from "node:test";
import assert from "node:assert/strict";
import {
  DA_MODE_CODE,
  daModeToCode,
  daModeToLabel,
  normalizeDaMode
} from "../src/mtk/protocol-types.js";

test("normalizes numeric and string DA modes", () => {
  for (const [code, label] of Object.entries(DA_MODE_CODE)) {
    assert.equal(normalizeDaMode(label), label);
    assert.equal(normalizeDaMode(label.toLowerCase()), label);
    assert.equal(normalizeDaMode(code === "LEGACY" ? 3 : code === "XFLASH" ? 5 : 6), label);
  }
});

test("returns UNKNOWN for missing and unsupported DA modes", () => {
  for (const value of [null, undefined, "", "other", 0, 99]) {
    assert.equal(normalizeDaMode(value), "UNKNOWN");
    assert.equal(daModeToCode(value), null);
    assert.equal(daModeToLabel(value), "UNKNOWN");
  }
});

test("maps normalized DA modes to their numeric codes", () => {
  assert.equal(daModeToCode("legacy"), 3);
  assert.equal(daModeToCode("XFLASH"), 5);
  assert.equal(daModeToCode(6), 6);
});
