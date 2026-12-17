import { crypto as hostCrypto, http, json } from "@plugscape/sdk";
import {
  bytesEqual,
  bytesToHex,
  hexToBytes,
  readU32BE,
  utf8ToBytes,
} from "./bytes.ts";
import { readCache, writeCache } from "./cache.ts";
import { config } from "./config.ts";
import {
  ADDR_APP_ID,
  ADDR_NODES,
  APP_ID,
  BOOT_ROOT_KEY_HEX,
  BOOT_SV,
  BOOTSTRAP_CACHE_TTL_SECONDS,
  BOOTSTRAP_SLOT_SECONDS,
  BOOTSTRAP_TIMEOUT_MS,
  DEFAULT_HOSTS,
  DEFAULT_MASTER_SECRET,
  DEFAULT_SIGN_SECRET,
  HOSTS_CACHE_TTL_SECONDS,
  KV_BOOT,
  KV_HOSTS,
  RESOLVE_TIMEOUT_MS,
  UA_API,
} from "./consts.ts";
import { getDeviceId } from "./device.ts";
import { errorText, logInfo, logWarn } from "./logger.ts";
import { runtime } from "./session.ts";
import { asRecord, isRecord, text, trim } from "./util.ts";

export interface BootSecrets {
  masterSecret: string;
  signSecret: string;
}

async function deriveDeviceSecret(masterSecret: string): Promise<string> {
  const deviceId = await getDeviceId();
  return bytesToHex(
    await hostCrypto.hmac(
      "SHA-256",
      utf8ToBytes(masterSecret),
      utf8ToBytes(`device:${deviceId}`),
    ),
  );
}

/**
 * 解析 bootstrap.jpg 隐写载荷（JPEG 中倒序寻找 89 50 43 47）：
 * 用 30 天 slot 派生的 HMAC-SHA512 前 32B 解 AES-256-CBC，后 32B 校验
 * HMAC-SHA256(iv||ct)；依次尝试当前、上一、下一 slot。
 */
export async function decryptBootstrapJpeg(
  jpegBytes: Uint8Array,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<BootSecrets | null> {
  let start = -1;
  for (let index = jpegBytes.length - 40; index >= 0; index -= 1) {
    if (
      jpegBytes[index] === 0x89 &&
      jpegBytes[index + 1] === 0x50 &&
      jpegBytes[index + 2] === 0x43 &&
      jpegBytes[index + 3] === 0x47
    ) {
      start = index;
      break;
    }
  }
  if (start < 0) return null;

  const payloadLength = readU32BE(jpegBytes, start + 4);
  const ivOffset = start + 8;
  const cipherOffset = ivOffset + 16;
  const macOffset = cipherOffset + payloadLength;
  if (macOffset + 32 > jpegBytes.length) return null;

  const iv = jpegBytes.subarray(ivOffset, cipherOffset);
  const ciphertext = jpegBytes.subarray(cipherOffset, macOffset);
  const mac = jpegBytes.subarray(macOffset, macOffset + 32);
  const ivCipher = jpegBytes.subarray(ivOffset, macOffset);
  const rootKey = hexToBytes(BOOT_ROOT_KEY_HEX);
  const currentSlot = Math.floor(nowSec / BOOTSTRAP_SLOT_SECONDS);
  const slots = [currentSlot, currentSlot - 1, currentSlot + 1];

  for (const slot of slots) {
    try {
      const derived = await hostCrypto.hmac(
        "SHA-512",
        rootKey,
        utf8ToBytes(`bootstrap:${APP_ID}:${slot}`),
      );
      if (derived.length < 64) continue;
      const encryptionKey = derived.subarray(0, 32);
      const macKey = derived.subarray(32, 64);
      const calculatedMac = await hostCrypto.hmac("SHA-256", macKey, ivCipher);
      if (!bytesEqual(calculatedMac, mac)) continue;
      const plain = await hostCrypto.decrypt(
        { name: "AES-CBC", iv },
        encryptionKey,
        ciphertext,
      );
      const parsed = await json.parse(plain);
      if (!isRecord(parsed)) continue;
      const masterSecret = text(parsed.masterSecret);
      const signSecret = text(parsed.signSecret);
      if (masterSecret && signSecret) {
        return { masterSecret, signSecret };
      }
    } catch {
      // 该 slot 不匹配时尝试下一个时间窗口。
    }
  }
  return null;
}

/** 把动态寻址返回的端点对象（protocol/host/port）或字符串统一成 http(s) 基址。 */
export function endpointToBase(raw: unknown): string {
  if (typeof raw === "string") {
    const clean = trim(raw).replace(/\/+$/, "");
    return /^https?:\/\//i.test(clean) ? clean : "";
  }
  if (!isRecord(raw)) return "";
  if (typeof raw.url === "string") return endpointToBase(raw.url);
  const protocol = text(raw.protocol).trim().toLowerCase();
  if (protocol !== "http" && protocol !== "https") return "";
  const hostValue = trim(raw.host ?? raw.ip ?? raw.address);
  if (!hostValue) return "";
  const host = hostValue.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  const port = Number(raw.port);
  const includePort =
    Number.isFinite(port) &&
    port > 0 &&
    !(protocol === "http" && port === 80) &&
    !(protocol === "https" && port === 443);
  return `${protocol}://${host}${includePort ? `:${port}` : ""}`;
}

async function extractPolyvisionHosts(responseText: string): Promise<string[]> {
  let parsed: unknown;
  try {
    parsed = await json.parse(responseText);
  } catch {
    return [];
  }
  if (!isRecord(parsed)) return [];
  const data = asRecord(parsed.data);
  const endpoints = asRecord(data.endpoints);
  const list = endpoints.polyvision;
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const raw of list) {
    const base = endpointToBase(raw);
    if (base && !out.includes(base)) out.push(base);
  }
  return out;
}

