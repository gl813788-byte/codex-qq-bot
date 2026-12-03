// A minimal JCE (TARS) writer/reader for QQ's legacy "Uni" requests.
// Values are written by position: index = tag; null/undefined are skipped.
// Integers pick the smallest width, Buffers become SIMPLE_LIST bytes, Maps
// become MAP, jceStruct([...]) becomes a nested struct.

const INT8 = 0;
const INT16 = 1;
const INT32 = 2;
const INT64 = 3;
const STRING1 = 6;
const STRING4 = 7;
const MAP = 8;
const LIST = 9;
const STRUCT_BEGIN = 10;
const STRUCT_END = 11;
const ZERO = 12;
const SIMPLE_LIST = 13;

export function jceStruct(fields) {
  return { jceStruct: fields };
}

function head(type, tag) {
  return tag < 15 ? Buffer.from([(tag << 4) | type]) : Buffer.from([0xf0 | type, tag]);
}

function element(tag, value) {
  if (value === null || value === undefined) return Buffer.alloc(0);
  if (typeof value === "string") {
    const bytes = Buffer.from(value, "utf8");
    if (bytes.length <= 255) return Buffer.concat([head(STRING1, tag), Buffer.from([bytes.length]), bytes]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    return Buffer.concat([head(STRING4, tag), length, bytes]);
  }
  if (Buffer.isBuffer(value)) {
    return Buffer.concat([head(SIMPLE_LIST, tag), head(INT8, 0), element(0, value.length), value]);
  }
  if (typeof value === "number" || typeof value === "bigint") {
    const n = BigInt(value);
    if (n === 0n) return head(ZERO, tag);
    if (n >= -128n && n <= 127n) return Buffer.concat([head(INT8, tag), Buffer.from([Number(n) & 0xff])]);
    if (n >= -32768n && n <= 32767n) {
      const bytes = Buffer.alloc(2);
      bytes.writeInt16BE(Number(n));
      return Buffer.concat([head(INT16, tag), bytes]);
    }
    if (n >= -2147483648n && n <= 2147483647n) {
      const bytes = Buffer.alloc(4);
      bytes.writeInt32BE(Number(n));
      return Buffer.concat([head(INT32, tag), bytes]);
    }
    const bytes = Buffer.alloc(8);
    bytes.writeBigInt64BE(n);
    return Buffer.concat([head(INT64, tag), bytes]);
  }
  if (value instanceof Map) {
    const parts = [head(MAP, tag), element(0, value.size)];
    for (const [key, item] of value) parts.push(element(0, key), element(1, item));
    return Buffer.concat(parts);
  }
  if (Array.isArray(value)) {
    return Buffer.concat([head(LIST, tag), element(0, value.length), ...value.map((item) => element(0, item))]);
  }
  if (value && Array.isArray(value.jceStruct)) {
    return Buffer.concat([head(STRUCT_BEGIN, tag), encodeJce(value.jceStruct), head(STRUCT_END, 0)]);
  }
  throw new TypeError(`unsupported JCE value: ${typeof value}`);
}

export function encodeJce(fields) {
  return Buffer.concat(fields.map((value, tag) => element(tag, value)));
}

// Reads every top-level field into { [tag]: value }.
export function decodeJce(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  let offset = 0;
  const need = (size) => {
    if (offset + size > buf.length) throw new Error("truncated JCE data");
  };
  const readHead = () => {
    need(1);
    const byte = buf[offset++];
    let tag = byte >> 4;
    if (tag === 15) {
      need(1);
      tag = buf[offset++];
    }
    return { tag, type: byte & 15 };
  };
  const readValue = (type) => {
    switch (type) {
      case INT8: need(1); return buf.readInt8(offset++);
      case INT16: { need(2); const v = buf.readInt16BE(offset); offset += 2; return v; }
      case INT32: { need(4); const v = buf.readInt32BE(offset); offset += 4; return v; }
      case INT64: { need(8); const v = buf.readBigInt64BE(offset); offset += 8; return v; }
      case 4: { need(4); const v = buf.readFloatBE(offset); offset += 4; return v; }
      case 5: { need(8); const v = buf.readDoubleBE(offset); offset += 8; return v; }
      case STRING1: { need(1); const n = buf[offset++]; need(n); const v = buf.subarray(offset, offset + n).toString("utf8"); offset += n; return v; }
      case STRING4: { need(4); const n = buf.readUInt32BE(offset); offset += 4; need(n); const v = buf.subarray(offset, offset + n).toString("utf8"); offset += n; return v; }
      case MAP: {
        const size = Number(readValue(readHead().type));
        const map = {};
        for (let i = 0; i < size; i += 1) {
          const key = readValue(readHead().type);
          map[String(key)] = readValue(readHead().type);
        }
        return map;
      }
      case LIST: {
        const size = Number(readValue(readHead().type));
        const list = [];
        for (let i = 0; i < size; i += 1) list.push(readValue(readHead().type));
        return list;
      }
      case STRUCT_BEGIN: {
        const struct = {};
        for (;;) {
          const field = readHead();
          if (field.type === STRUCT_END) return struct;
          struct[field.tag] = readValue(field.type);
        }
      }
      case ZERO: return 0;
      case SIMPLE_LIST: {
        readHead();
        const size = Number(readValue(readHead().type));
        need(size);
        const v = buf.subarray(offset, offset + size);
        offset += size;
        return v;
      }
      default: throw new Error(`unsupported JCE type ${type}`);
    }
  };
  const out = {};
  while (offset < buf.length) {
    const field = readHead();
    out[field.tag] = readValue(field.type);
  }
  return out;
}

// RequestPacket v3 carrying one named struct, as QQ's Uni servants expect.
export function encodeUniRequest(servant, func, name, structFields, requestId = 0) {
  const payload = encodeJce([jceStruct(structFields)]);
  return encodeJce([null, 3, 0, 0, requestId, servant, func, encodeJce([new Map([[name, payload]])]), 0, new Map(), new Map()]);
}

// The struct inside a RequestPacket v3 response, as { [tag]: value }.
export function decodeUniResponse(buffer) {
  const packet = decodeJce(buffer);
  if (!Buffer.isBuffer(packet[7])) throw new Error("response has no body");
  const map = decodeJce(packet[7])[0] || {};
  let nested = Object.values(map)[0];
  if (nested && !Buffer.isBuffer(nested) && typeof nested === "object") nested = Object.values(nested)[0];
  if (!Buffer.isBuffer(nested)) throw new Error("response has no struct");
  return decodeJce(nested)[0] || {};
}
