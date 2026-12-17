import { binary, crypto as hostCrypto } from "@plugscape/sdk";
import { BF_TABLE_B64 } from "./blowfish-table.ts";
import {
  base64ToBytes,
  bytesEqual,
  concatBytes,
  readU16BE,
  readU32BE,
  readU32LE,
  utf8ToBytes,
  writeU32BE,
  writeU64BE,
} from "./bytes.ts";

/** MagicSDK V3 的 0xe4：自定义流 XOR。 */
export function magicXorEncrypt(
  plain: Uint8Array,
  key: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(plain.length);
  let previous = 0x5a;
  for (let index = 0; index < plain.length; index += 1) {
    const x =
      (plain[index] ^ (key[index & 7] ?? 0) ^ ((previous + index) & 0xff)) &
      0xff;
    const cipher = ((x << 3) | (x >>> 5)) & 0xff;
    out[index] = cipher;
    previous = cipher;
  }
  return out;
}

export function magicXorDecrypt(
  cipher: Uint8Array,
  key: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(cipher.length);
  let previous = 0x5a;
  for (let index = 0; index < cipher.length; index += 1) {
    const current = cipher[index];
    const rotated = ((current >>> 3) | (current << 5)) & 0xff;
    out[index] =
      (rotated ^ ((previous + index) & 0xff) ^ (key[index & 7] ?? 0)) & 0xff;
    previous = current;
  }
  return out;
}

/** MagicSDK V3 的 0x19：以 S 表偏移初始化的变体 RC4，加解密同一函数。 */
export function magicRc4(data: Uint8Array, key: Uint8Array): Uint8Array {
  const state = new Uint8Array(256);
  for (let index = 0; index < 256; index += 1) {
    state[index] = (index + 13) & 0xff;
  }
  let j = 0;
  for (let index = 0; index < 256; index += 1) {
    j = (j + state[index] + (key[index & 15] ?? 0) + (index ^ 0xaa)) & 0xff;
    const temporary = state[index];
    state[index] = state[j];
    state[j] = temporary;
  }
  const out = new Uint8Array(data.length);
  let i = 0x11;
  j = 0x22;
  for (let index = 0; index < data.length; index += 1) {
    i = (i + j + 1) & 0xff;
    j = (j + state[i]) & 0xff;
    const temporary = state[i];
    state[i] = state[j];
    state[j] = temporary;
    const position = ((state[i] + state[j]) ^ (key[index & 15] ?? 0)) & 0xff;
    out[index] = data[index] ^ state[position];
  }
  return out;
}

/** MagicSDK V3 的 0x82：自定义字母表 Base64。 */
const MB64_ALPHA =
  "ghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/abcdef";

/**
 * 主机的 Base64 解码器支持自定义字母表：一次原生 transform 完成
 * ASCII 文本解码 + Base64 解码（替代逐字节 JS 循环）。
 */
export async function magicBase64Decode(data: Uint8Array): Promise<Uint8Array> {
  return binary.transform(data, [
    { op: "decodeText", encoding: "us-ascii" },
    {
      op: "base64Decode",
      alphabet: MB64_ALPHA,
      ignoreWhitespace: true,
    },
  ] as const);
}

/** MagicSDK V3 的 0x9a：delta=0xb7e15163、32 轮、BE、PKCS#7 的 TEA 变体。 */
export function magicTeaDecrypt(data: Uint8Array, key: Uint8Array): Uint8Array {
  const k0 = readU32BE(key, 0);
  const k1 = readU32BE(key, 4);
  const k2 = readU32BE(key, 8);
  const k3 = readU32BE(key, 12);
  const delta = 0xb7e15163;
  const out = new Uint8Array(data.length);
  for (let offset = 0; offset < data.length; offset += 8) {
    let v0 = readU32BE(data, offset);
    let v1 = readU32BE(data, offset + 4);
    let sum = Math.imul(delta, 32) >>> 0;
    for (let round = 0; round < 32; round += 1) {
      const mix1 =
        (((v0 << 5) >>> 0) + k2) ^ ((v0 + sum) >>> 0) ^ ((v0 >>> 3) + k3);
      v1 = (v1 - mix1) >>> 0;
      const mix0 =
        (((v1 << 5) >>> 0) + k0) ^ ((v1 + sum) >>> 0) ^ ((v1 >>> 3) + k1);
      v0 = (v0 - mix0) >>> 0;
      sum = (sum - delta) >>> 0;
    }
    writeU32BE(out, offset, v0);
    writeU32BE(out, offset + 4, v1);
  }
  const pad = out[out.length - 1];
  if (pad < 1 || pad > 8 || pad > out.length) {
    throw new Error("bad TEA pad");
  }
  return out.subarray(0, out.length - pad);
}