/** 通过三个固定寻址节点解析 polyvision 主机；失败时回退已缓存/默认主机。 */
export async function resolveHosts(): Promise<string[]> {
  if (config.apiBase) {
    runtime.hosts = [config.apiBase];
    runtime.hostIndex = 0;
    return runtime.hosts;
  }
  for (const node of ADDR_NODES) {
    try {
      const url = `${node}/api/v1/resolve?app_id=${encodeURIComponent(ADDR_APP_ID)}`;
      const response = await http.fetch(url, {
        headers: { "User-Agent": UA_API, Accept: "application/json" },
        timeoutMs: RESOLVE_TIMEOUT_MS,
        responseType: "text",
      });
      if (response.status >= 400) continue;
      const hosts = await extractPolyvisionHosts(response.text ?? "");
      if (hosts.length > 0) {
        runtime.hosts = hosts;
        runtime.hostIndex = 0;
        await writeCache(KV_HOSTS, hosts, HOSTS_CACHE_TTL_SECONDS);
        return hosts;
      }
    } catch {
      // 尝试下一个寻址节点。
    }
  }
  return getHosts();
}

/** 读取当前要使用的主机列表：设置覆盖 > 缓存的动态主机 > 源码内置默认主机。 */
export async function getHosts(): Promise<string[]> {
  if (runtime.hosts && runtime.hosts.length > 0) return runtime.hosts;
  if (config.apiBase) {
    runtime.hosts = [config.apiBase];
    return runtime.hosts;
  }
  const cached = await readCache<unknown>(KV_HOSTS);
  if (Array.isArray(cached)) {
    const hosts = cached.filter(
      (item): item is string =>
        typeof item === "string" && /^https?:\/\//i.test(item),
    );
    if (hosts.length > 0) {
      runtime.hosts = hosts;
      return runtime.hosts;
    }
  }
  runtime.hosts = [...DEFAULT_HOSTS];
  return runtime.hosts;
}

/** 加载 master/sign/device 三个密钥；boot cache 未过期时用刷新后的密钥，否则用默认值。 */
export async function loadSecrets(): Promise<void> {
  if (
    runtime.secretsLoaded &&
    runtime.masterSecret &&
    runtime.signSecret &&
    runtime.deviceSecret
  ) {
    return;
  }
  const cached = await readCache<BootSecrets>(KV_BOOT);
  if (
    cached &&
    typeof cached.masterSecret === "string" &&
    typeof cached.signSecret === "string" &&
    cached.masterSecret &&
    cached.signSecret
  ) {
    runtime.masterSecret = cached.masterSecret;
    runtime.signSecret = cached.signSecret;
  } else {
    runtime.masterSecret = DEFAULT_MASTER_SECRET;
    runtime.signSecret = DEFAULT_SIGN_SECRET;
  }
  runtime.deviceSecret = await deriveDeviceSecret(runtime.masterSecret);
  runtime.secretsLoaded = true;
}

/** 重新寻址并下载/解密 bootstrap.jpg；成功则替换密钥、保存 12 小时并切换主机索引。 */
export async function refreshBootstrap(): Promise<boolean> {
  const hosts = await resolveHosts();
  for (let index = 0; index < hosts.length; index += 1) {
    const host = hosts[index];
    try {
      const url = `${host}/api/v1/app/client/auth/bootstrap.jpg?appId=${encodeURIComponent(APP_ID)}&sv=${BOOT_SV}&_t=${Math.floor(Date.now() / 1000)}`;
      const response = await http.fetch(url, {
        headers: {
          "User-Agent": UA_API,
          "X-App-Id": APP_ID,
          "X-Platform": "android",
        },
        timeoutMs: BOOTSTRAP_TIMEOUT_MS,
        responseType: "bytes",
      });
      if (response.status >= 400 || !response.bytes?.length) continue;
      const secrets = await decryptBootstrapJpeg(response.bytes);
      if (!secrets) continue;
      runtime.masterSecret = secrets.masterSecret;
      runtime.signSecret = secrets.signSecret;
      runtime.deviceSecret = await deriveDeviceSecret(secrets.masterSecret);
      runtime.secretsLoaded = true;
      runtime.hostIndex = index;
      await writeCache(KV_BOOT, secrets, BOOTSTRAP_CACHE_TTL_SECONDS);
      logInfo("jcy 引导密钥已更新");
      return true;
    } catch (error) {
      logWarn("jcy 引导密钥刷新尝试失败", { error: errorText(error) });
    }
  }
  logWarn("jcy 引导密钥刷新失败");
  return false;
}
