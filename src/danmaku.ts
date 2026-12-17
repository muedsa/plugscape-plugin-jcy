import type { DanmakuComment, Episode } from "@plugscape/sdk";
import { apiCall } from "./api.ts";
import { asArray, asRecord, text, trim } from "./util.ts";

export function parseHexColor(value: unknown): number {
  const raw = trim(value).replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(raw)) return Number.parseInt(raw, 16);
  if (/^\d+$/.test(raw)) return Number(raw);
  return 0xffffff;
}

function modeFromType(value: unknown): DanmakuComment["mode"] {
  if (value === 1 || value === 5) return "top";
  if (value === 2 || value === 4) return "bottom";
  return "scroll";
}

/**
 * 新版源自带弹幕：/comment/danmaku 的 time 已是毫秒，
 * 这里直接映射为 Plugscape 的 timeMs，不经过源脚本里的秒数换算。
 */
export async function getDanmaku(episode: Episode): Promise<DanmakuComment[]> {
  try {
    const raw = episode.extras?.flag;
    if (!raw) return [];
    const parts = String(raw).split("|");
    if (parts.length < 3) return [];
    const videoId = trim(parts[0]);
    const playerCode = trim(parts[1]);
    const episodeNum = Number(parts[2]) || 1;
    if (!videoId) return [];

    const data = await apiCall<{ list?: unknown }>(
      "/api/v1/app/client/comment/danmaku",
      { videoId, playerCode, episodeNum },
    );
    if (!data) return [];
    const out: DanmakuComment[] = [];
    for (const rawItem of asArray(data.list)) {
      const item = asRecord(rawItem);
      const content = trim(item.text);
      if (!content) continue;
      const timeMs = Number(item.time);
      if (!Number.isFinite(timeMs) || timeMs < 0) continue;
      out.push({
        ...(text(item.id) ? { id: text(item.id) } : {}),
        timeMs,
        mode: modeFromType(item.type),
        color: parseHexColor(item.color),
        text: content,
      });
    }
    return out;
  } catch {
    return [];
  }
}
