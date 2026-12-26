import { getChipConfig } from "./chip-database.js";
import { checksum16Xor } from "./binary.js";

const CMD = {
  READ16: 0xd0,
  READ32: 0xd1,
  WRITE16: 0xd2,
  WRITE32: 0xd4,
  JUMP_DA: 0xd5,
  SEND_DA: 0xd7,
  GET_PL_CAP: 0xfb,
  GET_TARGET_CONFIG: 0xd8,
  GET_ME_ID: 0xe1,
  GET_SOC_ID: 0xe7,
  GET_BL_VER: 0xfe,
  GET_VERSION: 0xff,
  GET_HW_SW_VER: 0xfc,
  GET_HW_CODE: 0xfd,
  READ16_A2: 0xa2
};

const u32be = value => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value >>> 0, false);
  return out;
};

const u16be = value => {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, value & 0xffff, false);
  return out;
};

const u16le = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(0, true);
const u32beRead = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, false);

function concatBytes(...parts) {
  const size = parts.reduce((total, part) => total + part.length, 0);
  const result = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function targetFlags(raw) {
  return {
    raw,
    sbc: Boolean(raw & 0x001),
    sla: Boolean(raw & 0x002),
    daa: Boolean(raw & 0x004),
    swjtag: Boolean(raw & 0x008),
    epp: Boolean(raw & 0x010),
    cert: Boolean(raw & 0x020),
    memread: Boolean(raw & 0x040),
    memwrite: Boolean(raw & 0x080),
    cmdC8: Boolean(raw & 0x100)
  };
}

export class MtkPreloader {
  constructor(transport, options = {}) {
    this.transport = transport;
    this.options = options;
    this.initialized = false;
    this.initializing = false;
    this.initializationInFlight = false;
    this.info = null;
    this.readOnly = options.readOnly !== false;
  }

  assertWriteAllowed(operation) {
    if (this.readOnly) {
      throw new Error("Read-only MTK session: " + operation + " is disabled.");
    }
  }

  assertTargetWriteAllowed(operation) {
    this.assertWriteAllowed(operation);
    if ((!this.initialized && !this.initializing) || this.info?.security?.configurationKnown !== true) {
      throw new Error(operation + " blocked: target security configuration is unknown.");
    }
    const security = this.info.security;
    const reasons = [];
    if (security.sbc) reasons.push("SBC");
    if (security.sla) reasons.push("SLA");
    if (security.daa && !security.daaAuthenticated) reasons.push("DAA authentication");
    if (security.certificateRequired && !security.certificateAccepted) reasons.push("certificate");
    if (security.memoryWriteAuth) reasons.push("memory-write authorization");
    if (reasons.length) {
      throw new Error(operation + " blocked by target security: " + reasons.join(", ") + ".");
    }
    return true;
  }

  assertAuthorizationUploadAllowed(kind) {
    this.assertWriteAllowed(kind + " authorization upload");
    const security = this.info?.security;
    if ((!this.initialized && !this.initializing) || security?.configurationKnown !== true) {
      throw new Error(kind + " authorization upload blocked: target security configuration is unknown.");
    }
    const required = kind === "DAA" ? security.daa : security.certificateRequired;
    if (!required) {
      throw new Error(kind + " authorization upload blocked: the target did not report this requirement.");
    }
    return true;
  }

  progress(message) {
    this.options.onProgress?.(message);
  }

  async getTargetConfig(transactionHeld = false) {
    if (!transactionHeld) return this.transport.runExclusive(() => this.getTargetConfig(true));
    try {
      const response = await this.transport.command(CMD.GET_TARGET_CONFIG, 6);
      const view = new DataView(response.buffer, response.byteOffset, response.byteLength);
      const raw = view.getUint32(0, false);
      const status = view.getUint16(4, false);
      if (status !== 0) throw new Error("GET_TARGET_CONFIG status 0x" + status.toString(16));
      return { available: true, ...targetFlags(raw), status };
    } catch (error) {
      return {
        available: false,
        sbc: null,
        sla: null,
        daa: null,
        cert: null,
        memread: null,
        memwrite: null,
        error: error.message
      };
    }
  }

  async getBootloaderVersion(transactionHeld = false) {
    if (!transactionHeld) return this.transport.runExclusive(() => this.getBootloaderVersion(true));
    await this.transport.write(new Uint8Array([CMD.GET_BL_VER]));
    const response = await this.transport.readExact(1);
    const value = response[0];
    return { value, isBrom: value === CMD.GET_BL_VER };
  }

  async getBromVersion(transactionHeld = false) {
    if (!transactionHeld) return this.transport.runExclusive(() => this.getBromVersion(true));
    await this.transport.write(new Uint8Array([CMD.GET_VERSION]));
    const response = await this.transport.readExact(1);
    return response[0];
  }

  async getHardwareVersions(transactionHeld = false) {
    if (!transactionHeld) return this.transport.runExclusive(() => this.getHardwareVersions(true));
    const response = await this.transport.command(CMD.GET_HW_SW_VER, 8);
    const view = new DataView(response.buffer, response.byteOffset, response.byteLength);
    return {
      hwSubCode: view.getUint16(0, false),
      hwVersion: view.getUint16(2, false),
      swVersion: view.getUint16(4, false),
      reserved: view.getUint16(6, false)
    };
  }

  async getPreloaderCapabilities(transactionHeld = false) {
    if (!transactionHeld) return this.transport.runExclusive(() => this.getPreloaderCapabilities(true));
    try {
      const response = await this.transport.command(CMD.GET_PL_CAP, 8);
      const view = new DataView(response.buffer, response.byteOffset, response.byteLength);
      const cap0 = view.getUint32(0, false);
      const cap1 = view.getUint32(4, false);
      return {
        raw: [cap0, cap1],
        xflashSupport: Boolean(cap0 & 0x01),
        meidSupport: Boolean(cap0 & 0x02),
        socidSupport: Boolean(cap0 & 0x04)
      };
    } catch (error) {
      return { raw: null, xflashSupport: false, meidSupport: false, socidSupport: false, error: error.message };
    }
  }

  async readA2(address, count = 1, transactionHeld = false) {
    if (!transactionHeld) return this.transport.runExclusive(() => this.readA2(address, count, true));
    await this.transport.echo(new Uint8Array([CMD.READ16_A2]));
    await this.transport.echo(u32be(address));
    await this.transport.echo(u32be(count));
    return this.transport.readU16();
  }

  async readRegisters(address, count = 1, width = 32, transactionHeld = false) {
    if (!transactionHeld) return this.transport.runExclusive(() => this.readRegisters(address, count, width, true));
    if (!Number.isInteger(count) || count < 1 || count > 0x1000) {
      throw new Error("Register read count is out of range.");
    }
    const command = width === 16 ? CMD.READ16 : CMD.READ32;
    await this.transport.echo(new Uint8Array([command]));
    await this.transport.echo(u32be(address));
    await this.transport.echo(u32be(count));
    const status = await this.transport.readU16();
    if (status > 0xff) throw new Error("Register read rejected with status 0x" + status.toString(16));
    const byteCount = count * (width / 8);
    const data = await this.transport.readExact(byteCount);
    const finalStatus = await this.transport.readU16();
    if (finalStatus > 0xff) throw new Error("Register read completion status 0x" + finalStatus.toString(16));
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    return Array.from({ length: count }, (_, index) =>
      width === 16 ? view.getUint16(index * 2, false) : view.getUint32(index * 4, false)
    );
  }

  async writeRegisters(address, values, width = 32, transactionHeld = false) {
    if (!transactionHeld) return this.transport.runExclusive(() => this.writeRegisters(address, values, width, true));
    this.assertTargetWriteAllowed("Register writes");
    const list = Array.isArray(values) ? values : [values];
    if (!list.length || list.length > 0x1000) throw new Error("Register write count is out of range.");
    const command = width === 16 ? CMD.WRITE16 : CMD.WRITE32;
    await this.transport.echo(new Uint8Array([command]));
    await this.transport.echo(u32be(address));
    await this.transport.echo(u32be(list.length));
    const status = await this.transport.readU16();
    if (status > 0xff || status > 3) throw new Error("Register write rejected with status 0x" + status.toString(16));
    for (const value of list) {
      await this.transport.echo(width === 16 ? u16be(value) : u32be(value));
    }
    const finalStatus = await this.transport.readU16();
    if (finalStatus > 0xff) throw new Error("Register write completion status 0x" + finalStatus.toString(16));
    return true;
  }

  async read16(address, count = 1, transactionHeld = false) {
    return this.readRegisters(address, count, 16, transactionHeld);
  }

  async read32(address, count = 1, transactionHeld = false) {
    return this.readRegisters(address, count, 32, transactionHeld);
  }

  async write16(address, values, transactionHeld = false) {
    return this.writeRegisters(address, values, 16, transactionHeld);
  }

  async write32(address, values, transactionHeld = false) {
    return this.writeRegisters(address, values, 32, transactionHeld);
  }

  async disableWatchdogTimer(chip, transactionHeld = false) {
    if (!transactionHeld) return this.transport.runExclusive(() => this.disableWatchdogTimer(chip, true));
    this.assertTargetWriteAllowed("Watchdog register writes");
    if (!chip?.supported || chip.has64bit) return false;
    const hwCode = chip.hwCode;
    const watchdog = chip.watchdog;
    const watchdogValue = watchdog === 0x10007000 ? 0x22000064
      : watchdog === 0x10212000 ? 0x22000000
      : watchdog === 0x10211000 ? 0x22000064
      : watchdog === 0x10007400 ? 0x22000000
      : watchdog === 0xc0000000 ? 0x00002264
      : watchdog === 0xa0030000 ? 0x00002200
      : watchdog === 0x1c00a000 ? 0x22000064
      : watchdog === 0x2200
        ? ([0x6276, 0x8163].includes(hwCode) ? 0x610c0000
          : [0x6251, 0x6516].includes(hwCode) ? 0x80030000
            : hwCode === 0x6255 ? 0x701e0000 : 0x70025000)
        : 0x22000064;

    if ([0x2625, 0x2523, 0x7682, 0x7686, 0x5932].includes(hwCode)) {
      await this.write16(0xa2050000, 0x2200);
      return true;
    }

    if ([0x6575, 0x6577].includes(hwCode)) {
      await this.write16(watchdog, watchdogValue & 0xffff);
      return true;
    }

    if (hwCode === 0x6261) {
      await this.write16(0xa0030000, 0x2200);
      await this.write16(0x83070008, 0xabcd);
      await this.write16(0x83070010, 0x0003);
      const remap = await this.read32(0xa0510000);
      await this.write32(0xa0510000, remap[0] | 2);
      return true;
    }

    await this.write32(watchdog, watchdogValue);
    if (hwCode === 0x6592) await this.write32(0x10000500, 0x22000000);
    return true;
  }

  async getDeviceId(command) {
    const boot = await this.getBootloaderVersion(true);
    await this.transport.write(new Uint8Array([command]));
    const echo = await this.transport.readExact(1);
    if (echo[0] !== command) throw new Error("ID command echo mismatch.");
    const length = await this.transport.readU32();
    if (!length || length > 0x100) throw new Error("Invalid device ID length: " + length);
    const data = await this.transport.readExact(length);
    const statusBytes = await this.transport.readExact(2);
    const status = u16le(statusBytes);
    if (status !== 0) throw new Error("Device ID request failed with status 0x" + status.toString(16));
    return { data, isBrom: boot.isBrom };
  }

  async getMeid() {
    try {
      const result = await this.getDeviceId(CMD.GET_ME_ID);
      return result.data;
    } catch (error) {
      return null;
    }
  }

  async getSocId() {
    try {
      const result = await this.getDeviceId(CMD.GET_SOC_ID);
      return result.data;
    } catch (error) {
      return null;
    }
  }

  async initIotMode(chip, versions) {
    this.assertTargetWriteAllowed("IoT register initialization");
    if (chip.hwCode !== 0x6261) return;
    const RTC = 0xa0710000;
    const PMU = 0xa0700000;
    const GPIO = 0xa0020000;
    const RGU = 0xa0030000;
    if (versions.swVersion === 0x35c0 && versions.hwSubCode === 0x8000) {
      await this.write16(RGU, 0x2200);
      await this.write16(PMU + 0xa28, 0x8000);
      await this.write16(PMU + 0xa24, 2);
      return;
    }
    if (versions.hwSubCode !== 0x8000) return;
    await this.write16(PMU + 0xa28, (await this.read16(PMU + 0xa28))[0] | 0x4000);
    await this.write16(PMU + 0xa00, (await this.read16(PMU + 0xa00))[0] | 0x10);
    await this.write16(RGU, 0x2200);
    await this.write32(GPIO + 0x318, 0x2000);
    await this.write32(GPIO + 0x14, 0x2000);
    await this.write32(GPIO + 0xc58, 0x700000);
    for (const value of [0x1a57, 0x2b68, 0x042e]) await this.write16(RTC + 0x4c, value);
    await this.write16(RTC + 0x10, 0);
    await this.write16(RTC + 0x08, 0);
    await this.write16(RTC + 0x0c, 0);
    await this.write16(RTC + 0x74, 1, true);
    await this.write16(RTC + 0x50, 0xa357);
    await this.write16(RTC + 0x54, 0x67d2);
    await this.write16(RTC + 0x74, 1);
    await this.write16(RTC + 0x68, 0x586a, true);
    await this.write16(RTC + 0x74, 1);
    await this.write16(RTC + 0x68, 0x9136, true);
    await this.write16(RTC + 0x74, 1);
    await this.write16(RTC, 0x430e, true);
    await this.write16(RTC + 0x74, 1);
  }

  async initialize(options = {}) {
    if (this.initializationInFlight) {
      throw new Error("Preloader initialization is already in progress.");
    }
    this.initializationInFlight = true;
    try {
      return await this.transport.runExclusive(() => this.#initialize(options));
    } catch (error) {
      this.initialized = false;
      this.initializing = false;
      this.info = null;
      throw error;
    } finally {
      this.initializationInFlight = false;
    }
  }

  async #initialize(options = {}) {
    this.initialized = false;
    this.initializing = false;
    this.info = null;
    const skipWatchdog = this.readOnly || (options.skipWatchdog ?? this.options.skipWatchdog ?? false);
    const readSocId = options.readSocId ?? this.options.readSocId ?? false;
    const readMeid = options.readMeid ?? this.options.readMeid ?? false;
    const initializeIot = options.initializeIot ?? this.options.initializeIot ?? false;
    this.progress("Reading MediaTek hardware code…");
    let hwCodeWord = null;
    let hardwareReadError = null;
    for (let attempt = 0; attempt < 2 && hwCodeWord === null; attempt++) {
      try {
        await this.transport.echo(new Uint8Array([CMD.GET_HW_CODE]));
        hwCodeWord = await this.transport.readU32();
      } catch (error) {
        hardwareReadError = error;
      }
    }

    let hwCode = hwCodeWord === null ? 0 : (hwCodeWord >>> 16) & 0xffff;
    let hwVersion = hwCodeWord === null ? 0 : hwCodeWord & 0xffff;
    let isIot = false;

    if (!hwCode || hwCode === 0xffff) {
      this.progress("Trying alternate IoT chip identification…");
      try {
        hwVersion = await this.readA2(0x80000000, 1, true);
        hwCode = await this.readA2(0x80000008, 1, true);
        isIot = true;
      } catch (error) {
        throw new Error("GET_HW_CODE and IoT register identification failed: " +
          (hardwareReadError?.message || error.message));
      }
    }

    const chip = getChipConfig(hwCode);
    if (!chip.supported) {
      chip.watchdog = null;
      chip.daPayloadAddress = null;
      chip.bromPayloadAddress = null;
    }

    this.progress("Initializing chipset profile…");
    this.progress("Reading target security configuration…");
    const targetConfig = await this.getTargetConfig(true);
    this.progress("Reading bootloader, BROM and Preloader capabilities…");
    const bootloader = await this.getBootloaderVersion();
    const bromVersion = await this.getBromVersion(true);
    const preloaderCapabilities = await this.getPreloaderCapabilities(true);

    let versions = { hwSubCode: 0, hwVersion, swVersion: 0, reserved: 0 };
    if (!isIot && hwCode !== 0x6261) {
      this.progress("Reading hardware subcode and software version…");
      try {
        versions = await this.getHardwareVersions(true);
      } catch (error) {
        versions.error = error.message;
      }
    }

    chip.hwSubCode = versions.hwSubCode;
    chip.reportedHwVersion = versions.hwVersion;
    chip.hwVersion = versions.hwVersion || hwVersion;
    chip.swVersion = versions.swVersion;
    chip.hwSwVersionReadError = versions.error || null;
    chip.hwSwVersionReadOk = !versions.error;
    chip.isIot = isIot || chip.iot === true || hwCode === 0x6261;

    let meid = null;
    let socid = null;
    if (!chip.isIot && readMeid) {
      this.progress("Reading MEID…");
      meid = await this.getMeid();
      if (meid && readSocId) {
        this.progress("Reading SoC ID…");
        socid = await this.getSocId();
      }
    }

    this.info = {
      chip: {
        ...chip,
        preloaderCapabilities,
        effectiveDaMode: chip.damode === "XFLASH" ||
          (preloaderCapabilities.xflashSupport && (bootloader.value ?? 0) > 1)
          ? "XFLASH"
          : chip.damode || "LEGACY"
      },
      targetConfig,
      bootloaderVersion: bootloader.value,
      bromVersion,
      isBrom: bootloader.isBrom,
      meid,
      socid,
      security: {
        configurationKnown: targetConfig.available === true,
        sbc: Boolean(targetConfig.sbc),
        sla: Boolean(targetConfig.sla),
        daa: Boolean(targetConfig.daa),
        certificateRequired: Boolean(targetConfig.cert),
        memoryReadAuth: Boolean(targetConfig.memread),
        memoryWriteAuth: Boolean(targetConfig.memwrite),
        daaAuthenticated: false,
        certificateAccepted: false,
        requiresAuth: Boolean(targetConfig.sla || targetConfig.daa || targetConfig.sbc ||
          targetConfig.cert || targetConfig.memread || targetConfig.memwrite)
      },
      initialized: false
    };
    this.initializing = true;

    try {
    if (!skipWatchdog && chip.supported && !chip.has64bit) {
      try {
        await this.disableWatchdogTimer(chip, true);
      } catch (error) {
        chip.watchdogInitError = error.message;
      }
    }
    if (chip.isIot && initializeIot) {
      try {
        await this.initIotMode(chip, versions);
      } catch (error) {
        chip.iotInitError = error.message;
      }
    }

    if (this.info.isBrom && this.info.security.daa && options.authData) {
      this.progress("Sending user-provided DA authorization data…");
      await this.sendAuth(options.authData, true);
      this.info.security.daaAuthenticated = true;
    }
    if (this.info.isBrom && this.info.security.certificateRequired && options.certData) {
      this.progress("Sending user-provided root certificate…");
      await this.sendRootCert(options.certData, true);
      this.info.security.certificateAccepted = true;
    }
    } finally {
      this.initializing = false;
    }

    this.initialized = true;
    this.info.initialized = true;
    this.progress("Preloader initialization completed.");
    return this.info;
  }

  async resetToBrom(enabled = true, timeoutMs = 0) {
    this.assertTargetWriteAllowed("BROM reset register writes");
    const chip = this.info?.chip;
    if (!chip?.misc_lock) throw new Error("This chipset has no known USBDL/MISC lock register definition.");
    const maxTimeout = 0x3fff;
    let timeout = timeoutMs === 0 ? maxTimeout : Math.floor(timeoutMs / 1000);
    timeout = (timeout << 2) & 0xfffc;
    let usbdl = (timeout | 0x444c0000) >>> 0;
    if (enabled) usbdl |= 1;
    usbdl &= ~2;
    const misc = chip.misc_lock;
    await this.write32(misc, 0xad98, true);
    await this.write32(misc + 8, 1, true);
    await this.write32(misc, 0, true);
    await this.write32(misc - 0x20, usbdl >>> 0, true);
    return { address: misc - 0x20, value: usbdl >>> 0 };
  }

  prepareDaData(data, signatureLength, maxSize) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (!Number.isInteger(signatureLength) || signatureLength < 0 || signatureLength > bytes.length) {
      throw new Error("Invalid DA signature length.");
    }
    const payload = bytes.subarray(0, bytes.length - signatureLength);
    const signature = bytes.subarray(bytes.length - signatureLength);
    const body = payload.subarray(0, maxSize);
    let combined = concatBytes(body, signature);
    if (combined.length & 1) combined = concatBytes(combined, new Uint8Array([0]));
    return { data: combined, checksum: checksum16Xor(combined) };
  }

  async uploadData(data, expectedChecksum) {
    this.assertTargetWriteAllowed("Binary uploads");
    return this.#transferData(data, expectedChecksum);
  }

  async #transferData(data, expectedChecksum) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    let offset = 0;
    const chunkSize = Math.max(1, this.transport.maxOutPacketSize ?? this.transport.maxPacketSize);
    while (offset < bytes.length) {
      const end = Math.min(offset + chunkSize, bytes.length);
      await this.transport.write(bytes.subarray(offset, end));
      offset = end;
      if (offset % 0x2000 === 0) await this.transport.write(new Uint8Array());
    }
    if (this.info?.chip.hwCode !== 0x2531) {
      await this.transport.write(new Uint8Array());
      await new Promise(resolve => setTimeout(resolve, 120));
    }
    const reply = await this.transport.readExact(4);
    const view = new DataView(reply.buffer, reply.byteOffset, reply.byteLength);
    const checksum = view.getUint16(0, false);
    const status = view.getUint16(2, false);
    if (checksum !== 0 && checksum !== expectedChecksum) {
      throw new Error("Upload checksum mismatch: device=0x" + checksum.toString(16) +
        ", host=0x" + expectedChecksum.toString(16));
    }
    if (status !== 0) throw new Error("Upload failed with status 0x" + status.toString(16));
    return { checksum, status, bytesSent: bytes.length };
  }

  prepareUploadBuffer(data) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (!bytes.byteLength || bytes.byteLength > 0x1000000) {
      throw new Error("Authentication material must be between 1 byte and 16 MiB.");
    }
    let output = bytes.slice();
    if (output.byteLength & 1) {
      output = concatBytes(output, new Uint8Array([0]));
    }
    return { data: output, checksum: checksum16Xor(output) };
  }

  async sendAuth(authData, transactionHeld = false) {
    if (!transactionHeld) return this.transport.runExclusive(() => this.sendAuth(authData, true));
    this.assertAuthorizationUploadAllowed("DAA");
    this.info.security.daaAuthenticated = false;
    try {
      const prepared = this.prepareUploadBuffer(authData);
      await this.transport.echo(new Uint8Array([0xe2]));
      await this.transport.write(u32be(prepared.data.byteLength));
      const reportedLength = await this.transport.readU32();
      if (reportedLength !== prepared.data.byteLength) {
        throw new Error("SEND_AUTH length mismatch: device reported " + reportedLength +
          ", expected " + prepared.data.byteLength + ".");
      }
      const status = await this.transport.readU16();
      if (status !== 0) throw new Error("SEND_AUTH rejected with status 0x" + status.toString(16));
      const result = await this.#transferData(prepared.data, prepared.checksum);
      this.info.security.daaAuthenticated = true;
      return result;
    } catch (error) {
      this.info.security.daaAuthenticated = false;
      throw error;
    }
  }

  async sendRootCert(certData, transactionHeld = false) {
    if (!transactionHeld) return this.transport.runExclusive(() => this.sendRootCert(certData, true));
    this.assertAuthorizationUploadAllowed("CERT");
    this.info.security.certificateAccepted = false;
    try {
      const prepared = this.prepareUploadBuffer(certData);
      await this.transport.echo(new Uint8Array([0xe0]));
      await this.transport.echo(u32be(prepared.data.byteLength));
      const status = await this.transport.readU16();
      if (status !== 0) throw new Error("SEND_CERT rejected with status 0x" + status.toString(16));
      const result = await this.#transferData(prepared.data, prepared.checksum);
      this.info.security.certificateAccepted = true;
      return result;
    } catch (error) {
      this.info.security.certificateAccepted = false;
      throw error;
    }
  }

  async sendDa(address, size, signatureLength, data, transactionHeld = false) {
    if (!transactionHeld) return this.transport.runExclusive(() => this.sendDa(address, size, signatureLength, data, true));
    this.assertTargetWriteAllowed("DA transfer");
    if (!Number.isInteger(address) || address < 0 || address > 0xffffffff) throw new Error("Invalid DA load address.");
    if (!Number.isInteger(size) || size <= 0) throw new Error("Invalid DA image size.");
    const prepared = this.prepareDaData(data, signatureLength, size);
    await this.transport.echo(new Uint8Array([CMD.SEND_DA]));
    await this.transport.echo(u32be(address));
    await this.transport.echo(u32be(prepared.data.length));
    await this.transport.echo(u32be(signatureLength));
    const status = await this.transport.readU16();
    if (status === 0x1d0d) {
      throw new Error("The boot ROM requested SLA authentication; DA transfer has stopped.");
    }
    if (status !== 0) throw new Error("SEND_DA rejected with status 0x" + status.toString(16));
    return this.uploadData(prepared.data, prepared.checksum);
  }

  async jumpDa(address, transactionHeld = false) {
    if (!transactionHeld) return this.transport.runExclusive(() => this.jumpDa(address, true));
    this.assertTargetWriteAllowed("DA execution");
    await this.transport.echo(new Uint8Array([CMD.JUMP_DA]));
    await this.transport.write(u32be(address));
    const returnedAddress = await this.transport.readU32();
    const status = await this.transport.readU16();
    if (returnedAddress !== (address >>> 0)) {
      throw new Error("JUMP_DA returned address 0x" + returnedAddress.toString(16) +
        ", expected 0x" + address.toString(16) + ".");
    }
    if (status !== 0) throw new Error("JUMP_DA failed with status 0x" + status.toString(16));
    await new Promise(resolve => setTimeout(resolve, 100));
    return true;
  }

}

export { CMD as MTK_PRELOADER_COMMANDS };
