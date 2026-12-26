const HEADER_OFFSET = 0x68;
const FIRST_ENTRY_OFFSET = 0x6c;
const MODERN_ENTRY_SIZE = 0xdc;
const LEGACY_ENTRY_SIZE = 0xd8;
const REGION_RECORD_SIZE = 20;
const MAX_DA_ENTRIES = 4096;

export const DA_MODES = Object.freeze({
  LEGACY: 3,
  XFLASH: 5,
  XML: 6
});

function asBytes(input) {
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new TypeError("Expected an ArrayBuffer or typed-array input.");
}

function viewOf(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function readU16(view, offset, label = "DA header") {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset + 2 > view.byteLength) {
    throw new RangeError(label + " is truncated at offset 0x" + Number(offset).toString(16) + ".");
  }
  return view.getUint16(offset, true);
}

function readU32(view, offset, label = "DA header") {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset + 4 > view.byteLength) {
    throw new RangeError(label + " is truncated at offset 0x" + Number(offset).toString(16) + ".");
  }
  return view.getUint32(offset, true);
}

function findBytes(haystack, needle) {
  outer: for (let offset = 0; offset <= haystack.length - needle.length; offset++) {
    for (let index = 0; index < needle.length; index++) {
      if (haystack[offset + index] !== needle[index]) continue outer;
    }
    return offset;
  }
  return -1;
}

function asciiBytes(value) {
  return new TextEncoder().encode(value);
}

function hex(value, width = 8) {
  return "0x" + Number(value).toString(16).toUpperCase().padStart(width, "0");
}

export class EntryRegion {
  constructor(input) {
    const bytes = asBytes(input);
    if (bytes.byteLength < REGION_RECORD_SIZE) {
      throw new RangeError("EntryRegion requires exactly 20 available bytes.");
    }

    const view = viewOf(bytes);
    this.bufferOffset = readU32(view, 0, "DA region");
    this.length = readU32(view, 4, "DA region");
    this.startAddress = readU32(view, 8, "DA region");
    this.startOffset = readU32(view, 12, "DA region");
    this.signatureLength = readU32(view, 16, "DA region");

    this.m_buf = this.bufferOffset;
    this.m_len = this.length;
    this.m_start_addr = this.startAddress;
    this.m_start_offset = this.startOffset;
    this.m_sig_len = this.signatureLength;
  }

  toJSON() {
    return {
      bufferOffset: this.bufferOffset,
      length: this.length,
      startAddress: this.startAddress,
      startOffset: this.startOffset,
      signatureLength: this.signatureLength
    };
  }
}

export class DA {
  constructor(input, oldLdr = false, v6 = false, options = {}) {
    const bytes = asBytes(input);
    const view = viewOf(bytes);
    const totalSize = options.totalSize ?? bytes.byteLength;
    let offset = 0;

    this.magic = readU16(view, offset); offset += 2;
    this.hwCode = readU16(view, offset); offset += 2;
    this.hwSubCode = readU16(view, offset); offset += 2;
    this.hwVersion = readU16(view, offset); offset += 2;

    this.swVersion = 0;
    if (!oldLdr) {
      this.swVersion = readU16(view, offset); offset += 2;
      this.reserved1 = readU16(view, offset); offset += 2;
    }

    this.pageSize = readU16(view, offset); offset += 2;
    this.reserved3 = readU16(view, offset); offset += 2;
    this.entryRegionIndex = readU16(view, offset); offset += 2;
    this.regionCount = readU16(view, offset); offset += 2;

    const maximumRegions = Math.floor((bytes.byteLength - offset) / REGION_RECORD_SIZE);
    if (this.regionCount > maximumRegions) {
      throw new RangeError(
        "DA region count " + this.regionCount + " exceeds this entry's capacity of " + maximumRegions + "."
      );
    }

    this.regions = [];
    for (let index = 0; index < this.regionCount; index++) {
      const regionOffset = offset + index * REGION_RECORD_SIZE;
      const region = new EntryRegion(bytes.subarray(regionOffset, regionOffset + REGION_RECORD_SIZE));

      if (region.bufferOffset > totalSize ||
          region.length > totalSize - region.bufferOffset) {
        throw new RangeError(
          "DA region " + index + " points outside the file (offset " +
          hex(region.bufferOffset) + ", length " + hex(region.length) +
          ", file size " + hex(totalSize) + ")."
        );
      }
      if (region.signatureLength > region.length) {
        throw new RangeError(
          "DA region " + index + " has a signature length larger than its data length."
        );
      }
      this.regions.push(region);
    }

    this.oldLdr = oldLdr;
    this.v6 = v6;
    this.loader = options.filename || null;

    this.hw_code = this.hwCode;
    this.hw_sub_code = this.hwSubCode;
    this.hw_version = this.hwVersion;
    this.sw_version = this.swVersion;
    this.pagesize = this.pageSize;
    this.entry_region_index = this.entryRegionIndex;
    this.entry_region_count = this.regionCount;
    this.region = this.regions;
    this.old_ldr = this.oldLdr;
  }

