import test from "node:test";
import assert from "node:assert/strict";
import { MtkPreloader } from "../src/mtk/preloader.js";

function createTransport() {
  const calls = [];
  return {
    calls,
    async runExclusive(operation) { return operation(); },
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
  preloader.initialized = true;
  preloader.info = {
    chip: { hwCode: 0x2531 },
    security: {
      configurationKnown: true,
      sbc: false,
      sla: false,
      daa: false,
      certificateRequired: false,
      memoryWriteAuth: false
    }
  };

  const result = await preloader.uploadData(new Uint8Array(10), 0);

  assert.deepEqual(writes, [4, 4, 2]);
  assert.equal(result.bytesSent, 10);
});


test("explicit write mode still blocks register writes when security is unknown", async () => {
  const transport = createTransport();
  const preloader = new MtkPreloader(transport, { readOnly: false });
  preloader.initialized = true;
  preloader.info = { security: { configurationKnown: false } };

  await assert.rejects(
    () => preloader.writeRegisters(0x1000, [1], 32),
    /target security configuration is unknown/
  );
  assert.equal(transport.calls.length, 0);
});

test("DA transfer and execution remain blocked when target protections are active", async () => {
  const transport = createTransport();
  const preloader = new MtkPreloader(transport, { readOnly: false });
  preloader.initialized = true;
  preloader.info = {
    security: {
      configurationKnown: true,
      sbc: true,
      sla: false,
      daa: false,
      certificateRequired: false,
      memoryWriteAuth: false
    }
  };

  await assert.rejects(
    () => preloader.sendDa(0x200000, 4, 0, new Uint8Array([1, 2, 3, 4])),
    /blocked by target security: SBC/
  );
  await assert.rejects(
    () => preloader.jumpDa(0x200000),
    /blocked by target security: SBC/
  );
  assert.equal(transport.calls.length, 0);
});


test("authorization uploads require a known target configuration and matching requirement", async () => {
  const transport = createTransport();
  const preloader = new MtkPreloader(transport, { readOnly: false });
  preloader.initialized = true;
  preloader.info = { security: { configurationKnown: false, daa: true, certificateRequired: true } };

  await assert.rejects(
    () => preloader.sendAuth(new Uint8Array([1, 2])),
    /target security configuration is unknown/
  );
  await assert.rejects(
    () => preloader.sendRootCert(new Uint8Array([1, 2])),
    /target security configuration is unknown/
  );
  assert.equal(transport.calls.length, 0);
});

test("authorization uploads cannot be sent when the target did not request them", async () => {
  const transport = createTransport();
  const preloader = new MtkPreloader(transport, { readOnly: false });
  preloader.initialized = true;
  preloader.info = {
    security: {
      configurationKnown: true,
      daa: false,
      certificateRequired: false
    }
  };

  await assert.rejects(
    () => preloader.sendAuth(new Uint8Array([1, 2])),
    /target did not report this requirement/
  );
  await assert.rejects(
    () => preloader.sendRootCert(new Uint8Array([1, 2])),
    /target did not report this requirement/
  );
  assert.equal(transport.calls.length, 0);
});

test("generic binary uploads require a verified unprotected target", async () => {
  const transport = createTransport();
  const preloader = new MtkPreloader(transport, { readOnly: false });
  preloader.initialized = true;
  preloader.info = { security: { configurationKnown: false } };

  await assert.rejects(
    () => preloader.uploadData(new Uint8Array([1, 2]), 0),
    /target security configuration is unknown/
  );
  assert.equal(transport.calls.length, 0);
});


test("SEND_AUTH rejects every non-zero status and does not mark DAA authenticated", async () => {
  const transport = createTransport();
  transport.readU32 = async () => 2;
  transport.readU16 = async () => 1;
  const preloader = new MtkPreloader(transport, { readOnly: false });
  preloader.initialized = true;
  preloader.info = { security: { configurationKnown: true, daa: true, daaAuthenticated: true } };

  await assert.rejects(() => preloader.sendAuth(new Uint8Array([1, 2])), /SEND_AUTH rejected with status 0x1/);
  assert.equal(preloader.info.security.daaAuthenticated, false);
});

