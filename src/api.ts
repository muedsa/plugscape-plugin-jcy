import { codec, crypto as hostCrypto, http, json } from "@plugscape/sdk";
import { getHosts, loadSecrets, refreshBootstrap } from "./bootstrap.ts";
import { bytesToHex, utf8ToBytes } from "./bytes.ts";
import { API_TIMEOUT_MS, APP_ID, UA_API } from "./consts.ts";
import { getDeviceId } from "./device.ts";
import { errorText, logWarn, safeUrl } from "./logger.ts";
import { v3Decrypt, v3Encrypt } from "./magic.ts";
import { runtime } from "./session.ts";
import type { ApiEnvelope } from "./types.ts";
import { isRecord } from "./util.ts";

async function md5Hex(value: string): Promise<string> {
  return bytesToHex(await hostCrypto.digest("MD5", utf8ToBytes(value)));
}

function hasEncryptedHeader(headers: Record<string, string>): boolean {
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === "x-encrypted" && value) return true;
  }
  return false;
}

/**
 * V3 业务 API 统一调用：POST 二进制封包到 /api/v1/app/client/*，
 * 全主机失败时刷新一次 bootstrap 密钥再重试，成功的主机索引供后续请求优先使用。
 * 业务 code 非成功时仍返回响应信封（供 exchange 等读取错误码），仅传输失败返回 null。
 */
export async function apiCallRaw(
  path: string,
  payload: Record<string, unknown>,
  _skipAuth = false,
): Promise<ApiEnvelope | null> {
  await loadSecrets();
  let hosts = await getHosts();
  const plainBytes = await codec.encodeText(
    JSON.stringify(payload ?? {}),
    "utf-8",
  );
  let refreshed = false;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    for (let offset = 0; offset < hosts.length; offset += 1) {
      const index = (runtime.hostIndex + offset) % hosts.length;
      const host = hosts[index];
      try {
        const encrypted = await v3Encrypt(runtime.deviceSecret, plainBytes);
        const timestamp = String(Date.now());
        const nonce = bytesToHex(await hostCrypto.randomBytes(16));
        const signature = await md5Hex(
          timestamp + nonce + APP_ID + runtime.signSecret,
        );
        const headers: Record<string, string> = {
          "User-Agent": UA_API,
          "Content-Type": "application/octet-stream",
          Accept: "application/json",
          "X-App-Id": APP_ID,
          "X-Platform": "android",
          "X-Device-Id": await getDeviceId(),
          "X-Timestamp": timestamp,
          "X-Nonce": nonce,
          "X-Signature": signature,
        };
        const response = await http.fetch(`${host}${path}`, {
          method: "POST",
          headers,
          body: encrypted,
          timeoutMs: API_TIMEOUT_MS,
          responseType: "bytes",
        });
        const raw = response.bytes ?? new Uint8Array(0);
        if (raw.length === 0) continue;

        let responseBytes: Uint8Array;
        if (hasEncryptedHeader(response.headers) || raw[0] === 0x03) {
          responseBytes = await v3Decrypt(runtime.deviceSecret, raw);
        } else {
          responseBytes = raw;
        }
        let parsedValue: unknown;
        try {
          parsedValue = await json.parse(responseBytes);
        } catch {
          continue;
        }
        if (!isRecord(parsedValue)) continue;
        const result = parsedValue as ApiEnvelope;

        // 403 且没有 data：密钥可能已轮换，跳出主循环触发 bootstrap 刷新。
        if (result.code === 403 && !result.data) break;
        if (result.code === 200 || result.success === true) {
          runtime.hostIndex = index;
        }
        return result;
      } catch (error) {
        logWarn("jcy 接口请求失败", {
          path,
          host: safeUrl(host),
          error: errorText(error),
        });
      }
    }

    if (refreshed) break;
    refreshed = true;
    await refreshBootstrap();
    hosts = await getHosts();
  }
  return null;
}

/** 按源码 apiCall 语义取出 data：成功但无 data 返回 {}，业务失败有 data 则返回该 data。 */
export async function apiCall<T = Record<string, unknown>>(
  path: string,
  payload: Record<string, unknown>,
): Promise<T | null> {
  const response = await apiCallRaw(path, payload);
  if (!response) return null;
  if (response.code === 200 || response.success === true) {
    return (response.data ?? {}) as T;
  }
  return (response.data ?? null) as T | null;
}
