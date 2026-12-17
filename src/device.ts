import { crypto as hostCrypto, storage } from "@plugscape/sdk";
import { bytesToHex } from "./bytes.ts";
import { KV_DID } from "./consts.ts";
import { errorText, logWarn } from "./logger.ts";

let activeDeviceId = "";

/** 测试用：清空进程内缓存，让下一次调用重新读取宿主 storage。 */
export function resetDeviceIdentityCache(): void {
  activeDeviceId = "";
}

export function deviceIdValid(value: string): boolean {
  return /^android-[0-9a-f]{16}$/.test(value);
}

/**
 * 每安装独立生成 `android-<16位hex>` 设备号并持久化到宿主 storage。
 * 设备号参与 deviceSecret 派生，不能使用旧版 32 位 hex 设备号。
 */
export async function getDeviceId(): Promise<string> {
  if (activeDeviceId) return activeDeviceId;

  let stored = "";
  try {
    const raw = await storage.get<string>(KV_DID);
    stored = typeof raw === "string" ? raw.trim() : "";
  } catch (error) {
    logWarn("读取设备标识失败，将重新生成", { error: errorText(error) });
  }
  if (deviceIdValid(stored)) {
    activeDeviceId = stored;
    return activeDeviceId;
  }

  activeDeviceId = `android-${bytesToHex(await hostCrypto.randomBytes(8))}`;
  try {
    await storage.set(KV_DID, activeDeviceId);
  } catch (error) {
    logWarn("保存设备标识失败，本次会话仍可继续使用", {
      error: errorText(error),
    });
  }
  return activeDeviceId;
}
