import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { createMockHost, type MockHost } from "@plugscape/testing";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  bytesToBase64,
  bytesToUtf8,
  hexToBytes,
  utf8ToBytes,
  writeU32BE,
  writeU64BE,
} from "../src/bytes.ts";
import {
  magicBase64Decode,
  magicBlowfishDecrypt,
  magicRc4,
  magicXorDecrypt,
  magicXorEncrypt,
  v3Decrypt,
  v3Encrypt,
} from "../src/magic.ts";

let host: MockHost;

beforeAll(() => {
  host = createMockHost();
});

afterAll(() => {
  host.restore();
});

/** 由 2026-12-16 线上脚本 v3Encrypt(secret, plain) 生成的确定性对拍向量。 */
const V3_ENCRYPT_VECTOR = {
  secret: "unit-test-secret",
  nowSec: 1797413700,
  key: "0001020304050607",
  plain: '{"hello":"世界","n":123}',
  expected:
    "AwAAAAAAAAeeUQIBCAAKAAgAAQIDBAUGBwlJCVP5vF0KQUudmLHiGw35OVsYUNL+AVGwtUY2hInyzg6Q1MnQJ4n7KDj5TnIgHdlzdQsHkhHUA2M=",
};

/** 线上 2026-12-16 一条真实 V3 响应的密文与对应明文（测试专用设备密钥）。 */
const LIVE_CHAIN_VECTOR = {
  secret: "bd6a3485007f1e0b9f65f8e8e5def1510ca3b7254f684cbf8ee5afb7cbf26df3",
  payload:
    "AwAAAAAAAAeeUQUEhDcMxABUACyT9MSV+ozOERV9wNq0uzm5sD1M8U1R4j9WaC7nw//X2bmTDCtroshPdLZrvwAQRTxaQ9Z3G8uGXBPImz8dKQAQ8RGFBXM4C7b5f/wCXahJEwAAVDZpNmpoOTdjY2VMbkkxODcydGh6QjRFY2NUWHF4dFdCcVlEdldMckpCd3I5Y0VQVE43QUZ2d05LaEFaUUNIZzQ4VjdwejIzemdiUWRVTloyYzJleXJ4U0tSYXU4dWQwNUJGYkExZ2xXTU9CRW9PbkFXUzFIVXFPaWQ0a1p5L1NDdkRUZko5cUUvVFhvNFBFdjg5anJTZmVacWw0Zi9rdEJSRjRaa2tvZnU4Z21BUjlYQlpxbURGaE5yeHo4d0U2Z1ZWWTRORWFDTDBwZGdJM0l6M2NNd2oxcTY3VmVOOVlxU2xHUlU4ZTFaY3ZWdkFTOFNEQUNpaGNsZWNjeHZETWFncXZWT3VaTHdmaVFDL0l5d2JGdlRvREJDTjFOMTlaVTRidCsrN1N3MkJqeHB5YndnVXhmcTM1dlBFSVg1bDhrUDI5d05odVBtMVBOK3hzU3BZYThYVjdjM2V5aEVmWHtKJBKYgJMqN1ATek+Zxsz4zsa86LtXNhYIQw6TUlgS",
  plain:
    '{"timestamp":1797413700223,"code":200,"success":true,"msg":"操作成功","requestId":"05f4823014531ee32991d35fb1de2e86","data":{"success":true,"message":"暂无搜索结果","videos":[],"pageinfo":{"total":0,"pages":0,"pageSize":20,"pageIndex":2}}}',
};

/**
 * 由改动前独立实现的 Blowfish 加密器生成的有效向量：
 * 每个分块单独按 PKCS#7 填充，多 BF 阶段按「加密下标 0→N」逐层填充加密。
 */
