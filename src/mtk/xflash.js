import { readGpt } from "./gpt.js";
import { writeU32LE } from "./binary.js";

const MAGIC = 0xfeeeeeef;
const DATA_TYPE_PROTOCOL_FLOW = 1;

export const XFLASH_COMMANDS = {
  FORMAT: 0x010003,
  WRITE_DATA: 0x010004,
  READ_DATA: 0x010005,
  BOOT_TO: 0x010008,
  DEVICE_CTRL: 0x010009,
  INIT_EXT_RAM: 0x01000a,
  SETUP_ENVIRONMENT: 0x010100,
  SETUP_HW_INIT_PARAMS: 0x010101,
  SET_RESET_KEY: 0x020004,
  SET_CHECKSUM_LEVEL: 0x020003,
  GET_EMMC_INFO: 0x040001,
  GET_NAND_INFO: 0x040002,
  GET_NOR_INFO: 0x040003,
  GET_UFS_INFO: 0x040004,
  GET_PACKET_LENGTH: 0x040007,
  GET_CONNECTION_AGENT: 0x04000a,
  GET_RAM_INFO: 0x04000c,
  CC_OPTIONAL_DOWNLOAD_ACT: 0x080005,
  SYNC_SIGNAL: 0x434e5953
};

export const XFLASH_STORAGE = {
  EMMC: 0x01,
  SDMMC: 0x02,
  NAND: 0x10,
  NOR: 0x20,
  UFS: 0x30
};

export const XFLASH_PARTITIONS = {
  EMMC_BOOT1: 1,
  EMMC_BOOT2: 2,
  EMMC_RPMB: 3,
  EMMC_GP1: 4,
  EMMC_GP2: 5,
  EMMC_GP3: 6,
  EMMC_GP4: 7,
  EMMC_USER: 8,
  UFS_BOOT1: 1,
  UFS_BOOT2: 2,
  UFS_USER: 3,
  UFS_RPMB: 4
};

const u32le = value => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value >>> 0, true);
  return bytes;
};

const u64le = value => {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value), true);
  return bytes;
};

const readU16le = (bytes, offset = 0) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset, true);

const readU32le = (bytes, offset = 0) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true);

const readU64le = (bytes, offset = 0) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(offset, true);

function asBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new TypeError("Expected binary data.");
}

