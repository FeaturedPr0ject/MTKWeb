import test from "node:test";
import assert from "node:assert/strict";
import { MtkPreloader } from "../src/mtk/preloader.js";

function createTransport() {
  const calls = [];
  return {
    calls,
    async write(data) { calls.push(["write", data]); },
    async echo(data) { calls.push(["echo", data]); },
    async readExact(length) { calls.push(["readExact", length]); return new Uint8Array(length); },
    async readU16() { calls.push(["readU16"]); return 0; },
    async readU32() { calls.push(["readU32"]); return 0; }
  };
}

test("Preloader sessions are read-only by default", () => {
  const preloader = new MtkPreloader(createTransport());
  assert.equal(preloader.readOnly, true);
});

test("read-only mode blocks every mutating Preloader entry point before USB I/O", async () => {
  const transport = createTransport();
  const preloader = new MtkPreloader(transport, { readOnly: true });
  const payload = new Uint8Array([1, 2, 3, 4]);

  const operations = [
    () => preloader.writeRegisters(0x1000, [1], 32),
    () => preloader.disableWatchdogTimer({ supported: true, has64bit: false, hwCode: 0x6761, watchdog: 0x10007000 }),
    () => preloader.initIotMode({ hwCode: 0x6261 }, { hwSubCode: 0x8000, swVersion: 0x35c0 }),
    () => preloader.resetToBrom(true),
    () => preloader.uploadData(payload, 0),
    () => preloader.sendAuth(payload),
    () => preloader.sendRootCert(payload),
    () => preloader.sendDa(0x200000, payload.length, 0, payload),
    () => preloader.jumpDa(0x200000)
  ];

  for (const operation of operations) {
    await assert.rejects(operation, /Read-only MTK session/);
  }
  assert.equal(transport.calls.length, 0);
});

test("read-only mode skips watchdog setup even when initialization options request it", async () => {
  const transport = createTransport();
  const preloader = new MtkPreloader(transport, { readOnly: true, skipWatchdog: false });
  assert.equal(preloader.readOnly, true);
  assert.equal(transport.calls.length, 0);
});

test("a caller must explicitly opt out of read-only mode", () => {
  const preloader = new MtkPreloader(createTransport(), { readOnly: false });
  assert.equal(preloader.readOnly, false);
});


test("Preloader upload chunks use the Bulk OUT packet size", async () => {
  const writes = [];
  const transport = {
    maxPacketSize: 64,
    maxOutPacketSize: 4,
    async write(data) {
      writes.push(new Uint8Array(data).byteLength);
    },
    async readExact(length) {
      return new Uint8Array(length);
    }
  };
  const preloader = new MtkPreloader(transport, { readOnly: false });
  preloader.info = { chip: { hwCode: 0x2531 } };

  const result = await preloader.uploadData(new Uint8Array(10), 0);

  assert.deepEqual(writes, [4, 4, 2]);
  assert.equal(result.bytesSent, 10);
});
