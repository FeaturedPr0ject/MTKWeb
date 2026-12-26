import test from "node:test";
import assert from "node:assert/strict";
import { MtkUsbTransport } from "../src/mtk/usb-transport.js";

function makePair(inputPacketSize = 64, outputPacketSize = 64) {
  return {
    interfaceNumber: 0,
    alternateSetting: 0,
    input: { endpointNumber: 1, packetSize: inputPacketSize },
    output: { endpointNumber: 2, packetSize: outputPacketSize }
  };
}

function makeDevice(reads = [], options = {}) {
  return {
    opened: options.opened ?? true,
    writes: [],
    releases: [],
    async transferIn(endpoint, requested) {
      options.onRead?.(endpoint, requested);
      if (options.disconnect) {
        this.opened = false;
        throw new Error("Device disconnected");
      }
      const next = reads.shift();
      if (next instanceof Error) throw next;
      if (!next) return { status: "ok", data: new DataView(new ArrayBuffer(0)) };
      return {
        status: "ok",
        data: new DataView(next.buffer, next.byteOffset, next.byteLength)
      };
    },
    async transferOut(endpoint, data) {
      this.writes.push({ endpoint, bytes: new Uint8Array(data) });
      return { status: "ok", bytesWritten: data.byteLength };
    },
    async releaseInterface(number) {
      this.releases.push(number);
    }
  };
}

test("preserves excess Bulk IN bytes for the next exact read", async () => {
  const device = makeDevice([new Uint8Array([1, 2, 3, 4, 5, 6])]);
  const transport = new MtkUsbTransport(device, makePair());

  assert.deepEqual(await transport.readExact(2), new Uint8Array([1, 2]));
  assert.deepEqual(await transport.readExact(4), new Uint8Array([3, 4, 5, 6]));
});

test("assembles an exact read from multiple Bulk IN transfers", async () => {
  const device = makeDevice([
    new Uint8Array([0xfe, 0xee]),
    new Uint8Array([0xee, 0xef])
  ]);
  const transport = new MtkUsbTransport(device, makePair());

  assert.equal(await transport.readU32(), 0xfeeeeeef);
});

test("tracks Bulk IN and Bulk OUT packet sizes independently", () => {
  const transport = new MtkUsbTransport(makeDevice(), makePair(64, 512));

  assert.equal(transport.maxInPacketSize, 64);
  assert.equal(transport.maxOutPacketSize, 512);
  assert.equal(transport.maxPacketSize, 64);
});

test("rejects reads after the device disconnects", async () => {
  const device = makeDevice([], { disconnect: true });
  const transport = new MtkUsbTransport(device, makePair());

  await assert.rejects(() => transport.readExact(1), /disconnected/i);
});

test("close releases the claimed interface and clears buffered bytes", async () => {
  const device = makeDevice();
  const transport = new MtkUsbTransport(device, makePair());
  transport.rxBuffer = new Uint8Array([9, 8, 7]);

  await transport.close();

  assert.equal(transport.claimed, false);
  assert.equal(transport.rxBuffer.byteLength, 0);
  assert.deepEqual(device.releases, [0]);
  await assert.rejects(() => transport.readExact(1), /session is closed/i);
});

test("a stalled Bulk IN transfer times out and permanently invalidates the session", async () => {
  const device = makeDevice();
  device.transferIn = () => new Promise(() => {});
  const transport = new MtkUsbTransport(device, makePair(), { transferTimeoutMs: 15 });

  await assert.rejects(() => transport.readExact(1), /timed out.*session invalidated/i);
  assert.equal(transport.closed, true);
  assert.equal(transport.claimed, false);
  assert.equal(transport.rxBuffer.byteLength, 0);
  await assert.rejects(() => transport.readExact(1), /timed out|session is closed/i);
});