/** MagicSDK V3 的 0x3b：常量串 "mAgic CHACha ROu"、ctr=1、rol 15/11/9/6 的 ChaCha20。 */
const CHACHA_CONSTS = (() => {
  const bytes = utf8ToBytes("mAgic CHACha ROu");
  return new Uint32Array([
    readU32LE(bytes, 0),
    readU32LE(bytes, 4),
    readU32LE(bytes, 8),
    readU32LE(bytes, 12),
  ]);
})();

function rotl32(value: number, shift: number): number {
  return ((value << shift) | (value >>> (32 - shift))) >>> 0;
}

function chachaQuarter(
  state: Uint32Array,
  a: number,
  b: number,
  c: number,
  d: number,
): void {
  state[a] = (state[a] + state[b]) >>> 0;
  state[d] = rotl32(state[d] ^ state[a], 15);
  state[c] = (state[c] + state[d]) >>> 0;
  state[b] = rotl32(state[b] ^ state[c], 11);
  state[a] = (state[a] + state[b]) >>> 0;
  state[d] = rotl32(state[d] ^ state[a], 9);
  state[c] = (state[c] + state[d]) >>> 0;
  state[b] = rotl32(state[b] ^ state[c], 6);
}

export function magicChaCha20(data: Uint8Array, key: Uint8Array): Uint8Array {
  const initial = new Uint32Array(16);
  const state = new Uint32Array(16);
  const keyStream = new Uint8Array(64);
  initial[0] = CHACHA_CONSTS[0];
  initial[1] = CHACHA_CONSTS[1];
  initial[2] = CHACHA_CONSTS[2];
  initial[3] = CHACHA_CONSTS[3];
  for (let index = 0; index < 8; index += 1) {
    initial[4 + index] = readU32LE(key, index * 4);
  }
  initial[13] = readU32LE(key, 32);
  initial[14] = readU32LE(key, 36);
  initial[15] = readU32LE(key, 40);

  const out = new Uint8Array(data.length);
  let counter = 1;
  for (let offset = 0; offset < data.length; offset += 64) {
    initial[12] = counter >>> 0;
    for (let index = 0; index < 16; index += 1) state[index] = initial[index];
    for (let round = 0; round < 10; round += 1) {
      chachaQuarter(state, 0, 4, 8, 12);
      chachaQuarter(state, 1, 5, 9, 13);
      chachaQuarter(state, 2, 6, 10, 14);
      chachaQuarter(state, 3, 7, 11, 15);
      chachaQuarter(state, 0, 5, 10, 15);
      chachaQuarter(state, 1, 6, 11, 12);
      chachaQuarter(state, 2, 7, 8, 13);
      chachaQuarter(state, 3, 4, 9, 14);
    }
    for (let word = 0; word < 16; word += 1) {
      const value = (state[word] + initial[word]) >>> 0;
      keyStream[word * 4] = value & 0xff;
      keyStream[word * 4 + 1] = (value >>> 8) & 0xff;
      keyStream[word * 4 + 2] = (value >>> 16) & 0xff;
      keyStream[word * 4 + 3] = (value >>> 24) & 0xff;
    }
    const limit = Math.min(64, data.length - offset);
    for (let index = 0; index < limit; index += 1) {
      out[offset + index] = data[offset + index] ^ keyStream[index];
    }
    counter += 1;
  }
  return out;
}

/* ==================== MagicSDK V3 Blowfish（定制 P/S 表） ==================== */

