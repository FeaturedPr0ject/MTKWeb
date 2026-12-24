const asBytes = value => {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new TypeError("Expected ArrayBuffer or typed-array data.");
};

function assertRange(bytes, offset, length) {
  if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length < 0 || offset + length > bytes.byteLength) {
    throw new RangeError("Binary read is outside the supplied buffer.");
  }
}

export function concatBytes(...values) {
  const parts = values.map(asBytes);
  const output = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

export function readU16LE(value, offset = 0) {
  const bytes = asBytes(value);
  assertRange(bytes, offset, 2);
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset, true);
}

export function readU16BE(value, offset = 0) {
  const bytes = asBytes(value);
  assertRange(bytes, offset, 2);
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset, false);
}

export function readU32LE(value, offset = 0) {
  const bytes = asBytes(value);
  assertRange(bytes, offset, 4);
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true);
}

export function readU32BE(value, offset = 0) {
  const bytes = asBytes(value);
  assertRange(bytes, offset, 4);
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, false);
}

export function readU64LE(value, offset = 0) {
  const bytes = asBytes(value);
  assertRange(bytes, offset, 8);
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(offset, true);
}

export function writeU16LE(value) {
  const output = new Uint8Array(2);
  new DataView(output.buffer).setUint16(0, value, true);
  return output;
}

export function writeU16BE(value) {
  const output = new Uint8Array(2);
  new DataView(output.buffer).setUint16(0, value, false);
  return output;
}

export function writeU32LE(value) {
  const output = new Uint8Array(4);
  new DataView(output.buffer).setUint32(0, Number(value) >>> 0, true);
  return output;
}

export function writeU32BE(value) {
  const output = new Uint8Array(4);
  new DataView(output.buffer).setUint32(0, Number(value) >>> 0, false);
  return output;
}

export function writeU64LE(value) {
  const output = new Uint8Array(8);
  new DataView(output.buffer).setBigUint64(0, BigInt(value), true);
  return output;
}

export function swapBytes16(value) {
  const bytes = asBytes(value);
  if (bytes.byteLength % 2 !== 0) throw new RangeError("16-bit byte swap requires an even byte length.");
  const output = bytes.slice();
  for (let offset = 0; offset < output.byteLength; offset += 2) {
    const first = output[offset];
    output[offset] = output[offset + 1];
    output[offset + 1] = first;
  }
  return output;
}

export function checksum16Xor(value) {
  const bytes = asBytes(value);
  let checksum = 0;
  for (let offset = 0; offset < bytes.byteLength; offset += 2) {
    checksum ^= bytes[offset] | ((bytes[offset + 1] || 0) << 8);
  }
  return checksum & 0xffff;
}

export function checksum32SumLE(value) {
  const bytes = asBytes(value);
  let sum = 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  for (; offset + 4 <= bytes.byteLength; offset += 4) sum = (sum + view.getUint32(offset, true)) >>> 0;
  for (; offset < bytes.byteLength; offset++) sum = (sum + bytes[offset]) >>> 0;
  return sum >>> 0;
}