  setFilename(filename) {
    this.loader = filename;
  }

  toJSON() {
    return {
      magic: this.magic,
      hwCode: this.hwCode,
      hwSubCode: this.hwSubCode,
      hwVersion: this.hwVersion,
      swVersion: this.swVersion,
      pageSize: this.pageSize,
      entryRegionIndex: this.entryRegionIndex,
      regionCount: this.regionCount,
      oldLdr: this.oldLdr,
      v6: this.v6,
      loader: this.loader,
      regions: this.regions.map(region => region.toJSON())
    };
  }
}

export function parseDaLoader(input, filename = "DA loader", totalSize) {
  const bytes = asBytes(input);
  if (bytes.byteLength < FIRST_ENTRY_OFFSET + 4) {
    throw new RangeError("File is too small to contain the DA loader header.");
  }

  const reportedSize = totalSize ?? bytes.byteLength;
  if (!Number.isSafeInteger(reportedSize) || reportedSize < bytes.byteLength) {
    throw new RangeError("Reported DA file size is invalid or smaller than the supplied data.");
  }

  const view = viewOf(bytes);
  const count = readU32(view, HEADER_OFFSET);
  if (count < 1 || count > MAX_DA_ENTRIES) {
    throw new RangeError("Invalid DA entry count: " + count + ".");
  }

  const oldMarkerOffset = FIRST_ENTRY_OFFSET + LEGACY_ENTRY_SIZE;
  const oldLdr = count > 1 &&
    oldMarkerOffset + 2 <= bytes.byteLength &&
    bytes[oldMarkerOffset] === 0xda &&
    bytes[oldMarkerOffset + 1] === 0xda;
  const stride = oldLdr ? LEGACY_ENTRY_SIZE : MODERN_ENTRY_SIZE;
  const tableEnd = FIRST_ENTRY_OFFSET + count * stride;

  if (!Number.isSafeInteger(tableEnd) || tableEnd > bytes.byteLength) {
    throw new RangeError(
      "DA entry table is truncated: " + count + " entries require " +
      (count * stride) + " bytes after offset 0x6C."
    );
  }

  const v6 = findBytes(bytes.subarray(0, HEADER_OFFSET), asciiBytes("MTK_DA_v6")) !== -1;
  const entries = [];
  const byHardwareCode = new Map();

  for (let index = 0; index < count; index++) {
    const offset = FIRST_ENTRY_OFFSET + index * stride;
    const entry = new DA(
      bytes.subarray(offset, offset + stride),
      oldLdr,
      v6,
      { totalSize: reportedSize, filename }
    );
    entry.index = index;
    entries.push(entry);

    const list = byHardwareCode.get(entry.hwCode) || [];
    list.push(entry);
    byHardwareCode.set(entry.hwCode, list);
  }

  return {
    name: filename,
    filename,
    size: reportedSize,
    suppliedBytes: bytes.byteLength,
    format: oldLdr ? "legacy" : "modern",
    version: v6 ? "V6" : "V5/legacy",
    v6,
    oldLdr,
    entryCount: count,
    stride,
    entries,
    byHardwareCode
  };
}

export function parseDaFile(input, name = "DA", totalSize) {
  return parseDaLoader(input, name, totalSize);
}

