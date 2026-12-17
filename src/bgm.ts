import { http, json, type MediaRow, type MediaSummary } from "@plugscape/sdk";
import { config } from "./config.ts";
import {
  BGM_BATCH_SIZE,
  BGM_RATING_ENDPOINT,
  BGM_RATING_USER_AGENT,
  BGM_TIMEOUT_MS,
} from "./consts.ts";
import { errorText, logError, logInfo, logWarn } from "./logger.ts";

interface BatchQueryItem {
  inputId: string;
  names: string[];
}

interface BatchQuerySubject {
  id?: number;
  name?: string;
  nameCn?: string;
}

interface BatchQueryResult {
  inputId?: string;
  status?: string;
  subject?: BatchQuerySubject | null;
  rating?: {
    score?: number | null;
  } | null;
}

interface BatchQueryResponse {
  results?: BatchQueryResult[] | null;
}

/** 一次匹配的结果：评分用于角标，nameCn/name 用于优先选择弹幕匹配标题。 */
export interface BgmMatch {
  score?: number;
  nameCn?: string;
  name?: string;
}

/** 查询输入：aliases 是同一作品的其它叫法，会和标题一起提交。 */
export interface BgmQueryMedia {
  id: string;
  title: string;
  aliases?: readonly string[];
}

/** 单个作品最多带多少个别名，避免请求体过大。 */
const MAX_NAMES_PER_ITEM = 8;

/** 与 lmm-plugin 一致：AI 漫剧不查询，名称末尾的栏目后缀会干扰匹配。 */
const AI_DRAMA_SUFFIX = "·AI漫剧";
const NAME_SUFFIXES = ["·泡面番", "·动态漫"] as const;

function cleanBgmName(value: string): string {
  let name = value.trim();
  for (const suffix of NAME_SUFFIXES) {
    if (name.endsWith(suffix)) {
      name = name.slice(0, -suffix.length).trim();
    }
  }
  return name;
}

function namesOf(media: BgmQueryMedia): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const raw of [media.title, ...(media.aliases ?? [])]) {
    if (typeof raw !== "string") continue;
    const name = cleanBgmName(raw);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
    if (names.length >= MAX_NAMES_PER_ITEM) break;
  }
  return names;
}

/** 查询一个批次。失败由调用方吞掉，不影响列表数据。 */
async function requestChunk(
  chunk: BatchQueryItem[],
): Promise<Map<string, BgmMatch>> {
  const matches = new Map<string, BgmMatch>();
  const response = await http.fetch(BGM_RATING_ENDPOINT, {
    method: "POST",
    headers: {
      "User-Agent": BGM_RATING_USER_AGENT,
      "Content-Type": "application/json; charset=UTF-8",
      Accept: "application/json",
    },
    body: JSON.stringify({ items: chunk }),
    timeoutMs: BGM_TIMEOUT_MS,
    responseType: "text",
  });
  if (response.status >= 400) {
    throw new Error(`BGM 评分请求失败（HTTP ${response.status}）`);
  }
  const parsed = (await json.parse(response.text)) as BatchQueryResponse;
  for (const result of parsed.results ?? []) {
    if (result?.status !== "matched" || !result.inputId) continue;

    const match: BgmMatch = {};
    const score = result.rating?.score;
    if (typeof score === "number" && Number.isFinite(score)) {
      match.score = score;
    }
    const nameCn = result.subject?.nameCn?.trim();
    if (nameCn) match.nameCn = nameCn;
    const name = result.subject?.name?.trim();
    if (name) match.name = name;
    if (
      match.score === undefined &&
      match.nameCn === undefined &&
      match.name === undefined
    ) {
      continue;
    }
    matches.set(result.inputId, match);
  }
  return matches;
}

/**
 * 批量查询 Bangumi 匹配结果。评分与规范中文名都只是增强信息：
 * 请求、解析或数据异常都只返回已取得的部分，绝不向调用方抛错。
 *
 * respectSetting 为 false 时不受“显示 Bangumi 评分”开关限制——
 * 详情页靠 nameCn/name 改善弹弹play 标题匹配。
 */
export async function queryBgmMatches(
  medias: readonly BgmQueryMedia[],
  options: { respectSetting?: boolean } = {},
): Promise<Map<string, BgmMatch>> {
  const matches = new Map<string, BgmMatch>();
  try {
    const respectSetting = options.respectSetting ?? true;
    if (respectSetting && !config.showBgmRating) return matches;
    if (medias.length === 0) return matches;

    const seen = new Set<string>();
    const items: BatchQueryItem[] = [];
    for (const media of medias) {
      if (
        !media ||
        typeof media.id !== "string" ||
        typeof media.title !== "string" ||
        media.title.endsWith(AI_DRAMA_SUFFIX)
      ) {
        continue;
      }
      if (seen.has(media.id)) continue;
      const names = namesOf(media);
      if (names.length === 0) continue;
      seen.add(media.id);
      items.push({ inputId: media.id, names });
    }

    const chunks: BatchQueryItem[][] = [];
    for (let offset = 0; offset < items.length; offset += BGM_BATCH_SIZE) {
      chunks.push(items.slice(offset, offset + BGM_BATCH_SIZE));
    }

    const results = await Promise.all(
      chunks.map((chunk) =>
        requestChunk(chunk).catch((error) => {
          logWarn("BGM 评分查询失败，忽略评分", {
            size: chunk.length,
            error: errorText(error),
          });
          return null;
        }),
      ),
    );

    for (const result of results) {
      if (!result) continue;
      for (const [inputId, match] of result) {
        matches.set(inputId, match);
      }
    }

    if (matches.size > 0) {
      logInfo("BGM 评分匹配完成", { matched: matches.size });
    }
    return matches;
  } catch (error) {
    logError("BGM 评分查询异常", { error: errorText(error) });
    return matches;
  }
}

/** 只取评分的便捷封装，供卡片角标使用。 */
export async function queryRatings(
  medias: ReadonlyArray<BgmQueryMedia>,
): Promise<Map<string, number>> {
  const matches = await queryBgmMatches(medias);
  const ratings = new Map<string, number>();
  for (const [inputId, match] of matches) {
    if (match.score !== undefined) ratings.set(inputId, match.score);
  }
  return ratings;
}

export function ratingSuffix(score: number): string {
  return `★${score.toFixed(1)}`;
}

/** 把评分写进卡片角标，已有角标时保留原内容。 */
export function withRatingBadge(
  badge: string | undefined,
  score: number | undefined,
): string | undefined {
  if (score === undefined || !Number.isFinite(score)) return badge;
  const suffix = ratingSuffix(score);
  return badge ? `${badge} · ${suffix}` : suffix;
}

/** 给一批卡片补充 Bangumi 评分。 */
export function applyRatings(
  items: readonly MediaSummary[],
  ratings: ReadonlyMap<string, number>,
): MediaSummary[] {
  if (ratings.size === 0) return [...items];
  return items.map((item) => {
    const score = ratings.get(item.id);
    if (score === undefined) return item;
    return { ...item, badge: withRatingBadge(item.badge, score) };
  });
}

/** 给整行补充 Bangumi 评分。 */
export function applyRowRatings(
  rows: readonly MediaRow[],
  ratings: ReadonlyMap<string, number>,
): MediaRow[] {
  if (ratings.size === 0) return [...rows];
  return rows.map((row) => ({
    ...row,
    items: applyRatings(row.items, ratings),
  }));
}