let bfP0: Uint32Array | null = null;
let bfS0: Uint32Array[] | null = null;

function ensureBlowfishTables(): void {
  if (bfP0) return;
  const raw = base64ToBytes(BF_TABLE_B64);
  bfP0 = new Uint32Array(18);
  for (let index = 0; index < 18; index += 1) {
    bfP0[index] = readU32LE(raw, index * 4);
  }
  bfS0 = [
    new Uint32Array(256),
    new Uint32Array(256),
    new Uint32Array(256),
    new Uint32Array(256),
  ];
  for (let table = 0; table < 4; table += 1) {
    const base = 72 + table * 1024;
    for (let index = 0; index < 256; index += 1) {
      bfS0[table][index] = readU32LE(raw, base + index * 4);
    }
  }
}

function blowfishF(sboxes: Uint32Array[], x: number): number {
  return (
    ((((sboxes[0][(x >>> 24) & 0xff] + sboxes[1][(x >>> 16) & 0xff]) >>> 0) ^
      sboxes[2][(x >>> 8) & 0xff]) +
      sboxes[3][x & 0xff]) >>>
    0
  );
}

function blowfishEncryptBlock(
  p: Uint32Array,
  sboxes: Uint32Array[],
  state: [number, number],
): void {
  let left = state[0];
  let right = state[1];
  for (let round = 0; round < 16; round += 1) {
    left = (left ^ p[round]) >>> 0;
    right = (right ^ blowfishF(sboxes, left)) >>> 0;
    const temporary = left;
    left = right;
    right = temporary;
  }
  const temporary = left;
  left = right;
  right = temporary;
  right = (right ^ p[16]) >>> 0;
  left = (left ^ p[17]) >>> 0;
  state[0] = left;
  state[1] = right;
}

function blowfishDecryptBlock(
  p: Uint32Array,
  sboxes: Uint32Array[],
  state: [number, number],
): void {
  let left = state[0];
  let right = state[1];
  for (let round = 17; round >= 2; round -= 1) {
    left = (left ^ p[round]) >>> 0;
    right = (right ^ blowfishF(sboxes, left)) >>> 0;
    const temporary = left;
    left = right;
    right = temporary;
  }
  const temporary = left;
  left = right;
  right = temporary;
  right = (right ^ p[1]) >>> 0;
  left = (left ^ p[0]) >>> 0;
  state[0] = left;
  state[1] = right;
}

interface BlowfishSchedule {
  p: Uint32Array;
  sboxes: Uint32Array[];
}

function validateBlowfishInput(data: Uint8Array, key: Uint8Array): void {
  ensureBlowfishTables();
  if (!bfP0 || !bfS0) throw new Error("blowfish tables unavailable");
  if (data.length % 8 !== 0) throw new Error("bad BF block length");
  if (!key.length) throw new Error("empty BF key");
}

/** 独立副本：展开 P/S 表，调用方不得原地修改。 */
function expandBlowfishSchedule(key: Uint8Array): BlowfishSchedule {
  if (!bfP0 || !bfS0) throw new Error("blowfish tables unavailable");
  const p = new Uint32Array(bfP0);
  const sboxes = bfS0.map((table) => new Uint32Array(table));
  let keyIndex = 0;
  for (let index = 0; index < 18; index += 1) {
    let word = 0;
    for (let byte = 0; byte < 4; byte += 1) {
      word = ((word << 8) | key[keyIndex]) >>> 0;
      keyIndex = (keyIndex + 1) % key.length;
    }
    p[index] = (p[index] ^ word) >>> 0;
  }
  const state: [number, number] = [0, 0];
  for (let index = 0; index < 18; index += 2) {
    blowfishEncryptBlock(p, sboxes, state);
    p[index] = state[0];
    p[index + 1] = state[1];
  }
  for (let table = 0; table < 4; table += 1) {
    for (let index = 0; index < 256; index += 2) {
      blowfishEncryptBlock(p, sboxes, state);
      sboxes[table][index] = state[0];
      sboxes[table][index + 1] = state[1];
    }
  }
  return { p, sboxes };
}

