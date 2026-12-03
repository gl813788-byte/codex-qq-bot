// A minimal protobuf writer/reader for the few QQ packets this plugin builds.
// Fields are written in the order given; unknown fields are kept when read.

export function encodeVarint(value) {
  let n = BigInt(value);
  if (n < 0n) n = BigInt.asUintN(64, n);
  const bytes = [];
  while (n > 127n) {
    bytes.push(Number((n & 127n) | 128n));
    n >>= 7n;
  }
  bytes.push(Number(n));
  return Buffer.from(bytes);
}

function fieldKey(field, wireType) {
  return encodeVarint((field << 3) | wireType);
}

export function pbBytes(field, value) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value ?? ""), "utf8");
  return Buffer.concat([fieldKey(field, 2), encodeVarint(bytes.length), bytes]);
}

export function pbVarint(field, value) {
  return Buffer.concat([fieldKey(field, 0), encodeVarint(value)]);
}

export function pbMessage(field, parts) {
  return pbBytes(field, Buffer.concat(parts));
}

// Returns { [field]: [values] }: varints as BigInt, length-delimited fields as
// Buffers (decode them again when they are nested messages).
export function decodeProtobuf(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const out = {};
  let offset = 0;
  const readVarint = () => {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      if (offset >= buf.length) throw new Error("truncated varint");
      const byte = buf[offset++];
      result |= BigInt(byte & 127) << shift;
      if (!(byte & 128)) return result;
      shift += 7n;
      if (shift > 63n) throw new Error("varint too long");
    }
  };
  while (offset < buf.length) {
    const key = Number(readVarint());
    const field = key >> 3;
    const wireType = key & 7;
    let value;
    if (wireType === 0) {
      value = readVarint();
    } else if (wireType === 2) {
      const length = Number(readVarint());
      if (offset + length > buf.length) throw new Error("truncated field");
      value = buf.subarray(offset, offset + length);
      offset += length;
    } else if (wireType === 1 || wireType === 5) {
      const size = wireType === 1 ? 8 : 4;
      if (offset + size > buf.length) throw new Error("truncated fixed field");
      value = buf.subarray(offset, offset + size);
      offset += size;
    } else {
      throw new Error(`unsupported wire type ${wireType}`);
    }
    (out[field] ||= []).push(value);
  }
  return out;
}
