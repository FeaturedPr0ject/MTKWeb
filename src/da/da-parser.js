const HEADER_OFFSET = 0x68;
const FIRST_ENTRY_OFFSET = 0x6c;
const ENTRY_SIZE = 0xdc;
const OLD_ENTRY_SIZE = 0xd8;
const MAX_REGIONS = 16;

function u16(view, offset) {
  if (offset + 2 > view.byteLength) throw new Error("DA header is truncated.");
  return view.getUint16(offset, true);
}

function u32(view, offset) {
  if (offset + 4 > view.byteLength) throw new Error("DA header is truncated.");
  return view.getUint32(offset, true);
}

export function parseDaFile(buffer, name = "DA", totalSize = buffer.byteLength) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 0x70) {
    throw new Error("Invalid or truncated DA file.");
  }

  const view = new DataView(buffer);
  const count = u32(view, HEADER_OFFSET);
  if (!count || count > 512) throw new Error("Invalid DA entry count: " + count);

  const oldMarkerOffset = FIRST_ENTRY_OFFSET + OLD_ENTRY_SIZE;
  const oldFormat = oldMarkerOffset + 2 <= view.byteLength &&
    view.getUint16(oldMarkerOffset, true) === 0xdada;
  const stride = oldFormat ? OLD_ENTRY_SIZE : ENTRY_SIZE;
  const isV6 = new Uint8Array(buffer, 0, Math.min(0x68, buffer.byteLength))
    .some((_, index, bytes) => index <= bytes.length - 9 &&
      bytes[index] === 0x4d && bytes[index + 1] === 0x54 &&
      bytes[index + 2] === 0x4b && bytes[index + 3] === 0x5f &&
      bytes[index + 4] === 0x44 && bytes[index + 5] === 0x41 &&
      bytes[index + 6] === 0x5f && bytes[index + 7] === 0x76 &&
      bytes[index + 8] === 0x36);

  const entries = [];
  for (let index = 0; index < count; index++) {
    const offset = FIRST_ENTRY_OFFSET + index * stride;
    if (offset + 20 > view.byteLength) throw new Error("DA entry table exceeds file size.");

    const entry = {
      index,
      magic: u16(view, offset),
      hwCode: u16(view, offset + 2),
      hwSubCode: u16(view, offset + 4),
      hwVersion: u16(view, offset + 6),
      swVersion: oldFormat ? 0 : u16(view, offset + 8),
      pageSize: u16(view, offset + (oldFormat ? 8 : 12)),
      entryRegionIndex: u16(view, offset + (oldFormat ? 12 : 16)),
      regionCount: u16(view, offset + (oldFormat ? 14 : 18)),
      regions: []
    };

    if (entry.regionCount > MAX_REGIONS) throw new Error("Unreasonable DA region count.");
    for (let regionIndex = 0; regionIndex < entry.regionCount; regionIndex++) {
      const regionOffset = offset + (oldFormat ? 16 : 20) + regionIndex * 20;
      if (regionOffset + 20 > offset + stride || regionOffset + 20 > view.byteLength) {
        throw new Error("DA region table is truncated.");
      }
      const region = {
        bufferOffset: u32(view, regionOffset),
        length: u32(view, regionOffset + 4),
        startAddress: u32(view, regionOffset + 8),
        startOffset: u32(view, regionOffset + 12),
        signatureLength: u32(view, regionOffset + 16)
      };
      if (region.length > 0 &&
          (region.bufferOffset >= totalSize ||
           region.length > totalSize - region.bufferOffset)) {
        throw new Error(
          "DA entry " + index + ", region " + regionIndex +
          " points outside the file (offset 0x" + region.bufferOffset.toString(16) +
          ", length 0x" + region.length.toString(16) +
          ", file size 0x" + totalSize.toString(16) + ")."
        );
      }
      entry.regions.push(region);
    }
    entries.push(entry);
  }

  return { name, size: totalSize, format: oldFormat ? "legacy" : "modern",
    version: isV6 ? "V6" : "V5/legacy", entries };
}

export function formatDaEntry(entry) {
  return "HW " + hex(entry.hwCode) +
    " · Sub " + hex(entry.hwSubCode) +
    " · HWVer " + hex(entry.hwVersion) +
    " · SWVer " + hex(entry.swVersion) +
    " · " + entry.regionCount + " regions";
}

function hex(value) {
  return "0x" + Number(value).toString(16).toUpperCase().padStart(4, "0");
}