function joinBytes(...parts) {
  const length = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

function frameHeader(length, type = DATA_TYPE_PROTOCOL_FLOW) {
  const header = new Uint8Array(12);
  header.set(writeU32LE(MAGIC), 0);
  header.set(writeU32LE(type), 4);
  header.set(writeU32LE(length), 8);
  return header;
}

function ascii(bytes) {
  return new TextDecoder().decode(bytes).replace(/\0+$/g, "").trim();
}

function sum16(bytes) {
  let total = 0;
  for (const byte of bytes) total = (total + byte) & 0xffff;
  return total;
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function extractEmiFromPreloader(input, damode = "XFLASH") {
  let data = new Uint8Array(asBytes(input));
  const marker = new Uint8Array([0x4d, 0x4d, 0x4d, 0x01, 0x38, 0x00, 0x00, 0x00]);
  const findBytes = (haystack, needle) => {
    outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
      for (let j = 0; j < needle.length; j++) {
        if (haystack[i + j] !== needle[j]) continue outer;
      }
      return i;
    }
    return -1;
  };

  const emiMarker = findBytes(data, marker);
  if (emiMarker !== -1) {
    data = data.subarray(emiMarker);
    if (data.length < 0x30) throw new Error("Preloader EMI header is truncated.");
    const imageLength = readU32le(data, 0x20);
    const signatureLength = readU32le(data, 0x2c);
    if (imageLength <= signatureLength || imageLength > data.length) {
      throw new Error("Preloader EMI image length is invalid.");
    }
    data = data.subarray(0, imageLength - signatureLength);
    if (data.length < 4) throw new Error("Preloader EMI payload is empty.");
    let dramLength = readU32le(data, data.length - 4);
    if (dramLength === 0) {
      if (data.length <= 0x804) throw new Error("Preloader EMI fallback region is truncated.");
      data = data.subarray(0, data.length - 0x800);
      dramLength = readU32le(data, data.length - 4);
    }
    if (!dramLength || dramLength > data.length - 4) {
      throw new Error("Preloader DRAM configuration length is invalid.");
    }
    data = data.subarray(data.length - dramLength - 4, data.length - 4);
  }

  const infoMarker = new TextEncoder().encode("MTK_BLOADER_INFO_v");
  const infoOffset = findBytes(data, infoMarker);
  if (infoOffset < 0) throw new Error("MTK_BLOADER_INFO_v was not found in this preloader.");
  const versionBytes = data.subarray(infoOffset + infoMarker.length, infoOffset + infoMarker.length + 2);
  const versionText = ascii(versionBytes);
  const version = Number.parseInt(versionText, 10);
  if (damode === "XFLASH" && infoOffset === 0) {
    return { version: Number.isFinite(version) ? version : 0, data };
  }

  const binMarker = new TextEncoder().encode("MTK_BIN");
  const binOffset = findBytes(data, binMarker);
  if (binOffset < 0 || binOffset + 0x0c >= data.length) {
    throw new Error("MTK_BIN EMI block was not found in this preloader.");
  }
  return {
    version: Number.isFinite(version) ? version : 0,
    data: data.subarray(binOffset + 0x0c)
  };
}

export class MtkXFlash {
  constructor(transport, options = {}) {
    this.transport = transport;
    this.chip = options.chip || {};
    this.security = options.security || options.preloader?.info?.security || this.chip.security || null;
    this.readOnly = options.readOnly !== false;
    this.onProgress = options.onProgress || (() => {});
    this.stage1Ready = false;
    this.stage1InFlight = false;
    this.stage2InFlight = false;
    this.stage2Ready = false;
    this.stage2Address = null;
    this.stage2Size = 0;
    this.stage2Data = null;
    this.connectionAgent = null;
    this.packetLength = { write: 0x10000, read: 0x100000 };
    this.storage = null;
  }

  progress(message) {
    this.onProgress(message);
  }

  resetStageState() {
    this.stage1Ready = false;
    this.stage2Ready = false;
    this.stage2Address = null;
    this.stage2Size = 0;
    this.stage2Data = null;
    this.connectionAgent = null;
    this.packetLength = { write: 0x10000, read: 0x100000 };
    this.storage = null;
  }

  assertWriteAllowed(operation) {
    if (this.readOnly) {
      throw new Error("Read-only XFlash session: " + operation + " is disabled.");
    }
  }

  async sendFrame(data, type = DATA_TYPE_PROTOCOL_FLOW) {
    const bytes = asBytes(data);
    await this.transport.write(frameHeader(bytes.byteLength, type));
    if (!bytes.byteLength) await this.transport.write(new Uint8Array());
    for (let offset = 0; offset < bytes.byteLength; offset += 0x200) {
      await this.transport.write(bytes.subarray(offset, Math.min(offset + 0x200, bytes.byteLength)));
    }
    return true;
  }

  async sendValue(value) {
    return this.sendFrame(u32le(value));
  }

  async readFrame() {
    const header = await this.transport.readExact(12);
    const magic = readU32le(header, 0);
    const dataType = readU32le(header, 4);
    const length = readU32le(header, 8);
    if (magic !== MAGIC) {
      throw new Error("XFlash response magic mismatch: 0x" + magic.toString(16));
    }
    if (length > 0x4000000) {
      throw new Error("XFlash response exceeds the 64 MiB safety limit.");
    }
    const data = await this.transport.readExact(length);
    return { magic, dataType, length, data };
  }

  async readData() {
    const frame = await this.readFrame();
    return frame.data;
  }

  async readStatus() {
    const data = await this.readData();
    if (data.byteLength === 2) return readU16le(data);
    if (data.byteLength >= 4) {
      const value = readU32le(data);
      return data.byteLength === 4 && value === MAGIC ? 0 : value;
    }
    throw new Error("XFlash status response has an invalid length.");
  }

  async expectStatus(expected = 0, operation = "XFlash command") {
    const status = await this.readStatus();
    if (status !== expected) {
      throw new Error(operation + " failed with status 0x" + status.toString(16).toUpperCase());
    }
    return status;
  }

  async sendParameters(parameters) {
    const list = Array.isArray(parameters) ? parameters : [parameters];
    for (const item of list) {
      const bytes = asBytes(item);
      await this.sendFrame(bytes);
    }
    const status = await this.readStatus();
    if (status !== 0 && status !== 0xc0040050) {
      throw new Error("XFlash parameter transfer failed with status 0x" + status.toString(16).toUpperCase());
    }
    return true;
  }

  async sendDeviceControl(command, parameters = undefined) {
    await this.sendValue(XFLASH_COMMANDS.DEVICE_CTRL);
    await this.expectStatus(0, "DEVICE_CTRL");
    await this.sendValue(command);
    await this.expectStatus(0, "Device control " + hex(command));
    if (parameters === undefined) {
      return this.readData();
    }
    return this.sendParameters(parameters);
  }

  async acknowledge(readStatus = true) {
    if (this.chip.dacode === 0x6781) {
      const packet = new Uint8Array(16);
      const view = new DataView(packet.buffer);
      view.setUint32(0, MAGIC, true);
      view.setUint32(4, DATA_TYPE_PROTOCOL_FLOW, true);
      view.setUint32(8, 4, true);
      view.setUint32(12, 0, true);
      await this.transport.write(packet);
    } else {
      await this.transport.write(frameHeader(4));
      await this.transport.write(u32le(0));
    }
    return readStatus ? this.readStatus() : true;
  }

  async sync() {
    await this.sendValue(XFLASH_COMMANDS.SYNC_SIGNAL);
    return true;
  }

  async setupEnvironment(options = {}) {
    const logLevel = options.logLevel ?? 0;
    const logChannel = options.logChannel === "UART" ? 1
      : options.logChannel === "BOTH" ? 3 : 2;
    const systemOs = options.systemOs ?? 1;
    const parameters = joinBytes(
      u32le(logLevel),
      u32le(logChannel),
      u32le(systemOs),
      u32le(0),
      u32le(0)
    );
    await this.sendValue(XFLASH_COMMANDS.SETUP_ENVIRONMENT);
    await this.sendParameters(parameters);
  }

  async setupHardware() {
    await this.sendValue(XFLASH_COMMANDS.SETUP_HW_INIT_PARAMS);
    await this.sendParameters(u32le(0));
  }

  async uploadStage1(preloader, selection, options = {}, transactionHeld = false) {
    if (!transactionHeld) {
      return this.transport.runExclusive(() =>
        this.uploadStage1(preloader, selection, options, true)
      );
    }
    if (this.stage1InFlight) throw new Error("DA Stage 1 upload is already in progress.");
    this.stage1InFlight = true;
    this.resetStageState();
    try {
      if (!preloader?.initialized || !preloader.info?.chip) {
        throw new Error("Preloader must be initialized before DA Stage 1.");
      }
      this.security = preloader.info.security || null;
      this.assertWriteAllowed("DA Stage 1 upload");
      this.assertMemoryWriteAuthorized("DA Stage 1 upload");
      const effectiveDaMode = preloader.info.chip.effectiveDaMode || preloader.info.chip.damode;
      if (effectiveDaMode !== "XFLASH" && effectiveDaMode !== 5) {
        throw new Error("This Stage 1 implementation is for XFlash DA profiles only.");
      }
      const entry = selection?.entry;
      const loader = selection?.loader;
      if (!entry || !loader?.bytes) throw new Error("A fully downloaded, parsed DA file is required.");
      if (loader.metadata?.version === "V6") {
        throw new Error("The selected DA is V6/XML. XML Stage 1/Stage 2 is not implemented yet; select a V5 XFlash DA.");
      }
      if (!entry.regions || entry.regions.length < 3) {
        throw new Error("Selected DA entry does not contain Stage 1 and Stage 2 regions.");
      }
      const stage1 = entry.regions[1];
      const stage2 = entry.regions[2];
      const binary = asBytes(loader.bytes);
      validateRegion(stage1, binary.byteLength, "DA Stage 1");
      validateRegion(stage2, binary.byteLength, "DA Stage 2");
      const stage1Data = binary.subarray(stage1.bufferOffset, stage1.bufferOffset + stage1.length);
      const stage2Full = binary.subarray(stage2.bufferOffset, stage2.bufferOffset + stage2.length);
      if (stage1Data.byteLength !== stage1.length || stage2Full.byteLength !== stage2.length) {
        throw new Error("DA regions were truncated while extracting the loader.");
      }

      this.progress("Sending XFlash DA Stage 1…");
      await preloader.sendDa(stage1.startAddress, stage1.length, stage1.signatureLength, stage1Data);
      this.progress("Jumping to XFlash DA Stage 1…");
      await preloader.jumpDa(stage1.startAddress);
      const syncByte = await this.transport.readExact(1);
      if (syncByte[0] !== 0xc0) {
        throw new Error("DA Stage 1 sync byte mismatch: 0x" + syncByte[0].toString(16));
      }
      this.progress("Synchronizing XFlash protocol…");
      await this.sync();
      await this.setupEnvironment(options);
      await this.setupHardware();
      const signal = await this.readData();
      if (signal.byteLength !== 4 || readU32le(signal) !== XFLASH_COMMANDS.SYNC_SIGNAL) {
        throw new Error("XFlash Stage 1 did not return the expected SYNC_SIGNAL.");
      }

      const signatureLength = stage2.signatureLength || 0;
      if (signatureLength > stage2Full.byteLength) throw new Error("Stage 2 signature length exceeds region size.");
      this.stage2Data = stage2Full.subarray(0, stage2Full.byteLength - signatureLength);
      this.stage2Address = stage2.startAddress;
      this.stage2Size = this.stage2Data.byteLength;
      this.stage1Ready = true;
      this.progress("XFlash Stage 1 is ready.");
      return {
        stage1Address: stage1.startAddress,
        stage1Size: stage1Data.byteLength,
        stage2Address: this.stage2Address,
        stage2Size: this.stage2Size
      };
    } finally {
      this.stage1InFlight = false;
    }
  }

  async sendEmi(emiData, transactionHeld = false) {
    if (!transactionHeld) return this.transport.runExclusive(() => this.sendEmi(emiData, true));
    this.assertWriteAllowed("EMI initialization");
    if (!this.stage1Ready) throw new Error("XFlash Stage 1 must be ready before EMI initialization.");
    this.assertMemoryWriteAuthorized("EMI initialization");
    const emi = asBytes(emiData);
    if (!emi.byteLength) throw new Error("EMI data is empty.");
    await this.sendValue(XFLASH_COMMANDS.INIT_EXT_RAM);
    await this.expectStatus(0, "INIT_EXT_RAM");
    await delay(10);
    await this.sendValue(emi.byteLength);
    await this.sendParameters(emi);
    return true;
  }

  async bootTo(address, data, options = {}, transactionHeld = false) {
    if (!transactionHeld) return this.transport.runExclusive(() => this.bootTo(address, data, options, true));
    this.assertWriteAllowed("DA boot execution");
    this.assertMemoryWriteAuthorized("DA boot execution");
    const bytes = asBytes(data);
    await this.sendValue(XFLASH_COMMANDS.BOOT_TO);
    await this.expectStatus(0, "BOOT_TO");
    const parameters = joinBytes(u64le(address), u64le(bytes.byteLength));
    await this.transport.write(frameHeader(parameters.byteLength));
    await this.transport.write(parameters);
    await this.sendFrame(bytes);
    await this.expectStatus(0, "Stage 2 data transfer acceptance");
    if (options.timeoutMs !== 0) await delay(options.timeoutMs ?? 500);
    const status = await this.readStatus();
    if (status !== XFLASH_COMMANDS.SYNC_SIGNAL && status !== 0) {
      throw new Error("DA Stage 2 boot failed with status 0x" + status.toString(16).toUpperCase());
    }
    return true;
  }

  async bootStage2(options = {}, transactionHeld = false) {
    if (!transactionHeld) {
      return this.transport.runExclusive(() => this.bootStage2(options, true));
    }
    if (this.stage2InFlight) throw new Error("DA Stage 2 initialization is already in progress.");
    this.stage2InFlight = true;
    this.stage2Ready = false;
    this.storage = null;
    this.connectionAgent = null;
    this.packetLength = { write: 0x10000, read: 0x100000 };
    try {
      this.assertWriteAllowed("DA Stage 2 execution");
      this.assertMemoryWriteAuthorized("DA Stage 2 execution");
      if (!this.stage1Ready || !this.stage2Data) throw new Error("Upload DA Stage 1 before Stage 2.");
      await this.sendDeviceControl(XFLASH_COMMANDS.SET_RESET_KEY, u32le(0x68));
      await this.sendDeviceControl(XFLASH_COMMANDS.SET_CHECKSUM_LEVEL, u32le(0));
      const agentBytes = await this.sendDeviceControl(XFLASH_COMMANDS.GET_CONNECTION_AGENT);
      const agentStatus = await this.readStatus();
      if (agentStatus !== 0) {
        throw new Error("GET_CONNECTION_AGENT failed with status 0x" + agentStatus.toString(16));
      }
      this.connectionAgent = ascii(agentBytes).toLowerCase();
      if (!["brom", "preloader"].includes(this.connectionAgent)) {
        throw new Error("Unknown MTK connection agent: " + (this.connectionAgent || "empty"));
      }

      if (this.connectionAgent === "brom") {
        let emiData = options.emiData || null;
        if (!emiData && typeof options.resolveEmi === "function") {
          this.progress("Reading eMMC CID and searching the online GitHub Preloader catalog…");
          const emmc = await this.getEmmcInfo();
          if (!emmc?.cid || emmc.cid.byteLength < 8) {
            throw new Error("Could not read eMMC CID for automatic GitHub Preloader matching.");
          }
          const resolved = await options.resolveEmi({ cid: emmc.cid, emmc });
          emiData = resolved?.data || null;
          if (emiData) {
            this.progress("GitHub Preloader matched: " + (resolved.name || "unknown") +
              " (EMI v" + (resolved.version ?? "?") + ", " + (resolved.matchedBy || "CID") + ").");
          }
        }
        if (!emiData) {
          throw new Error("No safe GitHub Preloader/EMI match was found. No local firmware folder is required; check the log for the online catalog search result.");
        }
        this.progress("Initializing external DRAM with automatically matched EMI…");
        await this.sendEmi(emiData, true);
      }

      this.progress("Booting XFlash DA Stage 2…");
      await this.bootTo(this.stage2Address, this.stage2Data, {}, true);
      this.progress("DA Stage 2 booted. Querying storage devices…");
      const storage = await this.getStorageInfo(true);
      const packetLength = await this.getPacketLength(true);
      this.storage = storage;
      this.packetLength = packetLength;
      this.stage2Ready = true;
      if (["emmc", "ufs"].includes(this.storage.flashType)) {
        try {
          const blockSize = this.storage.flashType === "ufs"
            ? (this.storage.ufs.blockSize || 512)
            : (this.storage.emmc.blockSize || 512);
          this.storage.gpt = await readGpt(
            range => this.readFlash(range, true),
            { blockSize, partition: "user" }
          );
          this.progress("GPT loaded: " + this.storage.gpt.partitions.length + " partitions.");
        } catch (error) {
          this.storage.gpt = null;
          this.storage.gptError = error.message;
          this.progress("GPT unavailable: " + error.message);
        }
      }
      return {
        connectionAgent: this.connectionAgent,
        stage2Address: this.stage2Address,
        stage2Size: this.stage2Size,
        storage: this.storage,
        packetLength: this.packetLength
      };
    } catch (error) {
      this.stage2Ready = false;
      this.storage = null;
      this.connectionAgent = null;
      this.packetLength = { write: 0x10000, read: 0x100000 };
      throw error;
    } finally {
      this.stage2InFlight = false;
    }
  }

  async getDeviceControlData(command, label) {
    const response = await this.sendDeviceControl(command);
    if (!response.byteLength) {
      throw new Error(label + " is not supported by this DA or storage device.");
    }
    const status = await this.readStatus();
    if (status !== 0) {
      throw new Error(label + " failed with status 0x" + status.toString(16));
    }
    return response;
  }

  async getPacketLength(transactionHeld = false) {
    if (!transactionHeld) return this.transport.runExclusive(() => this.getPacketLength(true));
    const data = await this.getDeviceControlData(XFLASH_COMMANDS.GET_PACKET_LENGTH, "GET_PACKET_LENGTH");
    if (data.byteLength < 8) throw new Error("GET_PACKET_LENGTH response is truncated.");
    const write = readU32le(data, 0);
    const read = readU32le(data, 4);
    if (!write || !read || write > 0x400000 || read > 0x400000) {
      throw new Error("GET_PACKET_LENGTH returned invalid packet sizes.");
    }
    return { write, read };
  }

  async getRamInfo() {
    try {
      const data = await this.getDeviceControlData(XFLASH_COMMANDS.GET_RAM_INFO, "GET_RAM_INFO");
      if (data.byteLength === 24) {
        return {
          sram: parseRamInfo32(data, 0),
          dram: parseRamInfo32(data, 12)
        };
      }
      if (data.byteLength === 48) {
        return {
          sram: parseRamInfo64(data, 0),
          dram: parseRamInfo64(data, 24)
        };
      }
      throw new Error("GET_RAM_INFO returned an unsupported data length.");
    } catch (error) {
      if (isTransportFailure(error)) throw error;
      return { error: error.message, sram: null, dram: null };
    }
  }

  async getEmmcInfo() {
    try {
      const data = await this.getDeviceControlData(XFLASH_COMMANDS.GET_EMMC_INFO, "GET_EMMC_INFO");
      if (data.byteLength < 8 + 64 + 16 + 8) throw new Error("eMMC information is truncated.");
      let offset = 0;
      const type = readU32le(data, offset); offset += 4;
      const blockSize = readU32le(data, offset); offset += 4;
      const sizes = Array.from({ length: 8 }, () => {
        const size = readU64le(data, offset);
        offset += 8;
        return Number(size);
      });
      const cid = data.slice(offset, offset + 16); offset += 16;
      const firmwareVersion = Number(readU64le(data, offset)); offset += 8;
      return {
        type, blockSize,
        boot1Size: sizes[0], boot2Size: sizes[1], rpmbSize: sizes[2],
        gp1Size: sizes[3], gp2Size: sizes[4], gp3Size: sizes[5], gp4Size: sizes[6],
        userSize: sizes[7], cid, firmwareVersion, unknown: data.slice(offset)
      };
    } catch (error) {
      if (isTransportFailure(error)) throw error;
      return { error: error.message, type: 0 };
    }
  }

  async getNandInfo() {
    try {
      const data = await this.getDeviceControlData(XFLASH_COMMANDS.GET_NAND_INFO, "GET_NAND_INFO");
      if (data.byteLength < 45) throw new Error("NAND information is truncated.");
      return {
        type: readU32le(data, 0),
        pageSize: readU32le(data, 4),
        blockSize: readU32le(data, 8),
        spareSize: readU32le(data, 12),
        totalSize: Number(readU64le(data, 16)),
        availableSize: Number(readU64le(data, 24)),
        badBlockTableExists: data[32] !== 0,
        nandId: data.slice(33, 45)
      };
    } catch (error) {
      if (isTransportFailure(error)) throw error;
      return { error: error.message, type: 0 };
    }
  }

  async getNorInfo() {
    try {
      const data = await this.getDeviceControlData(XFLASH_COMMANDS.GET_NOR_INFO, "GET_NOR_INFO");
      if (data.byteLength < 16) throw new Error("NOR information is truncated.");
      return {
        type: readU32le(data, 0),
        pageSize: readU32le(data, 4),
        availableSize: Number(readU64le(data, 8))
      };
    } catch (error) {
      if (isTransportFailure(error)) throw error;
      return { error: error.message, type: 0 };
    }
  }

  async getUfsInfo() {
    try {
      const data = await this.getDeviceControlData(XFLASH_COMMANDS.GET_UFS_INFO, "GET_UFS_INFO");
      if (data.byteLength < 74) throw new Error("UFS information is truncated.");
      let offset = 0;
      const type = readU32le(data, offset); offset += 4;
      const blockSize = readU32le(data, offset); offset += 4;
      const lu2Size = Number(readU64le(data, offset)); offset += 8;
      const lu1Size = Number(readU64le(data, offset)); offset += 8;
      const lu0Size = Number(readU64le(data, offset)); offset += 8;
      return {
        type, blockSize, lu2Size, lu1Size, lu0Size,
        cid: data.slice(offset, offset + 16),
        firmwareVersion: data.slice(offset + 22, offset + 26),
        serial: data.slice(offset + 30, offset + 42)
      };
    } catch (error) {
      if (isTransportFailure(error)) throw error;
      return { error: error.message, type: 0 };
    }
  }

  async getStorageInfo(transactionHeld = false) {
    if (!transactionHeld) return this.transport.runExclusive(() => this.getStorageInfo(true));
    const ram = await this.getRamInfo();
    const emmc = await this.getEmmcInfo();
    const nand = await this.getNandInfo();
    const nor = await this.getNorInfo();
    const ufs = await this.getUfsInfo();
    let flashType = null;
    let flashSize = 0;
    if (emmc.type) {
      flashType = "emmc";
      flashSize = emmc.userSize;
    } else if (ufs.type) {
      flashType = "ufs";
      flashSize = ufs.lu0Size;
    } else if (nand.type) {
      flashType = "nand";
      flashSize = nand.totalSize;
    } else if (nor.type) {
      flashType = "nor";
      flashSize = nor.availableSize;
    }
    if (!flashType) throw new Error("DA Stage 2 did not report a supported storage device.");
    return { flashType, flashSize, ram, emmc, nand, nor, ufs };
  }

  resolveStorage(partition = "user", requestedLength = 0) {
    if (!this.storage) throw new Error("Storage information is not available.");
    const type = this.storage.flashType;
    const len = Number(requestedLength);
    if (!Number.isSafeInteger(len) || len < 0) throw new Error("Invalid transfer length.");

    if (type === "emmc") {
      const emmc = this.storage.emmc;
      const map = {
        user: [XFLASH_STORAGE.EMMC, XFLASH_PARTITIONS.EMMC_USER, emmc.userSize],
        boot1: [XFLASH_STORAGE.EMMC, XFLASH_PARTITIONS.EMMC_BOOT1, emmc.boot1Size],
        boot2: [XFLASH_STORAGE.EMMC, XFLASH_PARTITIONS.EMMC_BOOT2, emmc.boot2Size],
        rpmb: [XFLASH_STORAGE.EMMC, XFLASH_PARTITIONS.EMMC_RPMB, emmc.rpmbSize],
        gp1: [XFLASH_STORAGE.EMMC, XFLASH_PARTITIONS.EMMC_GP1, emmc.gp1Size],
        gp2: [XFLASH_STORAGE.EMMC, XFLASH_PARTITIONS.EMMC_GP2, emmc.gp2Size],
        gp3: [XFLASH_STORAGE.EMMC, XFLASH_PARTITIONS.EMMC_GP3, emmc.gp3Size],
        gp4: [XFLASH_STORAGE.EMMC, XFLASH_PARTITIONS.EMMC_GP4, emmc.gp4Size]
      };
      const result = map[partition];
      if (!result) throw new Error("Unsupported eMMC partition: " + partition);
      return resolveStorageRange(result[0], result[1], result[2], len, "eMMC " + partition);
    }

    if (type === "ufs") {
      const ufs = this.storage.ufs;
      const map = {
        user: [XFLASH_PARTITIONS.UFS_USER, ufs.lu0Size],
        lu0: [XFLASH_PARTITIONS.UFS_USER, ufs.lu0Size],
        boot1: [XFLASH_PARTITIONS.UFS_BOOT1, ufs.lu1Size],
        lu1: [XFLASH_PARTITIONS.UFS_BOOT1, ufs.lu1Size],
        boot2: [XFLASH_PARTITIONS.UFS_BOOT2, ufs.lu2Size],
        lu2: [XFLASH_PARTITIONS.UFS_BOOT2, ufs.lu2Size],
        rpmb: [XFLASH_PARTITIONS.UFS_RPMB, ufs.lu3Size || 0],
        lu3: [XFLASH_PARTITIONS.UFS_RPMB, ufs.lu3Size || 0]
      };
      const result = map[partition];
      if (!result) throw new Error("Unsupported UFS logical unit: " + partition);
      if (partition === "rpmb" || partition === "lu3") {
        throw new Error("UFS LU3/RPMB capacity is not available because this DA response parser has not verified its size field.");
      }
      return resolveStorageRange(XFLASH_STORAGE.UFS, result[0], result[1], len, "UFS " + partition);
    }

    if (type === "nand") {
      if (this.storage.nand?.supportsRawRead !== true) {
        throw new Error("Raw NAND reads are disabled: READ_DATA partition semantics, ECC, OOB and bad-block handling are not verified.");
      }
      return resolveStorageRange(
        XFLASH_STORAGE.NAND,
        XFLASH_PARTITIONS.EMMC_USER,
        this.storage.nand.availableSize,
        len,
        "Raw NAND"
      );
    }

    if (type === "nor") {
      if (this.storage.nor?.supportsRawRead !== true) {
        throw new Error("Raw NOR reads are disabled until READ_DATA partition semantics are verified.");
      }
      return resolveStorageRange(
        XFLASH_STORAGE.NOR,
        XFLASH_PARTITIONS.EMMC_USER,
        this.storage.nor.availableSize,
        len,
        "Raw NOR"
      );
    }

    throw new Error("Unsupported storage type: " + type);
  }

  async beginRead(address, size, storage, partType) {
    await this.sendValue(XFLASH_COMMANDS.READ_DATA);
    await this.expectStatus(0, "READ_DATA");
    const params = buildStorageParameters(storage, partType, address, size);
    await this.sendParameters(params);
    await this.expectStatus(0, "READ_DATA parameters");
  }

  async readFlash(options = {}, transactionHeld = false) {
    if (!transactionHeld) {
      return this.transport.runExclusive(() => this.readFlash(options, true));
    }
    this.requireStage2();
    this.assertMemoryReadAuthorized("Flash read");
    const partition = options.partition || "user";
    const address = Number(options.address ?? 0);
    if (!Number.isSafeInteger(address) || address < 0) throw new Error("Invalid flash read address.");
    const requestedLength = Number(options.length);
    if (!Number.isSafeInteger(requestedLength) || requestedLength <= 0) {
      throw new Error("Invalid flash read length.");
    }
    const resolved = this.resolveStorage(partition, requestedLength);
    const length = resolved.length;
    if (length !== requestedLength || address > resolved.capacity - length) {
      throw new Error("Read range exceeds the selected storage area.");
    }
    if (length > 0x8000000) throw new Error("Single read is limited to 128 MiB in this browser build.");
    await this.beginRead(address, length, resolved.storage, resolved.partType);
    const chunks = [];
    let remaining = length;
    let bytesRead = 0;
    while (remaining > 0) {
      const frame = await this.readFrame();
      if (!frame.data.byteLength) throw new Error("Empty XFlash read data packet.");
      if (frame.data.byteLength > remaining) {
        throw new Error("XFlash returned more data than requested.");
      }
      chunks.push(frame.data);
      await this.acknowledge(false);
      bytesRead += frame.data.byteLength;
      remaining -= frame.data.byteLength;
      this.progress("Read " + bytesRead + " / " + length + " bytes…");
    }

    const finalFrame = await this.readFrame();
    if (finalFrame.data.byteLength !== 4 || readU32le(finalFrame.data) !== 0) {
      throw new Error("XFlash read did not finish with a success status.");
    }
    return joinBytes(...chunks);
  }

  async writeFlash(options = {}, transactionHeld = false) {
    if (!transactionHeld) return this.transport.runExclusive(() => this.writeFlash(options, true));
    this.assertWriteAllowed("flash writes");
    this.requireStage2();
    if (options.confirmed !== true) throw new Error("Flash writes require explicit confirmation.");
    this.assertMemoryWriteAuthorized("Flash operation");
    const partition = options.partition || "user";
    const address = Number(options.address ?? 0);
    if (!Number.isSafeInteger(address) || address < 0) throw new Error("Invalid flash write address.");
    const source = asBytes(options.data);
    let length = Number(options.length ?? source.byteLength);
    if (!Number.isSafeInteger(length) || length <= 0 || length > source.byteLength) {
      throw new Error("Invalid flash write length.");
    }
    const resolved = this.resolveStorage(partition, length);
    if (resolved.length !== length) throw new Error("Write length exceeds the selected storage area.");
    const blockSize = this.storage.flashType === "emmc"
      ? Number(this.storage.emmc?.blockSize)
      : this.storage.flashType === "ufs"
        ? Number(this.storage.ufs?.blockSize)
        : this.storage.flashType === "nand"
          ? Number(this.storage.nand?.pageSize)
          : Number(this.storage.nor?.pageSize);
    if (!Number.isSafeInteger(blockSize) || blockSize <= 0) {
      throw new Error("The storage device reported an invalid write block size.");
    }
    if (address % blockSize !== 0 || length % blockSize !== 0) {
      throw new Error("Write address and length must be aligned to the storage block size (" + blockSize + " bytes). Refusing to pad or overwrite adjacent data.");
    }
    if (length > 0x8000000) throw new Error("Single write is limited to 128 MiB in this browser build.");
    if (address > resolved.capacity - length) throw new Error("Write range exceeds the selected storage area.");
    const advertisedPacketLength = Number(this.packetLength?.write);
    if (!Number.isSafeInteger(advertisedPacketLength) || advertisedPacketLength < blockSize) {
      throw new Error("The DA reported an invalid write packet size.");
    }
    const packetLength = Math.floor(advertisedPacketLength / blockSize) * blockSize;

    await this.sendValue(XFLASH_COMMANDS.WRITE_DATA);
    await this.expectStatus(0, "WRITE_DATA");
    await this.sendParameters(buildStorageParameters(resolved.storage, resolved.partType, address, length));

    let offset = 0;
    while (offset < source.byteLength) {
      const end = Math.min(offset + packetLength, source.byteLength);
      const chunk = source.subarray(offset, end);
      await this.sendParameters(u32le(0));
      await this.sendParameters(u32le(sum16(chunk)));
      await this.sendParameters(chunk);
      offset = end;
      this.progress("Written " + offset + " / " + source.byteLength + " bytes…");
    }

    const status = await this.readStatus();
    if (status !== 0) throw new Error("Flash write failed with status 0x" + status.toString(16));
    await this.sendDeviceControl(XFLASH_COMMANDS.CC_OPTIONAL_DOWNLOAD_ACT);
    return { bytesWritten: length };
  }

  async eraseFlash(options = {}, transactionHeld = false) {
    if (!transactionHeld) return this.transport.runExclusive(() => this.eraseFlash(options, true));
    this.assertWriteAllowed("flash erasure");
    this.requireStage2();
    if (options.confirmed !== true) throw new Error("Flash erasure requires explicit confirmation.");
    this.assertMemoryWriteAuthorized("Flash operation");
    const partition = options.partition || "user";
    const address = Number(options.address ?? 0);
    const length = Number(options.length);
    if (!Number.isSafeInteger(address) || address < 0 ||
        !Number.isSafeInteger(length) || length <= 0 || (address % 512) || (length % 512)) {
      throw new Error("Erase range must use positive 512-byte aligned address and length values.");
    }
    const resolved = this.resolveStorage(partition, length);
    if (resolved.length !== length || address + length > resolved.capacity) {
      throw new Error("Erase range exceeds the selected storage area.");
    }

    await this.sendValue(XFLASH_COMMANDS.FORMAT);
    await this.expectStatus(0, "FORMAT");
    await this.sendParameters(buildStorageParameters(resolved.storage, resolved.partType, address, length));
    let status = await this.readStatus();
    let loops = 0;
    while (status === 0x40040004) {
      if (++loops > 120) throw new Error("Erase operation exceeded the progress safety limit.");
      const progressStatus = await this.readStatus();
      if (progressStatus > 0 && progressStatus < 10000) await delay(Math.min(progressStatus, 3000));
      status = await this.acknowledge(true);
    }
    if (status !== 0x40040005) {
      throw new Error("Flash erase did not complete successfully. Status: 0x" + status.toString(16));
    }
    return { bytesErased: length };
  }

  assertMemoryReadAuthorized(operation = "Flash read") {
    const security = this.security;
    if (security?.configurationKnown !== true) {
      throw new Error(operation + " blocked: target security configuration is unknown.");
    }
    if (security.memoryReadAuth) {
      throw new Error(operation + " blocked: memory-read authorization is required.");
    }
    return true;
  }

  assertMemoryWriteAuthorized(operation = "Flash write") {
    const security = this.security;
    if (security?.configurationKnown !== true) {
      throw new Error(operation + " blocked: target security configuration is unknown.");
    }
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

  requireStage2() {
    if (!this.stage2Ready) throw new Error("DA Stage 2 is not ready.");
    if (!this.storage) throw new Error("Storage information is missing.");
  }
}

function isTransportFailure(error) {
  const message = error instanceof Error ? error.message : String(error);
  return /\\bUSB\\b|WebUSB|Bulk (?:IN|OUT)|device disconnected|session (?:is )?closed|session invalidated|timed?\\s*out|transfer (?:in|out) failed/i.test(message);
}

function resolveStorageRange(storage, partType, capacity, requestedLength, label) {
  if (!Number.isSafeInteger(capacity) || capacity <= 0) {
    throw new Error(label + " has an invalid or zero capacity.");
  }
  return {
    storage,
    partType,
    capacity,
    length: requestedLength ? Math.min(requestedLength, capacity) : capacity
  };
}

function validateRegion(region, totalSize, label) {
  if (!region || !Number.isInteger(region.bufferOffset) || !Number.isInteger(region.length) ||
      !Number.isInteger(region.startAddress) || !Number.isInteger(region.signatureLength) ||
      region.bufferOffset < 0 || region.length <= 0 || region.bufferOffset + region.length > totalSize ||
      region.signatureLength < 0 || region.signatureLength > region.length) {
    throw new Error(label + " metadata is invalid.");
  }
}

function buildStorageParameters(storage, partType, address, length) {
  const params = new Uint8Array(48);
  const view = new DataView(params.buffer);
  view.setUint32(0, storage, true);
  view.setUint32(4, partType, true);
  view.setBigUint64(8, BigInt(address), true);
  view.setBigUint64(16, BigInt(length), true);
  for (let offset = 24; offset < 48; offset += 4) view.setUint32(offset, 0, true);
  return params;
}

function parseRamInfo32(data, offset) {
  return {
    type: readU32le(data, offset),
    baseAddress: readU32le(data, offset + 4),
    size: readU32le(data, offset + 8)
  };
}

function parseRamInfo64(data, offset) {
  return {
    type: Number(readU64le(data, offset)),
    baseAddress: Number(readU64le(data, offset + 8)),
    size: Number(readU64le(data, offset + 16))
  };
}

function hex(value) {
  return "0x" + Number(value).toString(16).toUpperCase().padStart(6, "0");
}
