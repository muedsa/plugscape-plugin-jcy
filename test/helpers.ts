import { createCipheriv, createHmac, randomBytes } from "node:crypto";
import type { MockRequest, MockResponse } from "@plugscape/testing";
import { bytesToUtf8, utf8ToBytes } from "../src/bytes.ts";
import {
  APP_ID,
  BOOT_ROOT_KEY_HEX,
  BOOTSTRAP_SLOT_SECONDS,
  DEFAULT_MASTER_SECRET,
  KV_DID,
} from "../src/consts.ts";
import { v3Decrypt, v3Encrypt } from "../src/magic.ts";

export const TEST_DEVICE_ID = "android-0123456789abcdef";

/** 默认 masterSecret 与固定测试设备号派生出的 deviceSecret。 */
export function deviceSecretFor(
  deviceId: string = TEST_DEVICE_ID,
  masterSecret: string = DEFAULT_MASTER_SECRET,
): string {
  return createHmac("sha256", Buffer.from(masterSecret, "utf8"))
    .update(`device:${deviceId}`, "utf8")
    .digest("hex");
}

export const TEST_DEVICE_STORAGE = { [KV_DID]: TEST_DEVICE_ID };

export function jsonResponse(value: unknown, status = 200): MockResponse {
  return {
    status,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
  };
}

export function okData(
  data: unknown,
  extra: Record<string, unknown> = {},
): MockResponse {
  return jsonResponse({ code: 200, success: true, data, ...extra });
}

export function bytesResponse(
  bytes: Uint8Array,
  extraHeaders = {},
): MockResponse {
  return {
    status: 200,
    headers: { "content-type": "application/octet-stream", ...extraHeaders },
    body: bytes,
  };
}

export async function requestPayload(
  request: MockRequest,
  deviceId: string = TEST_DEVICE_ID,
): Promise<Record<string, unknown>> {
  let body: Uint8Array;
  if (typeof request.body === "string") {
    body = Uint8Array.from(Buffer.from(request.body, "base64"));
  } else {
    body = request.body ?? new Uint8Array(0);
  }
  const plain = await v3Decrypt(deviceSecretFor(deviceId), body);
  return JSON.parse(bytesToUtf8(plain)) as Record<string, unknown>;
}

export function makeRawVideo(
  index: number,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: `video-${index}`,
    title: `作品${index}`,
    videoName: `作品${index}`,
    subTitle: "",
    categoryId: "cat-1",
    categoryName: "日漫",
    types: "热血,奇幻",
    tags: "热血,奇幻",
    area: "日本",
    year: 2025,
    description: `作品${index}的简介`,
    coverUrl: `https://img.example.com/${index}.jpg`,
    posterUrl: "",
    currentEpisodes: 12,
    totalEpisodes: 12,
    isFinished: 0,
    updateSchedule: "12|周四10:00更",
    quality: "TV",
    coverBadge: "",
    score: 8.5,
    player: [{ playerCode: "mp4", playerName: "线路3" }],
    ...overrides,
  };
}

export function makeBootstrapJpeg(
  secrets: { masterSecret: string; signSecret: string },
  nowSec: number,
): Uint8Array {
  const slot = Math.floor(nowSec / BOOTSTRAP_SLOT_SECONDS);
  const derived = createHmac("sha512", Buffer.from(BOOT_ROOT_KEY_HEX, "hex"))
    .update(`bootstrap:${APP_ID}:${slot}`, "utf8")
    .digest();
  const encryptionKey = derived.subarray(0, 32);
  const macKey = derived.subarray(32, 64);
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", encryptionKey, iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(secrets), "utf8"),
    cipher.final(),
  ]);
  const ivCipher = Buffer.concat([iv, ciphertext]);
  const mac = createHmac("sha256", macKey).update(ivCipher).digest();
  const length = Buffer.alloc(4);
  length.writeUInt32BE(ciphertext.length, 0);
  return Uint8Array.from(
    Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
      Buffer.from([0x89, 0x50, 0x43, 0x47]),
      length,
      iv,
      ciphertext,
      mac,
      Buffer.from("jpeg-tail-after-bootstrap"),
    ]),
  );
}

export function makeEncryptedResponse(
  payload: unknown,
  deviceSecret: string,
): Promise<Uint8Array> {
  return v3Encrypt(deviceSecret, utf8ToBytes(JSON.stringify(payload)));
}