const BF_VECTORS = {
  keyA: "00112233445566778899aabbccddeeff",
  keyB: "ffeeddccbbaa99887766554433221100",
  singleCipher:
    "54a8c60045ad1ccbe75aeee3b3ca7cee1c591449415481d18d42ff39a97eeeca",
  singlePlain: "single BF chunk: 中文内容",
  multiCiphers: [
    "8a4aa895e6fa336db5d12739755abfbb",
    "54491e6581696dfc5a2d6b0ec6cd0d99b07f6fd16b2882eee87e99dc8db51e95f2c612a547f767a4e5573c3b4b7c15b7",
    "97f21865ddaa761c7722dc437e482cc5afaf9dbd141e083d",
    "6f4c2f9aa72b174efe11dfe4e5c2dd53",
  ],
  multiPlains: [
    "first BF chunk",
    "second BF chunk with more bytes 0123456789",
    "third BF chunk: 数据",
    "fourth BF chunk",
  ],
  chainCiphers: [
    "884d10118344e298bd6d3e2e3bbfda87052c285bc230c12d803e2364fb219be362b1563fe032ac13",
    "884d10118344e298bd6d3e2e3bbfda874b1b3ea7a991d276803e2364fb219be362b1563fe032ac13",
  ],
  chainPlains: ["two BF stages, chunk one", "two BF stages, chunk two"],
  responseOneCipher: "fd77f63f821085abb46ca5d9bcc26f501a60abd2532875a5",
  responseTwoCipher: "f28215e453baced89a73d78b27356bcb86014e91c911237d",
  invalidPadCipher: "8b1662c26e422421",
};

const BF_SECRET = "bf-vector-secret";
const BF_NOW_SEC = 1797413700;

function buildChunkedV3Payload(
  secret: string,
  chunks: readonly Uint8Array[],
  nowSec: number,
  key: Uint8Array,
): Uint8Array {
  const secretBytes = Buffer.from(secret, "utf8");
  const slotBe = Buffer.from(writeU64BE(Math.floor(nowSec / 3600)));
  const mask = createHmac("sha256", secretBytes)
    .update(Buffer.concat([slotBe, Buffer.from("wire-code-mask")]))
    .digest();
  const obf = Buffer.from([1, 0xe4 ^ mask[0]]);
  const kser = Buffer.from([0, 8, ...key]);
  const header = Buffer.alloc(13 + obf.length + kser.length);
  header[0] = 3;
  header[1] = 1;
  slotBe.copy(header, 2);
  header[10] = obf.length;
  obf.copy(header, 11);
  header.writeUInt16BE(kser.length, 11 + obf.length);
  kser.copy(header, 13 + obf.length);

  const chunkBuffers = chunks.map((chunk) =>
    Buffer.from(magicXorEncrypt(chunk, key)),
  );
  const ecsm = Buffer.alloc(
    12 + chunkBuffers.reduce((total, chunk) => total + 4 + chunk.length, 0),
  );
  ecsm.write("ECSM", 0, "latin1");
  writeU32BE(ecsm, 8, chunkBuffers.length);
  let offset = 12;
  for (const chunk of chunkBuffers) {
    writeU32BE(ecsm, offset, chunk.length);
    offset += 4;
    chunk.copy(ecsm, offset);
    offset += chunk.length;
  }
  const body = Buffer.concat([header, ecsm]);
  const mac = createHmac("sha256", secretBytes)
    .update(Buffer.concat([Buffer.from("payload-integrity"), body]))
    .digest();
  return Uint8Array.from(Buffer.concat([body, mac]));
}

function wrapEcsmChunks(chunks: readonly Uint8Array[]): Uint8Array {
  const ecsm = Buffer.alloc(
    12 + chunks.reduce((total, chunk) => total + 4 + chunk.length, 0),
  );
  ecsm.write("ECSM", 0, "latin1");
  writeU32BE(ecsm, 8, chunks.length);
  let offset = 12;
  for (const chunk of chunks) {
    writeU32BE(ecsm, offset, chunk.length);
    offset += 4;
    Buffer.from(chunk).copy(ecsm, offset);
    offset += chunk.length;
  }
  return Uint8Array.from(ecsm);
}

