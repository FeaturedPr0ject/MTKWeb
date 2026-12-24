function readU16(bytes, offset) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset, true);
}

function readU32(bytes, offset) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true);
}

function readU64(bytes, offset) {
  const value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(offset, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("GPT LBA exceeds JavaScript safe integer range.");
  return Number(value);
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function guid(bytes) {
  const a = [...bytes.subarray(0, 4)].reverse();
  const b = [...bytes.subarray(4, 6)].reverse();
  const c = [...bytes.subarray(6, 8)].reverse();
  const d = [...bytes.subarray(8, 10)];
  const e = [...bytes.subarray(10, 16)];
  const h = values => values.map(value => value.toString(16).padStart(2, "0")).join("");
  return h(a) + "-" + h(b) + "-" + h(c) + "-" + h(d) + "-" + h(e);
}

function isZeroGuid(bytes) {
  return bytes.every(value => value === 0);
}

export function parseGptHeader(bytes, blockSize = 512) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 92) {
    throw new Error("GPT header data is truncated.");
  }
  if (String.fromCharCode(...bytes.subarray(0, 8)) !== "EFI PART") {
    throw new Error("GPT signature was not found at the expected LBA.");
  }

  const headerSize = readU32(bytes, 12);
  if (headerSize < 92 || headerSize > bytes.byteLength) throw new Error("GPT header size is invalid.");
  const header = bytes.slice(0, headerSize);
  const headerCrc = readU32(header, 16);
  header.fill(0, 16, 20);
  const actualHeaderCrc = crc32(header);
  if (headerCrc !== actualHeaderCrc) {
    throw new Error("GPT header CRC mismatch.");
  }

  const currentLba = readU64(bytes, 24);
  const backupLba = readU64(bytes, 32);
  const firstUsableLba = readU64(bytes, 40);
  const lastUsableLba = readU64(bytes, 48);
  const diskGuid = guid(bytes.subarray(56, 72));
  const entriesLba = readU64(bytes, 72);
  const entryCount = readU32(bytes, 80);
  const entrySize = readU32(bytes, 84);
  const entriesCrc = readU32(bytes, 88);

  if (!entryCount || entryCount > 4096) throw new Error("GPT partition entry count is invalid.");
  if (entrySize < 128 || entrySize > 4096 || entrySize % 8 !== 0) {
    throw new Error("GPT partition entry size is invalid.");
  }
  const entriesLength = entryCount * entrySize;
  if (!Number.isSafeInteger(entriesLength) || entriesLength > 0x1000000) {
    throw new Error("GPT partition table exceeds the 16 MiB safety limit.");
  }
  if (!Number.isSafeInteger(entriesLba * blockSize)) {
    throw new Error("GPT partition table offset is invalid.");
  }

  return {
    revision: readU32(bytes, 8),
    headerSize,
    headerCrc,
    currentLba,
    backupLba,
    firstUsableLba,
    lastUsableLba,
    diskGuid,
    entriesLba,
    entryCount,
    entrySize,
    entriesCrc,
    entriesLength,
    entriesOffsetBytes: entriesLba * blockSize,
    blockSize
  };
}

export function parseGptEntries(bytes, header) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < header.entriesLength) {
    throw new Error("GPT partition table data is truncated.");
  }
  const table = bytes.subarray(0, header.entriesLength);
  const actualEntriesCrc = crc32(table);
  if (actualEntriesCrc !== header.entriesCrc) {
    throw new Error("GPT partition table CRC mismatch.");
  }

  const decoder = new TextDecoder("utf-16le");
  const partitions = [];
  for (let index = 0; index < header.entryCount; index++) {
    const offset = index * header.entrySize;
    const entry = table.subarray(offset, offset + header.entrySize);
    const typeBytes = entry.subarray(0, 16);
    if (isZeroGuid(typeBytes)) continue;
    const uniqueBytes = entry.subarray(16, 32);
    const firstLba = readU64(entry, 32);
    const lastLba = readU64(entry, 40);
    const attributes = readU64(entry, 48);
    if (lastLba < firstLba) throw new Error("GPT partition " + index + " has an invalid LBA range.");
    const nameBytes = entry.subarray(56, Math.min(128, entry.byteLength));
    const name = decoder.decode(nameBytes).replace(/\0+$/g, "").trim() || ("partition-" + index);
    partitions.push({
      index,
      name,
      typeGuid: guid(typeBytes),
      uniqueGuid: guid(uniqueBytes),
      firstLba,
      lastLba,
      sectors: lastLba - firstLba + 1,
      startBytes: firstLba * header.blockSize,
      sizeBytes: (lastLba - firstLba + 1) * header.blockSize,
      attributes
    });
  }
  return partitions;
}

export async function readGpt(readFlash, options = {}) {
  if (typeof readFlash !== "function") throw new TypeError("readFlash callback is required.");
  const blockSize = options.blockSize || 512;
  const partition = options.partition || "user";
  const headerSector = await readFlash({ partition, address: blockSize, length: blockSize });
  const header = parseGptHeader(headerSector, blockSize);
  const table = await readFlash({
    partition,
    address: header.entriesOffsetBytes,
    length: header.entriesLength
  });
  return {
    header,
    partitions: parseGptEntries(table, header)
  };
}