test("a late Bulk IN result cannot repopulate the RX buffer after timeout", async () => {
  const device = makeDevice();
  let finishRead;
  device.transferIn = () => new Promise(resolve => {
    finishRead = resolve;
  });
  const transport = new MtkUsbTransport(device, makePair(), { transferTimeoutMs: 15 });

  await assert.rejects(() => transport.readExact(1), /timed out/i);
  finishRead({
    status: "ok",
    data: new DataView(new Uint8Array([0xaa, 0xbb]).buffer)
  });
  await new Promise(resolve => setTimeout(resolve, 0));

  assert.equal(transport.closed, true);
  assert.equal(transport.rxBuffer.byteLength, 0);
  await assert.rejects(() => transport.readExact(1), /session is closed/i);
});

test("simultaneous exact reads are serialized and cannot consume each other's bytes", async () => {
  const device = makeDevice([
    new Uint8Array([1, 2]),
    new Uint8Array([3, 4])
  ]);
  const transport = new MtkUsbTransport(device, makePair());

  const [first, second] = await Promise.all([
    transport.readExact(2),
    transport.readExact(2)
  ]);

  assert.deepEqual(first, new Uint8Array([1, 2]));
  assert.deepEqual(second, new Uint8Array([3, 4]));
});

test("closing during a pending read invalidates the session and rejects the read", async () => {
  const device = makeDevice();
  device.transferIn = () => new Promise(() => {});
  const transport = new MtkUsbTransport(device, makePair(), { transferTimeoutMs: 1000 });

  const pendingRead = transport.readExact(1);
  await new Promise(resolve => setTimeout(resolve, 0));
  await transport.close();

  await assert.rejects(() => pendingRead, /session closed|session is closed/i);
  assert.equal(transport.closed, true);
  assert.equal(transport.claimed, false);
  assert.equal(transport.rxBuffer.byteLength, 0);
});

test("a stalled Bulk OUT transfer times out and invalidates the session", async () => {
  const device = makeDevice();
  device.transferOut = () => new Promise(() => {});
  const transport = new MtkUsbTransport(device, makePair(), { transferTimeoutMs: 15 });

  await assert.rejects(() => transport.write(new Uint8Array([1])), /timed out.*session invalidated/i);
  assert.equal(transport.closed, true);
  assert.equal(transport.claimed, false);
  await assert.rejects(() => transport.write(new Uint8Array([2])), /session is closed/i);
});

test("runExclusive keeps a complete protocol transaction ahead of the next transaction", async () => {
  const transport = new MtkUsbTransport(makeDevice(), makePair());
  const order = [];
  let releaseFirst;
  const gate = new Promise(resolve => { releaseFirst = resolve; });

  const first = transport.runExclusive(async () => {
    order.push("first-start");
    await gate;
    order.push("first-end");
  });
  const second = transport.runExclusive(async () => {
    order.push("second");
  });

  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(order, ["first-start"]);
  releaseFirst();
  await Promise.all([first, second]);
  assert.deepEqual(order, ["first-start", "first-end", "second"]);
});

test("a late Bulk IN rejection after timeout is handled without unhandledRejection", async () => {
  const device = makeDevice();
  let rejectRead;
  device.transferIn = () => new Promise((_, reject) => {
    rejectRead = reject;
  });
  const transport = new MtkUsbTransport(device, makePair(), { transferTimeoutMs: 15 });
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);

  try {
    await assert.rejects(() => transport.readExact(1), /timed out/i);
    rejectRead(new Error("late transfer rejection"));
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("close waits for releaseInterface to finish before resolving", async () => {
  const device = makeDevice();
  let finishRelease;
  device.releaseInterface = () => new Promise(resolve => {
    finishRelease = resolve;
  });
  const transport = new MtkUsbTransport(device, makePair());
  let closeResolved = false;
  const closing = transport.close().then(() => {
    closeResolved = true;
  });

  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(closeResolved, false);
  finishRelease();
  await closing;

  assert.equal(closeResolved, true);
  assert.equal(transport.claimed, false);
});