function buildV3Payload(
  secret: string,
  nowSec: number,
  algorithms: readonly number[],
  keys: readonly Uint8Array[],
  body: Uint8Array,
  chunked: boolean,
): Uint8Array {
  const secretBytes = Buffer.from(secret, "utf8");
  const slotBe = Buffer.from(writeU64BE(Math.floor(nowSec / 3600)));
  const mask = createHmac("sha256", secretBytes)
    .update(Buffer.concat([slotBe, Buffer.from("wire-code-mask")]))
    .digest();

  const obfuscated = Buffer.alloc(1 + algorithms.length);
  obfuscated[0] = algorithms.length;
  algorithms.forEach((algorithm, index) => {
    obfuscated[index + 1] = algorithm ^ mask[index & 31];
  });

  const keyList = Buffer.alloc(
    keys.reduce((total, key) => total + 2 + key.length, 0),
  );
  let keyOffset = 0;
  for (const key of keys) {
    keyList.writeUInt16BE(key.length, keyOffset);
    keyOffset += 2;
    keyList.set(key, keyOffset);
    keyOffset += key.length;
  }

  const header = Buffer.alloc(13 + obfuscated.length + keyList.length);
  header[0] = 3;
  header[1] = chunked ? 1 : 0;
  slotBe.copy(header, 2);
  header[10] = obfuscated.length;
  obfuscated.copy(header, 11);
  header.writeUInt16BE(keyList.length, 11 + obfuscated.length);
  keyList.copy(header, 13 + obfuscated.length);

  const fullBody = Buffer.concat([header, Buffer.from(body)]);
  const mac = createHmac("sha256", secretBytes)
    .update(Buffer.concat([Buffer.from("payload-integrity"), fullBody]))
    .digest();
  return Uint8Array.from(Buffer.concat([fullBody, mac]));
}

describe("MagicSDK V3 算法", () => {
  test("MagicXOR 加密与参考脚本向量一致，解密可还原", () => {
    const data = utf8ToBytes("The quick brown fox jumps over the lazy dog");
    const key = hexToBytes("0011223344556677");
    const expected =
      "704028c1876523f19465792e88bd1ed32c1ab3ae67e29f8db6f7e2c50620c30f3a79cc85643522f0e393c7";
    assert.equal(
      Buffer.from(magicXorEncrypt(data, key)).toString("hex"),
      expected,
    );
    assert.equal(
      bytesToUtf8(magicXorDecrypt(magicXorEncrypt(data, key), key)),
      bytesToUtf8(data),
    );
  });

  test("MagicRC4 与参考脚本向量一致且自反", () => {
    const data = utf8ToBytes("The quick brown fox jumps over the lazy dog");
    const key = hexToBytes("00112233445566778899aabbccddeeff");
    const expected =
      "bc585b6bc885c1bf2a29076f7e63b66a393131929fb523b41b1c5bc442bc050f0e58785aed78f1867300f4";
    assert.equal(Buffer.from(magicRc4(data, key)).toString("hex"), expected);
    assert.deepEqual(
      Array.from(magicRc4(magicRc4(data, key), key)),
      Array.from(data),
    );
  });

  test("MagicBase64 自定义字母表解码走宿主原生实现", async () => {
    assert.equal(
      Buffer.from(
        await magicBase64Decode(
          utf8ToBytes("K4pUFC3YH4oaoTJ1IS3QoO2OHOoaszo5Lw=="),
        ),
      ).toString("utf8"),
      '{"hello":"world","n":123}',
    );
  });
});

