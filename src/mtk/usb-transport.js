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
    this.transferTimeoutMs = options.transferTimeoutMs ?? 5000;
    this.rxBuffer = new Uint8Array(0);
    this.closed = false;
    this.claimed = true;
    this.faultReason = null;
    this.transferTail = Promise.resolve();
    this.transactionTail = Promise.resolve();
    this.closeSignal = new Promise(resolve => {
      this.resolveCloseSignal = resolve;
    });
    this.releasePromise = Promise.resolve();
  }

  ensureOpen() {
    if (this.closed || !this.device.opened) {
      const detail = this.faultReason ? " Previous failure: " + this.faultReason : "";
      throw new Error("MediaTek USB session is closed. Reconnect the device." + detail);
    }
  }

  clearRxBuffer() {
    this.rxBuffer = new Uint8Array(0);
  }

  async runExclusive(operation) {
    if (typeof operation !== "function") throw new TypeError("Expected a USB transaction callback.");
    const previous = this.transactionTail;
    let release;
    this.transactionTail = new Promise(resolve => { release = resolve; });
    await previous;
    try {
      this.ensureOpen();
      return await operation();
    } finally {
      release();
    }
  }

  async #serializeTransfer(operation) {
    const previous = this.transferTail;
    let release;
    this.transferTail = new Promise(resolve => { release = resolve; });
    await previous;
    try {
      this.ensureOpen();
      return await operation();
    } finally {
      release();
    }
  }

  async #invalidate(reason) {
    if (this.closed) {
      await this.releasePromise;
      return;
    }
    this.closed = true;
    this.faultReason = reason;
    this.clearRxBuffer();
    this.resolveCloseSignal?.();
    if (this.device.opened && this.claimed) {
      try {
        this.releasePromise = Promise.resolve(
          this.device.releaseInterface(this.interfaceNumber)
        ).catch(() => {});
      } catch {
        this.releasePromise = Promise.resolve();
      }
    } else {
      this.releasePromise = Promise.resolve();
    }
    await this.releasePromise;
    this.claimed = false;
  }

  async #transfer(kind, operation) {
    return this.#serializeTransfer(async () => {
      let timeoutId;
      let timedOut = false;
      const timeout = new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
          timedOut = true;
          reject(new Error("USB " + kind + " timed out after " + this.transferTimeoutMs + " ms; session invalidated. Reconnect the device."));
        }, this.transferTimeoutMs);
      });
      const disconnected = this.closeSignal.then(() => {
        throw new Error(this.faultReason || "USB session closed during " + kind + ".");
      });
      try {
        return await Promise.race([operation(), timeout, disconnected]);
      } catch (error) {
        const reason = timedOut
          ? error.message
          : !this.device.opened
            ? "USB device disconnected during " + kind + "; session invalidated."
            : error.message || "USB " + kind + " failed; session invalidated.";
        await this.#invalidate(reason);
        throw new Error(reason);
      } finally {
        clearTimeout(timeoutId);
      }
    });
  }

  async write(data) {
    this.ensureOpen();
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (bytes.byteLength > this.maxWriteSize) {
      throw new Error("USB write exceeds the 64 KiB transport limit.");
    }
    const result = await this.#transfer("write", () =>
      this.device.transferOut(this.outputEndpoint, bytes)
    );
    if (result.status !== "ok" || result.bytesWritten !== bytes.byteLength) {
      const reason = "USB write failed: " + result.status + " (" + result.bytesWritten + "/" + bytes.byteLength + "); session invalidated.";
      await this.#invalidate(reason);
      throw new Error(reason);
    }
    return result.bytesWritten;
  }

  async readExact(length) {
    this.ensureOpen();
    if (!Number.isInteger(length) || length < 0) throw new Error("Invalid USB read length.");
    if (length === 0) return new Uint8Array(0);

    return this.#serializeTransfer(async () => {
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
        this.ensureOpen();
        const requested = Math.min(this.maxReadSize, length - offset);
        let result;
        let timeoutId;
        let timedOut = false;
        const timeout = new Promise((_, reject) => {
          timeoutId = setTimeout(() => {
            timedOut = true;
            reject(new Error("USB read timed out after " + this.transferTimeoutMs + " ms; session invalidated. Reconnect the device."));
          }, this.transferTimeoutMs);
        });
        const disconnected = this.closeSignal.then(() => {
          throw new Error(this.faultReason || "USB session closed during read.");
        });
        try {
          result = await Promise.race([
            this.device.transferIn(this.inputEndpoint, requested),
            timeout,
            disconnected
          ]);
        } catch (error) {
          const reason = timedOut
            ? error.message
            : !this.device.opened
              ? "USB device disconnected during read; session invalidated."
              : error.message || "USB read failed; session invalidated.";
          await this.#invalidate(reason);
          throw new Error(reason);
        } finally {
          clearTimeout(timeoutId);
        }

        if (!result || result.status !== "ok" || !result.data) {
          const reason = "USB read failed: " + (result?.status || "no data") + "; session invalidated.";
          await this.#invalidate(reason);
          throw new Error(reason);
        }

        const view = result.data;
        const count = view.byteLength;
        if (count === 0) {
          emptyReads++;
          if (emptyReads > 2) {
            const reason = "USB returned repeated empty packets; session invalidated.";
            await this.#invalidate(reason);
            throw new Error(reason);
          }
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
    });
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
        const reason = "MTK echo mismatch at byte " + index + ".";
        await this.#invalidate(reason);
        throw new Error(reason);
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
    if (this.closed && !this.claimed) return;
    await this.#invalidate("MediaTek USB session is closed. Reconnect the device.");
  }
}
