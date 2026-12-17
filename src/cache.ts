import { storage } from "@plugscape/sdk";
import { errorText, logWarn } from "./logger.ts";
import { isRecord } from "./util.ts";

interface CacheEnvelope<T> {
  value: T;
  expiresAt: number;
}

/** 宿主 storage 不支持 TTL，这里用统一的 `{value, expiresAt}` 包装实现过期。 */
export async function readCache<T>(key: string): Promise<T | null> {
  try {
    const raw = await storage.get<unknown>(key);
    if (
      isRecord(raw) &&
      typeof raw.expiresAt === "number" &&
      raw.expiresAt > Date.now() &&
      "value" in raw
    ) {
      return raw.value as T;
    }
  } catch (error) {
    logWarn("读取缓存失败", { key, error: errorText(error) });
  }
  return null;
}

export async function writeCache<T>(
  key: string,
  value: T,
  ttlSeconds: number,
): Promise<void> {
  const envelope: CacheEnvelope<T> = {
    value,
    expiresAt: Date.now() + ttlSeconds * 1000,
  };
  try {
    await storage.set(key, envelope);
  } catch (error) {
    logWarn("写入缓存失败", { key, error: errorText(error) });
  }
}