describe("MagicSDK V3 封包", () => {
  test("请求侧 v3Encrypt 与参考脚本确定性向量逐字节一致", async () => {
    const vector = V3_ENCRYPT_VECTOR;
    const encrypted = await v3Encrypt(
      vector.secret,
      utf8ToBytes(vector.plain),
      {
        nowSec: vector.nowSec,
        randomKey: hexToBytes(vector.key),
      },
    );
    expect(bytesToBase64(encrypted)).toBe(vector.expected);
    const decrypted = await v3Decrypt(vector.secret, encrypted);
    expect(bytesToUtf8(decrypted)).toBe(vector.plain);
  });

  test("真实服务端响应链（ChaCha20→TEA→Blowfish→Base64）解密成功", async () => {
    const vector = LIVE_CHAIN_VECTOR;
    const decrypted = await v3Decrypt(
      vector.secret,
      Uint8Array.from(Buffer.from(vector.payload, "base64")),
    );
    expect(bytesToUtf8(decrypted)).toBe(vector.plain);
  });

  test("HMAC 篡改被拒绝", async () => {
    const vector = V3_ENCRYPT_VECTOR;
    const encrypted = await v3Encrypt(
      vector.secret,
      utf8ToBytes(vector.plain),
      {
        nowSec: vector.nowSec,
        randomKey: hexToBytes(vector.key),
      },
    );
    const tampered = encrypted.slice();
    tampered[20] ^= 1;
    await expect(v3Decrypt(vector.secret, tampered)).rejects.toThrow(
      "V3 HMAC mismatch",
    );
  });

  test("ECSM 分块数据逐块解密后按顺序拼接", async () => {
    const secret = "chunk-test-secret";
    const key = new Uint8Array(randomBytes(8));
    const chunks = [
      utf8ToBytes("first-chunk-"),
      utf8ToBytes("前端 😀 second-chunk-"),
      utf8ToBytes("last"),
    ];
    const payload = buildChunkedV3Payload(secret, chunks, 1797413700, key);
    const decrypted = await v3Decrypt(secret, payload);
    expect(bytesToUtf8(decrypted)).toBe(
      "first-chunk-前端 😀 second-chunk-last",
    );
  });
});