function decryptBlowfishData(
  data: Uint8Array,
  schedule: BlowfishSchedule,
): Uint8Array {
  const { p, sboxes } = schedule;
  const out = new Uint8Array(data.length);
  const state: [number, number] = [0, 0];
  for (let offset = 0; offset < data.length; offset += 8) {
    state[0] = readU32BE(data, offset);
    state[1] = readU32BE(data, offset + 4);
    blowfishDecryptBlock(p, sboxes, state);
    writeU32BE(out, offset, state[0]);
    writeU32BE(out, offset + 4, state[1]);
  }
  const pad = out[out.length - 1];
  if (pad < 1 || pad > 8 || pad > out.length) {
    throw new Error("bad BF pad");
  }
  return out.subarray(0, out.length - pad);
}

export function magicBlowfishDecrypt(
  data: Uint8Array,
  key: Uint8Array,
): Uint8Array {
  validateBlowfishInput(data, key);
  return decryptBlowfishData(data, expandBlowfishSchedule(key));
}

/** v3Decrypt 内部按算法下标缓存：同一响应同一 Blowfish 阶段只展开一次。 */
function decryptBlowfishStage(
  data: Uint8Array,
  key: Uint8Array,
  schedules: Array<BlowfishSchedule | undefined>,
  index: number,
): Uint8Array {
  validateBlowfishInput(data, key);
  let schedule = schedules[index];
  if (!schedule) {
    schedule = expandBlowfishSchedule(key);
    schedules[index] = schedule;
  }
  return decryptBlowfishData(data, schedule);
}

/* ==================== MagicSDK V3 封包 / 解包 ==================== */

const WIRE_MASK_LABEL = utf8ToBytes("wire-code-mask");
const INTEGRITY_LABEL = utf8ToBytes("payload-integrity");

type Decryptor = (
  data: Uint8Array,
  key: Uint8Array,
) => Uint8Array | Promise<Uint8Array>;

const DECRYPTORS: Readonly<Record<number, Decryptor>> = {
  228: magicXorDecrypt,
  25: magicRc4,
  130: magicBase64Decode,
  154: magicTeaDecrypt,
  59: magicChaCha20,
  117: magicBlowfishDecrypt,
};

async function hmacSha256(
  key: Uint8Array,
  data: Uint8Array,
): Promise<Uint8Array> {
  return hostCrypto.hmac("SHA-256", key, data);
}

export interface V3EncryptOptions {
  /** 测试用固定时间（秒）；线上使用当前时间。 */
  nowSec?: number;
  /** 测试用固定 8 字节 MagicXOR key；线上由宿主随机生成。 */
  randomKey?: Uint8Array;
}

/** 请求侧 V3 封包：单算法 MagicXOR，带 HMAC-SHA256 完整性。 */
export async function v3Encrypt(
  secret: string,
  plainBytes: Uint8Array,
  options: V3EncryptOptions = {},
): Promise<Uint8Array> {
  const secretBytes = utf8ToBytes(secret);
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const slot = Math.floor(nowSec / 3600);
  const slotBe = writeU64BE(slot);
  const wireMask = await hmacSha256(
    secretBytes,
    concatBytes([slotBe, WIRE_MASK_LABEL]),
  );
  const obfuscated = new Uint8Array([1, 0xe4 ^ wireMask[0]]);
  const key = options.randomKey ?? (await hostCrypto.randomBytes(8));
  if (key.length !== 8) throw new Error("V3 MagicXOR key must be 8 bytes");
  const keySerialized = new Uint8Array(10);
  keySerialized[0] = 0;
  keySerialized[1] = 8;
  keySerialized.set(key, 2);
  const ciphertext = magicXorEncrypt(plainBytes, key);

  const header = new Uint8Array(13 + obfuscated.length + keySerialized.length);
  header[0] = 3;
  header[1] = 0;
  header.set(slotBe, 2);
  header[10] = obfuscated.length;
  header.set(obfuscated, 11);
  header[11 + obfuscated.length] = (keySerialized.length >>> 8) & 0xff;
  header[12 + obfuscated.length] = keySerialized.length & 0xff;
  header.set(keySerialized, 13 + obfuscated.length);

  const body = concatBytes([header, ciphertext]);
  const mac = await hmacSha256(
    secretBytes,
    concatBytes([INTEGRITY_LABEL, body]),
  );
  return concatBytes([body, mac]);
}

