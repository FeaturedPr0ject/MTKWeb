export const DA_MODES = Object.freeze({
  LEGACY: 3,
  XFLASH: 5,
  XML: 6
});

function asBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  throw new TypeError("Expected an ArrayBuffer or Uint8Array.");
}

function readU16(view, offset) {
  if (offset < 0 || offset + 2 > view.byteLength) {
    throw new RangeError("DA header is truncated.");
  }
  return view.getUint16(offset, true);
}

function readU32(view, offset) {
  if (offset < 0 || offset + 4 > view.byteLength) {
    throw new RangeError("DA loader is truncated.");
  }
  return view.getUint32(offset, true);
}

function findBytes(data, needle, start = 0) {
  outer: for (let i = start; i <= data.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (data[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function ascii(data, start, length) {
  return new TextDecoder("ascii").decode(data.subarray(start, start + length));
}

export class EntryRegion {
  constructor(input) {
    const data = asBytes(input);
    if (data.byteLength < 20) {
      throw new RangeError("EntryRegion requires 20 bytes.");
    }

    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    this.m_buf = readU32(view, 0);
    this.m_len = readU32(view, 4);
    this.m_start_addr = readU32(view, 8);
    this.m_start_offset = readU32(view, 12);
    this.m_sig_len = readU32(view, 16);
  }

  toJSON() {
    return {
      m_buf: this.m_buf,
      m_len: this.m_len,
      m_start_addr: this.m_start_addr,
      m_start_offset: this.m_start_offset,
      m_sig_len: this.m_sig_len
    };
  }
}

export class DA {
  constructor(input, oldLdr = false, v6 = false) {
    const data = asBytes(input);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let offset = 0;

    this.magic = readU16(view, offset);
    offset += 2;
    this.hw_code = readU16(view, offset);
    offset += 2;
    this.hw_sub_code = readU16(view, offset);
    offset += 2;
    this.hw_version = readU16(view, offset);
    offset += 2;

    this.sw_version = 0;
    if (!oldLdr) {
      this.sw_version = readU16(view, offset);
      offset += 2;
      this.reserved1 = readU16(view, offset);
      offset += 2;
    }

    this.pagesize = readU16(view, offset);
    offset += 2;
    this.reserved3 = readU16(view, offset);
    offset += 2;
    this.entry_region_index = readU16(view, offset);
    offset += 2;
    this.entry_region_count = readU16(view, offset);
    offset += 2;

    const requiredLength = offset + this.entry_region_count * 20;
    if (requiredLength > data.byteLength) {
      throw new RangeError("DA entry-region table is truncated.");
    }

    this.region = [];
    for (let i = 0; i < this.entry_region_count; i++) {
      this.region.push(new EntryRegion(data.subarray(offset, offset + 20)));
      offset += 20;
    }

    this.old_ldr = oldLdr;
    this.v6 = v6;
    this.loader = null;
  }

  setFilename(filename) {
    this.loader = filename;
  }

  toJSON() {
    return {
      magic: this.magic,
      hw_code: this.hw_code,
      hw_sub_code: this.hw_sub_code,
      hw_version: this.hw_version,
      sw_version: this.sw_version,
      pagesize: this.pagesize,
      entry_region_index: this.entry_region_index,
      entry_region_count: this.entry_region_count,
      old_ldr: this.old_ldr,
      v6: this.v6,
      loader: this.loader,
      region: this.region
    };
  }
}

export function parseDaLoader(input, filename = "DA loader") {
  const data = asBytes(input);
  if (data.byteLength < 0x70) {
    throw new RangeError("File is too small to contain a DA loader header.");
  }

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const header = data.subarray(0, 0x68);
  const count = readU32(view, 0x68);
  const v6 = findBytes(header, new TextEncoder().encode("MTK_DA_v6")) !== -1;

  if (count > 4096) {
    throw new RangeError("DA loader entry count is unreasonable.");
  }

  const oldMarkerOffset = 0x6c + 0xd8;
  const oldLdr = oldMarkerOffset + 2 <= data.byteLength &&
    data[oldMarkerOffset] === 0xda &&
    data[oldMarkerOffset + 1] === 0xda;
  const stride = oldLdr ? 0xd8 : 0xdc;

  if (0x6c + count * stride > data.byteLength) {
    throw new RangeError("DA loader entry table is truncated.");
  }

  const entries = [];
  const byHardwareCode = new Map();

  for (let i = 0; i < count; i++) {
    const start = 0x6c + i * stride;
    const da = new DA(data.subarray(start, start + stride), oldLdr, v6);
    da.setFilename(filename);

    if ((da.hw_code & 0xff00) === 0x6500 &&
        !filename.toLowerCase().includes("mt6590") &&
        da.hw_code !== 0x6580) {
      continue;
    }

    if (da.hw_code === 0) continue;

    const list = byHardwareCode.get(da.hw_code) || [];
    const duplicate = list.some(existing =>
      existing.hw_version === da.hw_version &&
      existing.sw_version === da.sw_version &&
      existing.hw_sub_code === da.hw_sub_code
    );

    if (!duplicate) {
      list.push(da);
      byHardwareCode.set(da.hw_code, list);
      entries.push(da);
    }
  }

  return {
    filename,
    v6,
    oldLdr,
    entryCount: count,
    stride,
    entries,
    byHardwareCode
  };
}

export function extractEmi(input, daMode = null) {
  const data = asBytes(input).slice();
  const marker = new TextEncoder().encode("MTK_BLOADER_INFO_v");
  const emiHeader = new Uint8Array([0x4d, 0x4d, 0x4d, 0x01, 0x38, 0x00, 0x00, 0x00]);

  let payload = data;
  const emiContainerOffset = findBytes(payload, emiHeader);

  if (emiContainerOffset !== -1) {
    payload = payload.subarray(emiContainerOffset);
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const length = readU32(view, 0x20);
    const signatureLength = readU32(view, 0x2c);

    if (length < signatureLength + 4 || length > payload.byteLength) {
      throw new RangeError("EMI container length is invalid.");
    }

    payload = payload.subarray(0, length - signatureLength);
    let dramSize = readU32(
      new DataView(payload.buffer, payload.byteOffset, payload.byteLength),
      payload.byteLength - 4
    );

    if (dramSize === 0) {
      if (payload.byteLength < 0x804) {
        throw new RangeError("EMI container is too short.");
      }
      payload = payload.subarray(0, payload.byteLength - 0x800);
      dramSize = readU32(
        new DataView(payload.buffer, payload.byteOffset, payload.byteLength),
        payload.byteLength - 4
      );
    }

    if (dramSize + 4 > payload.byteLength) {
      throw new RangeError("EMI DRAM data length is invalid.");
    }

    payload = payload.subarray(payload.byteLength - dramSize - 4, payload.byteLength - 4);
  }

  const versionOffset = findBytes(payload, marker);
  if (versionOffset === -1 || versionOffset + marker.length + 2 > payload.byteLength) {
    return null;
  }

  const versionText = ascii(payload, versionOffset + marker.length, 2).replace(/\0+$/g, "");
  const version = Number.parseInt(versionText, 10);
  if (!Number.isFinite(version)) return null;

  if (versionOffset === 0 && daMode === DA_MODES.XFLASH) {
    return { version, data: payload };
  }

  const mtkBinOffset = findBytes(payload, new TextEncoder().encode("MTK_BIN"));
  if (mtkBinOffset !== -1) {
    return { version, data: payload.subarray(mtkBinOffset + 0x0c) };
  }

  return null;
}

export function selectDa(loaderInfo, {
  hardwareCode,
  hardwareVersion = 0,
  softwareVersion = 0
} = {}) {
  if (!loaderInfo || !(loaderInfo.byHardwareCode instanceof Map)) {
    throw new TypeError("A parsed DA loader result is required.");
  }

  const candidates = loaderInfo.byHardwareCode.get(Number(hardwareCode)) || [];
  return candidates.find(da =>
    (hardwareVersion === 0 || da.hw_version <= hardwareVersion) &&
    (softwareVersion === 0 || da.sw_version <= softwareVersion)
  ) || null;
}
