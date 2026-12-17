import type { Image, MediaSummary } from "@plugscape/sdk";
import { ADULT_RE, NON_ANIME_CAT_RE, POSTER_ASPECT } from "./consts.ts";
import { asRecord, isRecord, text, trim, uniqueStrings } from "./util.ts";

export interface JiongCard {
  id: string;
  name: string;
  pic: string;
  type: string;
  year: string;
  remarks: string;
  desc: string;
}

type RawRecord = Record<string, unknown>;

/** 新版 API 的动漫限定过滤，规则与原脚本保持一致。 */
export function isAnimeSafe(raw: unknown): boolean {
  if (!isRecord(raw)) return false;
  const category = trim(raw.categoryName);
  if (category && NON_ANIME_CAT_RE.test(category)) return false;
  const combined = [
    raw.title,
    raw.videoName,
    raw.subTitle,
    raw.tags,
    raw.types,
    category,
  ]
    .map((value) => text(value))
    .join(" ");
  return !ADULT_RE.test(combined);
}

/** 把更新排期/集数格式化成卡片角标文字。 */
export function formatRemarks(raw: RawRecord): string {
  const schedule = trim(
    raw.updateSchedule || raw.customText || raw.updateDesc || "",
  );
  if (schedule) {
    const separator = schedule.indexOf("|");
    if (separator > 0) {
      const episodePart = trim(schedule.substring(0, separator));
      if (/^\d+$/.test(episodePart)) return `更新至${episodePart}集`;
      return episodePart;
    }
    if (/^\d+全$/.test(schedule)) {
      return `全${schedule.replace("全", "")}集`;
    }
    return schedule.length > 10 ? schedule.substring(0, 10) : schedule;
  }
  const current = Number(raw.currentEpisodes || 0);
  const total = Number(raw.totalEpisodes || 0);
  if (raw.isFinished === 1 && (current > 0 || total > 0)) {
    return `全${current || total}集`;
  }
  if (current > 0) return `更新至${current}集`;
  return trim(raw.quality || raw.coverBadge || "");
}

export function cardFromRaw(raw: unknown): JiongCard | null {
  if (!isAnimeSafe(raw)) return null;
  const item = asRecord(raw);
  const id = trim(item.id || item.videoId || "");
  const name = trim(item.title || item.videoName || "");
  if (!id || !name) return null;
  return {
    id,
    name,
    pic: trim(item.coverUrl || item.posterUrl || ""),
    type: trim(item.categoryName || "动漫"),
    year: item.year && Number(item.year) > 0 ? String(item.year) : "",
    remarks: formatRemarks(item),
    desc: trim(item.description || ""),
  };
}

export function mapCardList(list: unknown): JiongCard[] {
  if (!Array.isArray(list) || list.length === 0) return [];
  const out: JiongCard[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const card = cardFromRaw(item);
    if (!card || seen.has(card.id)) continue;
    seen.add(card.id);
    out.push(card);
  }
  return out;
}

export function imageFromPic(pic: string, aspect: number): Image | undefined {
  const url = trim(pic);
  if (!url) return undefined;
  const absolute = url.startsWith("//") ? `https:${url}` : url;
  return { url: absolute, aspect };
}

export function summaryFromCard(
  card: JiongCard,
  aspect: number = POSTER_ASPECT,
): MediaSummary {
  const subtitle = uniqueStrings(
    [card.remarks, card.type, card.year]
      .map((part) => trim(part))
      .filter(Boolean),
  ).join(" · ");
  const cover = imageFromPic(card.pic, aspect);
  return {
    id: card.id,
    title: card.name || card.id,
    ...(subtitle ? { subtitle } : {}),
    ...(cover ? { cover } : {}),
  };
}

/** 把逗号分隔的 tags/types 拆成非空字符串数组。 */
export function splitCsv(value: unknown): string[] {
  return uniqueStrings(
    text(value)
      .split(",")
      .map((item) => trim(item))
      .filter(Boolean),
  );
}
