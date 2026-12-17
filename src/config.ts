import { settings } from "@plugscape/sdk";
import { QUALITY_VALUES } from "./consts.ts";
import { errorText, logWarn } from "./logger.ts";

export interface PluginConfig {
  /** 留空时使用动态寻址/默认主机；填写完整 http(s) 基址时只使用该主机。 */
  apiBase: string;
  /** 希望置顶的画质关键字；空串表示按画质分数从高到低尝试。 */
  quality: string;
  /** 是否在卡片角标与详情状态中显示 Bangumi 评分。 */
  showBgmRating: boolean;
  /** 详情剧集的弹幕来源。默认使用弹弹play，保留源自带静态弹幕作为可选方案。 */
  danmakuSource: DanmakuSource;
}

export type DanmakuSource = "dandanplay" | "source";

export const config: PluginConfig = {
  apiBase: "",
  quality: "",
  showBgmRating: true,
  danmakuSource: "dandanplay",
};

export function normalizeApiBase(raw: string | null | undefined): string {
  const value = (raw ?? "").trim().replace(/\/+$/, "");
  if (!value) return "";
  if (!/^https?:\/\/[^\s/]+(?:\/[^\s]*)?$/i.test(value)) return "";
  return value;
}

export function normalizeQuality(raw: string | null | undefined): string {
  const value = (raw ?? "").trim().toLowerCase();
  return (QUALITY_VALUES as readonly string[]).includes(value) ? value : "";
}

/** 在 init 中读取宿主设置；每次调用先复位上一会话的值，读取失败则使用默认值。 */
export async function loadConfig(): Promise<void> {
  config.apiBase = "";
  config.quality = "";
  config.showBgmRating = true;
  config.danmakuSource = "dandanplay";
  try {
    const [rawBase, rawQuality, rawShowBgmRating, rawDanmakuSource] =
      await Promise.all([
        settings.get("apiBase"),
        settings.get("quality"),
        settings.get("showBgmRating"),
        settings.get("danmakuSource"),
      ]);
    config.apiBase = normalizeApiBase(rawBase);
    config.quality = normalizeQuality(rawQuality);
    config.showBgmRating = rawShowBgmRating !== "false";
    config.danmakuSource =
      rawDanmakuSource === "source" ? "source" : "dandanplay";
    if (rawBase?.trim() && !config.apiBase) {
      logWarn("自定义接口地址格式无效，改用动态寻址");
    }
  } catch (error) {
    logWarn("读取插件设置失败，使用默认值", { error: errorText(error) });
  }
}
