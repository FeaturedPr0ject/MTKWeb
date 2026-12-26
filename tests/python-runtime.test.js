import test from "node:test";
import assert from "node:assert/strict";
import { ModuleManager } from "../src/core/module-manager.js";
import { PythonModuleRuntime } from "../src/core/python-module-runtime.js";

class FakeWorker {
  listeners = new Map();
  messages = [];
  terminated = false;

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener);
  }

  postMessage(message) {
    if (this.terminated) throw new Error("Worker terminated");
    this.messages.push(message);
    if (message?.type === "initialize") {
      queueMicrotask(() => this.emit("message", { type: "ready" }));
    }
  }

  terminate() {
    this.terminated = true;
  }

  emit(type, data) {
    for (const listener of this.listeners.get(type) ?? []) listener({ data });
  }
}

function createRuntime({ worker = new FakeWorker(), onComplete, onError, onConsole } = {}) {
  const manager = new ModuleManager();
  manager.register({
    id: "python-runtime",
    name: "Python Runtime",
    version: "1.0.0",
    runtime: "python",
    entry: "main.py",
    permissions: []
  });
  manager.markLoaded("python-runtime");
  manager.enable("python-runtime");

  const runtime = new PythonModuleRuntime({
    moduleManager: manager,
    moduleId: "python-runtime",
    bridge: { handleMessage: async () => ({ type: "response", id: "x", ok: true, result: true }) },
    workerFactory: () => worker,
    onComplete,
    onError,
    onConsole
  });

  return { manager, runtime, worker };
}

test("reports Python script completion and forwards console messages", async () => {
  const output = [];
  let completed = 0;
  const { runtime, worker } = createRuntime({
    onComplete: () => completed++,
    onConsole: event => output.push(event)
  });

  await runtime.start("print('hello')");
  worker.emit("message", { type: "console", stream: "stdout", text: "hello" });
  worker.emit("message", { type: "completed" });

  assert.equal(completed, 1);
  assert.deepEqual(output, [{ stream: "stdout", text: "hello" }]);
  assert.equal(runtime.state, "running");
  await runtime.stop();
  assert.equal(worker.terminated, true);
});

test("reports runtime errors and marks the module failed", async () => {
  let reported = null;
  const { manager, runtime, worker } = createRuntime({
    onError: error => { reported = error; }
  });

  await runtime.start("raise RuntimeError('broken')");
  worker.emit("message", {
    type: "runtime-error",
    code: "PYTHON_RUNTIME_ERROR",
    message: "broken"
  });

  assert.equal(runtime.state, "failed");
  assert.equal(manager.get("python-runtime").state, "error");
  assert.equal(reported?.message, "broken");
  await runtime.stop();
});

test("passes multi-file package and optional Pyodide packages to the worker", async () => {
  const { runtime, worker } = createRuntime();
  const files = {
    "main.py": "from helper import value",
    "helper.py": "value = 7"
  };

  await runtime.start({
    entry: "main.py",
    source: files["main.py"],
    files
  });

  assert.equal(worker.messages[0].files["helper.py"], "value = 7");
  assert.deepEqual(worker.messages[0].pythonPackages, []);
  await runtime.stop();
});