test("SEND_CERT rejects every non-zero status and does not mark certificate accepted", async () => {
  const transport = createTransport();
  transport.readU16 = async () => 2;
  const preloader = new MtkPreloader(transport, { readOnly: false });
  preloader.initialized = true;
  preloader.info = { security: { configurationKnown: true, certificateRequired: true, certificateAccepted: true } };

  await assert.rejects(() => preloader.sendRootCert(new Uint8Array([1, 2])), /SEND_CERT rejected with status 0x2/);
  assert.equal(preloader.info.security.certificateAccepted, false);
});

test("failed optional authorization keeps Preloader uninitialized", async () => {
  const transport = createTransport();
  transport.readU32 = async () => 0x99990000;
  const preloader = new MtkPreloader(transport, { readOnly: true });
  preloader.getTargetConfig = async () => ({
    available: true, sbc: false, sla: false, daa: true, cert: false, memread: false, memwrite: false
  });
  preloader.getBootloaderVersion = async () => ({ value: 0xfe, isBrom: true });
  preloader.getBromVersion = async () => 5;
  preloader.getPreloaderCapabilities = async () => ({ xflashSupport: false });
  preloader.getHardwareVersions = async () => ({ hwSubCode: 0, hwVersion: 0, swVersion: 0, reserved: 0 });
  preloader.sendAuth = async () => { throw new Error("mock authorization rejection"); };

  await assert.rejects(
    () => preloader.initialize({ authData: new Uint8Array([1]) }),
    /mock authorization rejection/
  );
  assert.equal(preloader.initialized, false);
  assert.equal(preloader.initializing, false);
  assert.equal(preloader.info, null);
});


test("authorization uploads are allowed during verified initialization", async () => {
  const transport = createTransport();
  transport.readU32 = async () => 2;
  transport.readU16 = async () => 0;
  const preloader = new MtkPreloader(transport, { readOnly: false });
  preloader.initializing = true;
  preloader.info = {
    chip: { hwCode: 0x2531 },
    security: { configurationKnown: true, daa: true, daaAuthenticated: false }
  };

  const result = await preloader.sendAuth(new Uint8Array([1, 2]));
  assert.equal(result.bytesSent, 2);
  assert.equal(preloader.info.security.daaAuthenticated, true);
});

test("concurrent Preloader initialization is rejected", async () => {
  const transport = createTransport();
  let releaseFirst;
  const gate = new Promise(resolve => { releaseFirst = resolve; });
  let calls = 0;
  transport.echo = async () => {
    calls++;
    if (calls === 1) await gate;
    throw new Error("mock transport failure");
  };
  const preloader = new MtkPreloader(transport, { readOnly: true });

  const first = preloader.initialize();
  await new Promise(resolve => setTimeout(resolve, 0));
  await assert.rejects(() => preloader.initialize(), /already in progress/);
  releaseFirst();
  await assert.rejects(() => first, /identification failed/);

  assert.equal(preloader.initializationInFlight, false);
  assert.equal(preloader.initialized, false);
  assert.equal(preloader.initializing, false);
  assert.equal(preloader.info, null);
});

test("a failed direct authorization retry clears previously accepted state", async () => {
  const transport = createTransport();
  transport.readU32 = async () => 2;
  transport.readU16 = async () => 1;
  const preloader = new MtkPreloader(transport, { readOnly: false });
  preloader.initialized = true;
  preloader.info = {
    security: {
      configurationKnown: true,
      daa: true,
      daaAuthenticated: true,
      certificateRequired: true,
      certificateAccepted: true
    }
  };

  await assert.rejects(() => preloader.sendAuth(new Uint8Array([1, 2])), /SEND_AUTH rejected/);
  assert.equal(preloader.info.security.daaAuthenticated, false);

  await assert.rejects(() => preloader.sendRootCert(new Uint8Array([1, 2])), /SEND_CERT rejected/);
  assert.equal(preloader.info.security.certificateAccepted, false);
});
