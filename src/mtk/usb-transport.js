export class MtkUsbTransport {
  constructor(device, pair) {
    this.device = device;
    this.interfaceNumber = pair.interfaceNumber;
    this.alternateSetting = pair.alternateSetting;
    this.inputEndpoint = pair.input.endpointNumber;
    this.outputEndpoint = pair.output.endpointNumber;
    this.maxPacketSize = pair.input.packetSize || 64;
    this.maxReadSize = 0x10000;
    this.maxWriteSize = 0x10000;
    this.closed = false;
    this.claimed = true;
  }

  ensureOpen() {
    if (this.closed || !this.device.opened) {
      throw new Error("MediaTek USB session is closed. Reconnect the device.");
    }
  }

  async write(data) {
    this.ensureOpen();
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (bytes.byteLength > this.maxWriteSize) {
      throw new Error("USB write exceeds the 64 KiB transport limit.");
    }
    const result = await this.device.transferOut(this.outputEndpoint, bytes);
    if (result.status !== "ok" || result.bytesWritten !== bytes.byteLength) {
      throw new Error("USB write failed: " + result.status + " (" + result.bytesWritten + "/" + bytes.byteLength + ").");
    }
    return result.bytesWritten;
  }

  async readExact(length) {
    this.ensureOpen();
    if (!Number.isInteger(length) || length < 0) throw new Error("Invalid USB read length.");
    if (length === 0) return new Uint8Array();
    const output = new Uint8Array(length);
    let offset = 0;
    let emptyReads = 0;
    while (offset < length) {
      const requested = Math.min(this.maxReadSize, length - offset);
      const result = await this.device.transferIn(this.inputEndpoint, requested);
      if (result.status !== "ok" || !result.data) {
        throw new Error("USB read failed: " + result.status + ".");
      }
      const view = result.data;
      const count = view.byteLength;
      if (count === 0) {
        emptyReads++;
        if (emptyReads > 2) throw new Error("USB returned repeated empty packets.");
        continue;
      }
      emptyReads = 0;
      output.set(new Uint8Array(view.buffer, view.byteOffset, count).subarray(0, length - offset), offset);
      offset += Math.min(count, length - offset);
    }
    return output;
  }

  async read(length) {
    return this.readExact(length);
  }

  async echo(data) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    await this.write(bytes);
    const echoed = await this.readExact(bytes.byteLength);
    for (let index = 0; index < bytes.byteLength; index++) {
      if (echoed[index] !== bytes[index]) {
        throw new Error("MTK echo mismatch at byte " + index + ".");
      }
    }
    return true;
  }

  async command(command, responseLength = 0) {
    await this.echo(new Uint8Array([command]));
    return this.readExact(responseLength);
  }

  async readU16() {
    const data = await this.readExact(2);
    return new DataView(data.buffer, data.byteOffset, data.byteLength).getUint16(0, false);
  }

  async readU32() {
    const data = await this.readExact(4);
    return new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0, false);
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    if (this.device.opened) {
      try {
        await this.device.releaseInterface(this.interfaceNumber);
      } catch {}
    }
  }
}
