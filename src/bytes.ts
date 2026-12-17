/** MagicSDK V3 与 bootstrap 共用的字节、hex 与标准 Base64 工具。 */

export const B64_STD =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const B64_STD_REV = (() => {
  const map = new Int16Array(128);
  map.fill(-1);
  for (let index = 0; index < B64_STD.length; index += 1) {
    map[B64_STD.charCodeAt(index)] = index;
  }
  return map;
})();

export function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const b0 = bytes[index];
    const b1 = index + 1 < bytes.length ? bytes[index + 1] : 0;
    const b2 = index + 2 < bytes.length ? bytes[index + 2] : 0;
    const trip = (b0 << 16) | (b1 << 8) | b2;
    out += B64_STD.charAt((trip >> 18) & 63);
    out += B64_STD.charAt((trip >> 12) & 63);
    out += index + 1 < bytes.length ? B64_STD.charAt((trip >> 6) & 63) : "=";
    out += index + 2 < bytes.length ? B64_STD.charAt(trip & 63) : "=";
  }
  return out;
}

/** 标准 Base64 解码：忽略空白、填充与字母表外字符，与源实现一致。 */
export function base64ToBytes(value: string): Uint8Array {
  if (!value) return new Uint8Array(0);
  const textValue = String(value).replace(/[\r\n\s=]+/g, "");
  const out = new Uint8Array(Math.floor((textValue.length * 3) / 4));
  let position = 0;
  let buffer = 0;
  let bits = 0;
  for (let index = 0; index < textValue.length; index += 1) {
    const code = textValue.charCodeAt(index);
    const value6 = code < 128 ? B64_STD_REV[code] : -1;
    if (value6 < 0) continue;
    buffer = (buffer << 6) | value6;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[position] = (buffer >> bits) & 0xff;
      position += 1;
    }
  }
  return position === out.length ? out : out.subarray(0, position);
}

export function utf8ToBytes(value: string): Uint8Array {
  const out: number[] = [];
  for (let index = 0; index < value.length; index += 1) {
    let code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const low = value.charCodeAt(index + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
        index += 1;
      }
    }
    if (code < 0x80) out.push(code);
    else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      out.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(out);
}

export function bytesToUtf8(bytes: Uint8Array): string {
  let out = "";
  for (let index = 0; index < bytes.length; ) {
    const first = bytes[index++] & 0xff;
    let code: number;
    if (first < 0x80) code = first;
    else if ((first & 0xe0) === 0xc0 && index < bytes.length) {
      code = ((first & 0x1f) << 6) | (bytes[index++] & 0x3f);
    } else if ((first & 0xf0) === 0xe0 && index + 1 < bytes.length) {
      code =
        ((first & 0x0f) << 12) |
        ((bytes[index++] & 0x3f) << 6) |
        (bytes[index++] & 0x3f);
    } else if ((first & 0xf8) === 0xf0 && index + 2 < bytes.length) {
      code =
        ((first & 0x07) << 18) |
        ((bytes[index++] & 0x3f) << 12) |
        ((bytes[index++] & 0x3f) << 6) |
        (bytes[index++] & 0x3f);
    } else {
      code = 0xfffd;
    }
    if (code <= 0xffff) out += String.fromCharCode(code);
    else {
      const rest = code - 0x10000;
      out += String.fromCharCode(
        0xd800 | (rest >> 10),
        0xdc00 | (rest & 0x3ff),
      );
    }
  }
  return out;
}

export function hexToBytes(value: string): Uint8Array {
  const clean = String(value).replace(/\s+/g, "");
  const out = new Uint8Array(clean.length >> 1);
  for (let index = 0; index < out.length; index += 1) {
    out[index] =
      Number.parseInt(clean.slice(index * 2, index * 2 + 2), 16) & 0xff;
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let index = 0; index < bytes.length; index += 1) {
    out += bytes[index].toString(16).padStart(2, "0");
  }
  return out;
}

export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function readU16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 8) | bytes[offset + 1]) >>> 0;
}

export function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

export function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

export function writeU32BE(
  bytes: Uint8Array,
  offset: number,
  value: number,
): void {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

export function writeU32LE(
  bytes: Uint8Array,
  offset: number,
  value: number,
): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

export function writeU64BE(value: number): Uint8Array {
  const out = new Uint8Array(8);
  const high = Math.floor(value / 4_294_967_296) >>> 0;
  const low = value >>> 0;
  writeU32BE(out, 0, high);
  writeU32BE(out, 4, low);
  return out;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) {
    diff |= a[index] ^ b[index];
  }
  return diff === 0;
}