/**
 * 响应侧 V3 解包：验证 HMAC 后按 algos 的逆序依次解密；
 * 若 body[1] 的最低位为 chunked，则按 ECSM 头拆成多块，每块分别过同一算法链。
 */
export async function v3Decrypt(
  secret: string,
  payload: Uint8Array,
): Promise<Uint8Array> {
  if (!payload || payload.length < 48) throw new Error("short v3 payload");
  const secretBytes = utf8ToBytes(secret);
  const body = payload.subarray(0, payload.length - 32);
  const mac = payload.subarray(payload.length - 32);
  const calculated = await hmacSha256(
    secretBytes,
    concatBytes([INTEGRITY_LABEL, body]),
  );
  if (!bytesEqual(calculated, mac)) throw new Error("V3 HMAC mismatch");
  if (body[0] !== 3) throw new Error(`bad V3 ver ${body[0]}`);

  const chunked = (body[1] & 1) !== 0;
  const slotBe = body.subarray(2, 10);
  const obfuscatedLength = body[10];
  const obfuscated = body.subarray(11, 11 + obfuscatedLength);
  const wireMask = await hmacSha256(
    secretBytes,
    concatBytes([slotBe, WIRE_MASK_LABEL]),
  );

  const algorithmCount = obfuscated[0];
  const algorithms: number[] = [];
  for (
    let index = 1;
    index < obfuscatedLength && algorithms.length < algorithmCount;
    index += 1
  ) {
    algorithms.push(obfuscated[index] ^ wireMask[(index - 1) & 31]);
  }

  const keyLength = readU16BE(body, 11 + obfuscatedLength);
  const keyBytes = body.subarray(
    13 + obfuscatedLength,
    13 + obfuscatedLength + keyLength,
  );
  const keys: Uint8Array[] = [];
  let position = 0;
  while (position + 2 <= keyBytes.length && keys.length < algorithmCount) {
    const currentLength = readU16BE(keyBytes, position);
    position += 2;
    keys.push(keyBytes.subarray(position, position + currentLength));
    position += currentLength;
  }

  const ciphertext = body.subarray(13 + obfuscatedLength + keyLength);
  const blowfishSchedules: Array<BlowfishSchedule | undefined> = [];
  async function decryptBuffer(buffer: Uint8Array): Promise<Uint8Array> {
    let current = buffer;
    for (let index = algorithms.length - 1; index >= 0; index -= 1) {
      const decryptor = DECRYPTORS[algorithms[index]];
      if (!decryptor) {
        throw new Error(`unknown cipher 0x${algorithms[index].toString(16)}`);
      }
      const key = keys[index];
      if (!key) throw new Error("V3 key missing");
      if (algorithms[index] === 0x75) {
        current = decryptBlowfishStage(current, key, blowfishSchedules, index);
      } else {
        current = await decryptor(current, key);
      }
    }
    return current;
  }

  if (!chunked) return decryptBuffer(ciphertext);
  if (
    ciphertext.length < 12 ||
    ciphertext[0] !== 0x45 ||
    ciphertext[1] !== 0x43 ||
    ciphertext[2] !== 0x53 ||
    ciphertext[3] !== 0x4d
  ) {
    throw new Error("bad ECSM magic");
  }
  const chunkCount = readU32BE(ciphertext, 8);
  const parts: Uint8Array[] = [];
  let offset = 12;
  for (let chunk = 0; chunk < chunkCount; chunk += 1) {
    if (offset + 4 > ciphertext.length) throw new Error("truncated ECSM chunk");
    const length = readU32BE(ciphertext, offset);
    offset += 4;
    if (offset + length > ciphertext.length) {
      throw new Error("truncated ECSM chunk");
    }
    parts.push(
      await decryptBuffer(ciphertext.subarray(offset, offset + length)),
    );
    offset += length;
  }
  return concatBytes(parts);
}
