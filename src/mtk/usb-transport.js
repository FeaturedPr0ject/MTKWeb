export class MtkUsbTransport {
  constructor(device, pair, options = {}) {
    this.device = device;
    this.interfaceNumber = pair.interfaceNumber;
    this.alternateSetting = pair.alternateSetting;
    this.inputEndpoint = pair.input.endpointNumber;
    this.outputEndpoint = pair.output.endpointNumber;
    this.maxInPacketSize = pair.input.packetSize || 64;
    this.maxOutPacketSize = pair.output.packetSize || 64;
    this.maxPacketSize = this.maxInPacketSize;
    this.maxReadSize = options.maxReadSize ?? 0x10000;
    this.maxWriteSize = options.maxWriteSize ?? 0x10000;
    this.rxBuffer = new Uint8Array(0);
    this.closed = false;
    this.claimed = true;
  }

  ensureOpen() {
    if (this.closed || !this.device.opened) {
      throw new Error("MediaTek USB session is closed. Reconnect the device.");
    }
  }

  clearRxBuffer() {
    this.rxBuffer = new Uint8Array(0);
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
    if (length === 0) return new Uint8Array(0);

    const output = new Uint8Array(length);
    let offset = 0;

    if (this.rxBuffer.byteLength > 0) {
      const take = Math.min(this.rxBuffer.byteLength, length);
      output.set(this.rxBuffer.subarray(0, take), 0);
      this.rxBuffer = take === this.rxBuffer.byteLength
        ? new Uint8Array(0)
        : this.rxBuffer.slice(take);
      offset = take;
    }

    let emptyReads = 0;
    while (offset < length) {
      const requested = Math.min(this.maxReadSize, length - offset);
      let result;
      try {
        result = await this.device.transferIn(this.inputEndpoint, requested);
      } catch (error) {
        if (!this.device.opened) {
          throw new Error("USB device disconnected during read.");
        }
        throw error;
      }
      if (!result || result.status !== "ok" || !result.data) {
        if (!this.device.opened) throw new Error("USB device disconnected during read.");
        throw new Error("USB read failed: " + (result?.status || "no data") + ".");
      }

      const view = result.data;
      const count = view.byteLength;
      if (count === 0) {
        emptyReads++;
        if (emptyReads > 2) throw new Error("USB returned repeated empty packets.");
        continue;
      }
      emptyReads = 0;

      const chunk = new Uint8Array(view.buffer, view.byteOffset, count);
      const needed = length - offset;
      const take = Math.min(count, needed);
      output.set(chunk.subarray(0, take), offset);
      offset += take;

      if (count > take) {
        const remainder = chunk.slice(take);
        const combined = new Uint8Array(this.rxBuffer.byteLength + remainder.byteLength);
        combined.set(this.rxBuffer, 0);
        combined.set(remainder, this.rxBuffer.byteLength);
        this.rxBuffer = combined;
      }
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
    for (let index = 0; index < bytes.length; index++) {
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
    this.clearRxBuffer();
    if (this.device.opened && this.claimed) {
      try {
        await this.device.releaseInterface(this.interfaceNumber);
      } catch {}
    }
    this.claimed = false;
  }
}