export function formatDaEntry(entry) {
  return "HW " + hex(entry.hwCode, 4) +
    " · Sub " + hex(entry.hwSubCode, 4) +
    " · HWVer " + hex(entry.hwVersion, 4) +
    " · SWVer " + hex(entry.swVersion, 4) +
    " · " + entry.regionCount + " regions";
}

export function extractEmi(input, daMode = null) {
  const bytes = asBytes(input).slice();
  const emiHeader = new Uint8Array([0x4d, 0x4d, 0x4d, 0x01, 0x38, 0x00, 0x00, 0x00]);
  const infoMarker = asciiBytes("MTK_BLOADER_INFO_v");
  const mtkBinMarker = asciiBytes("MTK_BIN");
  let payload = bytes;

  const containerOffset = findBytes(payload, emiHeader);
  if (containerOffset !== -1) {
    payload = payload.subarray(containerOffset);
    if (payload.byteLength < 0x30) throw new RangeError("EMI container header is truncated.");

    const view = viewOf(payload);
    const length = readU32(view, 0x20, "EMI container");
    const signatureLength = readU32(view, 0x2c, "EMI container");
    if (length < signatureLength + 4 || length > payload.byteLength) {
      throw new RangeError("EMI container length is invalid.");
    }

    payload = payload.subarray(0, length - signatureLength);
    let dramSize = readU32(viewOf(payload), payload.byteLength - 4, "EMI container");
    if (dramSize === 0) {
      if (payload.byteLength <= 0x800 + 4) throw new RangeError("EMI fallback region is truncated.");
      payload = payload.subarray(0, payload.byteLength - 0x800);
      dramSize = readU32(viewOf(payload), payload.byteLength - 4, "EMI container");
    }
    if (dramSize + 4 > payload.byteLength) throw new RangeError("EMI DRAM data length is invalid.");
    payload = payload.subarray(payload.byteLength - dramSize - 4, payload.byteLength - 4);
  }

  const infoOffset = findBytes(payload, infoMarker);
  if (infoOffset === -1 || infoOffset + infoMarker.length + 2 > payload.byteLength) return null;

  const versionBytes = payload.subarray(infoOffset + infoMarker.length, infoOffset + infoMarker.length + 2);
  const versionText = new TextDecoder("ascii").decode(versionBytes).replace(/\0+$/g, "");
  const version = Number.parseInt(versionText, 10);
  if (!Number.isInteger(version) || version < 0) return null;

  if (infoOffset === 0 && daMode === DA_MODES.XFLASH) {
    return { version, data: payload.slice() };
  }

  const mtkBinOffset = findBytes(payload, mtkBinMarker);
  if (mtkBinOffset !== -1 && mtkBinOffset + 0x0c <= payload.byteLength) {
    return { version, data: payload.slice(mtkBinOffset + 0x0c) };
  }

  return null;
}

export function selectDa(loaderInfo, options = {}) {
  if (!loaderInfo || !(loaderInfo.byHardwareCode instanceof Map)) {
    throw new TypeError("A parsed DA loader result is required.");
  }

  const hardwareCode = Number(options.dacode ?? options.hardwareCode);
  if (!Number.isInteger(hardwareCode)) throw new TypeError("A valid DA or hardware code is required.");

  const hardwareVersion = Number(options.hardwareVersion ?? options.hwVersion ?? 0);
  const softwareVersion = Number(options.softwareVersion ?? options.swVersion ?? 0);
  const hardwareSubCode = Number(options.hardwareSubCode ?? options.hwSubCode ?? 0);
  const candidates = (loaderInfo.byHardwareCode.get(hardwareCode) || []).filter(entry =>
    (hardwareVersion === 0 || entry.hwVersion <= hardwareVersion) &&
    (softwareVersion === 0 || entry.swVersion <= softwareVersion) &&
    (hardwareSubCode === 0 || entry.hwSubCode === 0 || entry.hwSubCode === hardwareSubCode)
  );

  candidates.sort((left, right) =>
    Number(right.hwSubCode === hardwareSubCode) - Number(left.hwSubCode === hardwareSubCode) ||
    right.hwVersion - left.hwVersion ||
    right.swVersion - left.swVersion
  );

  return candidates[0] || null;
}

export function formatHex(value, width = 8) {
  return hex(value, width);
}
