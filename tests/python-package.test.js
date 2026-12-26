import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  calculatePythonPackageIntegrity,
  normalizePythonPackage
} from "../src/core/python-package.js";

test("normalizes a multi-file Python package and includes its entry file", () => {
  const source = "from helper import value\nprint(value)";
  const result = normalizePythonPackage({
    entry: "main.py",
    source,
    files: {
      "helper.py": "value = 42"
    }
  });
  assert.equal(result.entry, "main.py");
  assert.equal(result.files["main.py"], source);
  assert.equal(result.files["helper.py"], "value = 42");
  assert.equal(result.totalBytes > 0, true);
});

test("requires a supplied entry file to match the source field", () => {
  assert.throws(() => normalizePythonPackage({
    entry: "main.py",
    source: "print('one')",
    files: { "main.py": "print('two')" }
  }), { code: "PYTHON_PACKAGE_INVALID" });
});

test("rejects path traversal, absolute paths, and hidden cache folders", () => {
  for (const path of ["../escape.py", "/absolute.py", "pkg/../../escape.py", "pkg/__pycache__/x.py"]) {
    assert.throws(() => normalizePythonPackage({
      entry: "main.py",
      source: "pass",
      files: { [path]: "pass" }
    }), { code: "PYTHON_PACKAGE_INVALID" });
  }
});

test("enforces Python package file and total byte limits", () => {
  assert.throws(() => normalizePythonPackage({
    entry: "main.py",
    source: "12345"
  }, { maxFileBytes: 4 }), { code: "PYTHON_PACKAGE_FILE_TOO_LARGE" });

  assert.throws(() => normalizePythonPackage({
    entry: "main.py",
    source: "1234",
    files: { "other.py": "5678" }
  }, { maxTotalBytes: 7 }), { code: "PYTHON_PACKAGE_TOO_LARGE" });

  assert.throws(() => normalizePythonPackage({
    entry: "main.py",
    source: "pass",
    files: { "a.py": "pass", "b.py": "pass" }
  }, { maxFiles: 2 }), { code: "PYTHON_PACKAGE_TOO_MANY_FILES" });
});

test("calculates deterministic package integrity independent of file insertion order", async () => {
  const first = normalizePythonPackage({
    entry: "main.py",
    source: "print('ok')",
    files: {
      "pkg/b.py": "b = 2",
      "pkg/a.py": "a = 1"
    }
  });
  const second = normalizePythonPackage({
    entry: "main.py",
    source: "print('ok')",
    files: {
      "pkg/a.py": "a = 1",
      "pkg/b.py": "b = 2"
    }
  });
  const firstIntegrity = await calculatePythonPackageIntegrity(first.files, webcrypto.subtle);
  const secondIntegrity = await calculatePythonPackageIntegrity(second.files, webcrypto.subtle);
  assert.equal(firstIntegrity, secondIntegrity);
  assert.match(firstIntegrity, /^sha256:[a-f0-9]{64}$/);
});