describe("MagicSDK V3 Blowfish 分块复用", () => {
  test("非分块、单块 ECSM 与公开的独立 Blowfish 入口共用同一有效向量", async () => {
    const key = hexToBytes(BF_VECTORS.keyA);
    const cipher = hexToBytes(BF_VECTORS.singleCipher);
    expect(bytesToUtf8(magicBlowfishDecrypt(cipher, key))).toBe(
      BF_VECTORS.singlePlain,
    );

    const nonChunked = buildV3Payload(
      BF_SECRET,
      BF_NOW_SEC,
      [0x75],
      [key],
      cipher,
      false,
    );
    expect(bytesToUtf8(await v3Decrypt(BF_SECRET, nonChunked))).toBe(
      BF_VECTORS.singlePlain,
    );

    const chunked = buildV3Payload(
      BF_SECRET,
      BF_NOW_SEC,
      [0x75],
      [key],
      wrapEcsmChunks([cipher]),
      true,
    );
    expect(bytesToUtf8(await v3Decrypt(BF_SECRET, chunked))).toBe(
      BF_VECTORS.singlePlain,
    );
  });

  test("四块不同内容在同一个 Blowfish 阶段逐字节一致", async () => {
    const key = hexToBytes(BF_VECTORS.keyA);
    const payload = buildV3Payload(
      BF_SECRET,
      BF_NOW_SEC,
      [0x75],
      [key],
      wrapEcsmChunks(BF_VECTORS.multiCiphers.map((value) => hexToBytes(value))),
      true,
    );
    const decrypted = await v3Decrypt(BF_SECRET, payload);
    expect(
      Buffer.from(decrypted).equals(
        Buffer.from(BF_VECTORS.multiPlains.join("")),
      ),
    ).toBe(true);
  });

  test("同一算法阶段重复且密钥不同，输出正确", async () => {
    const payload = buildV3Payload(
      BF_SECRET,
      BF_NOW_SEC,
      [0x75, 0x75],
      [hexToBytes(BF_VECTORS.keyA), hexToBytes(BF_VECTORS.keyB)],
      wrapEcsmChunks(BF_VECTORS.chainCiphers.map((value) => hexToBytes(value))),
      true,
    );
    expect(bytesToUtf8(await v3Decrypt(BF_SECRET, payload))).toBe(
      BF_VECTORS.chainPlains.join(""),
    );
  });

  test("连续及并发响应更换密钥不会复用上一次请求的展开表", async () => {
    const first = buildV3Payload(
      BF_SECRET,
      BF_NOW_SEC,
      [0x75],
      [hexToBytes(BF_VECTORS.keyA)],
      wrapEcsmChunks([hexToBytes(BF_VECTORS.responseOneCipher)]),
      true,
    );
    const second = buildV3Payload(
      BF_SECRET,
      BF_NOW_SEC,
      [0x75],
      [hexToBytes(BF_VECTORS.keyB)],
      wrapEcsmChunks([hexToBytes(BF_VECTORS.responseTwoCipher)]),
      true,
    );
    expect(bytesToUtf8(await v3Decrypt(BF_SECRET, first))).toBe(
      "response-one with keyA",
    );
    expect(bytesToUtf8(await v3Decrypt(BF_SECRET, second))).toBe(
      "response-two with keyB",
    );
    const [parallelFirst, parallelSecond] = await Promise.all([
      v3Decrypt(BF_SECRET, first),
      v3Decrypt(BF_SECRET, second),
    ]);
    expect(bytesToUtf8(parallelFirst)).toBe("response-one with keyA");
    expect(bytesToUtf8(parallelSecond)).toBe("response-two with keyB");
  });

  test("后续块非法长度与非法填充都报错，且外层 HMAC 有效", async () => {
    const key = hexToBytes(BF_VECTORS.keyA);
    const valid = hexToBytes(BF_VECTORS.singleCipher);
    const badLength = buildV3Payload(
      BF_SECRET,
      BF_NOW_SEC,
      [0x75],
      [key],
      wrapEcsmChunks([valid, new Uint8Array(7)]),
      true,
    );
    await expect(v3Decrypt(BF_SECRET, badLength)).rejects.toThrow(
      "bad BF block length",
    );
    const badPadding = buildV3Payload(
      BF_SECRET,
      BF_NOW_SEC,
      [0x75],
      [key],
      wrapEcsmChunks([valid, hexToBytes(BF_VECTORS.invalidPadCipher)]),
      true,
    );
    await expect(v3Decrypt(BF_SECRET, badPadding)).rejects.toThrow(
      "bad BF pad",
    );
  });

  test("截断 ECSM 块、未知算法、缺失密钥和 HMAC 篡改分别报对应错误", async () => {
    const key = hexToBytes(BF_VECTORS.keyA);
    const valid = hexToBytes(BF_VECTORS.singleCipher);
    const truncatedEcsm = Buffer.from(wrapEcsmChunks([valid]));
    writeU32BE(truncatedEcsm, 8, 2);
    const truncated = buildV3Payload(
      BF_SECRET,
      BF_NOW_SEC,
      [0x75],
      [key],
      Uint8Array.from(
        Buffer.concat([truncatedEcsm, Buffer.from([0, 0, 0, 8])]),
      ),
      true,
    );
    await expect(v3Decrypt(BF_SECRET, truncated)).rejects.toThrow(
      "truncated ECSM chunk",
    );

    const unknown = buildV3Payload(
      BF_SECRET,
      BF_NOW_SEC,
      [0xfe],
      [],
      new Uint8Array(8),
      false,
    );
    await expect(v3Decrypt(BF_SECRET, unknown)).rejects.toThrow(
      "unknown cipher 0xfe",
    );

    const missingKey = buildV3Payload(
      BF_SECRET,
      BF_NOW_SEC,
      [0x75],
      [],
      new Uint8Array(8),
      false,
    );
    await expect(v3Decrypt(BF_SECRET, missingKey)).rejects.toThrow(
      "V3 key missing",
    );

    const validOneChunk = buildV3Payload(
      BF_SECRET,
      BF_NOW_SEC,
      [0x75],
      [key],
      wrapEcsmChunks([valid]),
      true,
    );
    const tampered = validOneChunk.slice();
    tampered[20] ^= 1;
    await expect(v3Decrypt(BF_SECRET, tampered)).rejects.toThrow(
      "V3 HMAC mismatch",
    );
  });

  test("零块不提前展开密钥；独立入口保持长度先于空密钥的校验顺序", async () => {
    const zeroChunks = buildV3Payload(
      BF_SECRET,
      BF_NOW_SEC,
      [0x75],
      [new Uint8Array(0)],
      wrapEcsmChunks([]),
      true,
    );
    const decrypted = await v3Decrypt(BF_SECRET, zeroChunks);
    expect(decrypted.length).toBe(0);

    expect(() =>
      magicBlowfishDecrypt(new Uint8Array(7), new Uint8Array(0)),
    ).toThrow("bad BF block length");
    expect(() =>
      magicBlowfishDecrypt(new Uint8Array(8), new Uint8Array(0)),
    ).toThrow("empty BF key");
  });
});
