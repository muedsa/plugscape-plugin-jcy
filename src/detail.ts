import {
  type DanmakuDescriptor,
  type Episode,
  type MediaDetail,
  type MediaRow,
  type PlaySource,
  SourceError,
} from "@plugscape/sdk";
import { apiCall } from "./api.ts";
import {
  applyRowRatings,
  type BgmMatch,
  queryBgmMatches,
  queryRatings,
  ratingSuffix,
} from "./bgm.ts";
import { config } from "./config.ts";
import { DEFAULT_CATEGORY_ID, POSTER_ASPECT } from "./consts.ts";
import { errorText, logInfo, logWarn } from "./logger.ts";
import {
  formatRemarks,
  imageFromPic,
  mapCardList,
  splitCsv,
  summaryFromCard,
} from "./models.ts";
import {
  asArray,
  asRecord,
  isRecord,
  text,
  trim,
  uniqueStrings,
} from "./util.ts";

export interface EpisodeLine {
  code: string;
  routeName: string;
  episodes: Array<{
    title: string;
    episodeNum: number;
  }>;
}

function lineNameMap(players: unknown): Map<string, string> {
  const names = new Map<string, string>();
  for (const raw of asArray(players)) {
    const player = asRecord(raw);
    const code = text(player.playerCode);
    if (code) {
      names.set(code, trim(player.playerName || player.playerCode));
    }
  }
  return names;
}

/** 从 jcy 详情的别名/关键词字段收集弹幕匹配和 BGM 查询的回退标题。 */
function detailAliases(
  video: Record<string, unknown>,
  title: string,
): string[] {
  const aliases: string[] = [];
  const seen = new Set<string>([title]);
  for (const raw of [
    video.videoName,
    video.subTitle,
    video.alias,
    video.keywords,
  ]) {
    const value = trim(raw);
    if (!value) continue;
    for (const part of value.split(/[,，、;；|]|\s+\/\s+/)) {
      const name = part
        .replace(/^(?:别名|其他名称|又名|原名)\s*[:：]\s*/, "")
        .trim();
      if (!name || name === "暂无" || seen.has(name)) continue;
      seen.add(name);
      aliases.push(name);
    }
  }
  return aliases;
}

/**
 * 按 player code 分组并组内按 episodeNum 正序，复刻源 detail 的剧集排序。
 * 这里额外输出结构化的线路数组，方便再组装成 PlaySource。
 */
export function groupEpisodeLines(
  episodes: unknown,
  players?: unknown,
): EpisodeLine[] {
  const names = lineNameMap(players);
  const groups = new Map<string, Record<string, unknown>[]>();
  for (const raw of asArray(episodes)) {
    const episode = asRecord(raw);
    const code = trim(episode.code || "mp4");
    const group = groups.get(code);
    if (group) group.push(episode);
    else groups.set(code, [episode]);
  }

  const lines: EpisodeLine[] = [];
  for (const [code, group] of groups) {
    group.sort(
      (left, right) =>
        (Number(left.episodeNum) || 0) - (Number(right.episodeNum) || 0),
    );
    const routeName = names.get(code) || `线路-${code.toUpperCase()}`;
    const lineEpisodes: EpisodeLine["episodes"] = [];
    for (let index = 0; index < group.length; index += 1) {
      const item = group[index];
      const episodeNum = Number(item.episodeNum) || index + 1;
      const episodeName = trim(item.episodeName);
      const displayName = trim(item.displayName);
      const title =
        displayName ||
        (episodeName ? `第${episodeName}集` : `第${episodeNum}集`);
      lineEpisodes.push({
        title,
        episodeNum,
      });
    }
    lines.push({ code, routeName, episodes: lineEpisodes });
  }
  return lines;
}

/** 把源的分组结果转换为 Plugscape PlaySource；videoId 用于稳定的 flag。 */
export function buildPlaySources(
  videoId: string,
  episodes: unknown,
  players?: unknown,
  dandanplayMatch?: { title: string; aliases: readonly string[] },
): PlaySource[] {
  const lines = groupEpisodeLines(episodes, players);
  return lines.map((line, lineIndex) => {
    const lineId = `line-${lineIndex + 1}`;
    const episodesOut: Episode[] = line.episodes.map((episode, index) => {
      const danmaku: DanmakuDescriptor | undefined = dandanplayMatch
        ? {
            type: "dandanplay",
            match: {
              title: dandanplayMatch.title,
              episode: episode.episodeNum,
              db: "anime",
              ...(dandanplayMatch.aliases.length > 0
                ? { aliases: [...dandanplayMatch.aliases] }
                : {}),
            },
          }
        : undefined;
      return {
        id: `${lineId}-ep-${index + 1}`,
        title: episode.title,
        index: episode.episodeNum,
        canonicalEpisodeId: `${videoId}:${episode.episodeNum}`,
        ...(danmaku ? { danmaku } : {}),
        extras: { flag: `${videoId}|${line.code}|${episode.episodeNum}` },
      };
    });
    return {
      id: lineId,
      name: line.routeName,
      episodes: episodesOut,
    };
  });
}

function relatedRow(videoId: string, rawVideos: unknown): MediaRow | null {
  const cards = mapCardList(rawVideos).filter((card) => card.id !== videoId);
  if (cards.length === 0) return null;
  return {
    id: "related",
    title: "相关推荐",
    layout: "poster",
    aspect: POSTER_ASPECT,
    items: cards.map((card) => summaryFromCard(card, POSTER_ASPECT)),
  };
}

/** 拉取详情、剧集列表和相关推荐；剧集/推荐失败不影响已有元数据。 */
export async function getDetail(id: string): Promise<MediaDetail> {
  const started = Date.now();
  const videoId = trim(id);
  if (!videoId) {
    throw new SourceError("INVALID_ARGUMENT", "作品 ID 不能为空");
  }

  let detailResponse: { video?: unknown } | null;
  try {
    detailResponse = await apiCall<{ video?: unknown }>(
      "/api/v1/app/client/video/detail",
      { videoId },
    );
  } catch (error) {
    logWarn("加载作品详情失败", { videoId, error: errorText(error) });
    throw error;
  }
  if (!detailResponse) {
    throw new SourceError("NETWORK", "加载作品详情失败");
  }
  const video = asRecord(detailResponse.video);
  if (!isRecord(detailResponse.video) || Object.keys(video).length === 0) {
    throw new SourceError("NOT_FOUND", "未找到该作品");
  }

  let episodeResponse: { episodes?: unknown } | null = null;
  try {
    episodeResponse = await apiCall<{ episodes?: unknown }>(
      "/api/v1/app/client/resolve/episodes",
      { videoId },
    );
  } catch (error) {
    logWarn("加载剧集列表失败", { videoId, error: errorText(error) });
  }

  const title = trim(video.title) || videoId;
  const aliases = detailAliases(video, title);
  let bgmMatch: BgmMatch | undefined;
  if (config.showBgmRating || config.danmakuSource === "dandanplay") {
    bgmMatch = (
      await queryBgmMatches([{ id: videoId, title, aliases }], {
        respectSetting: false,
      })
    ).get(videoId);
  }
  const matchTitle = bgmMatch?.nameCn || bgmMatch?.name || title;
  const matchAliases = uniqueStrings([
    title,
    ...aliases,
    bgmMatch?.name ?? "",
    bgmMatch?.nameCn ?? "",
  ]).filter((value) => value.length > 0 && value !== matchTitle);
  if (bgmMatch) {
    logInfo("BGM 详情匹配完成", {
      videoId,
      aliases: aliases.length,
      nameCn: bgmMatch.nameCn ?? "",
      score: bgmMatch.score ?? 0,
    });
  }
  const cover = imageFromPic(
    trim(video.coverUrl || video.posterUrl),
    POSTER_ASPECT,
  );
  const descriptionParts: string[] = [];
  const description = trim(video.description);
  if (description) descriptionParts.push(description);
  const actors = trim(video.actors);
  const director = trim(video.director);
  if (actors && !description.includes(actors))
    descriptionParts.push(`声优：${actors}`);
  if (director && !description.includes(director))
    descriptionParts.push(`导演：${director}`);
  const score = Number(video.score);
  const bgmScore = config.showBgmRating ? bgmMatch?.score : undefined;
  const status = uniqueStrings(
    [
      formatRemarks(video),
      bgmScore !== undefined
        ? ratingSuffix(bgmScore)
        : Number.isFinite(score) && score > 0
          ? `评分 ${score}`
          : "",
    ].filter(Boolean),
  ).join(" | ");
  const tags = uniqueStrings(
    [
      trim(video.categoryName),
      Number(video.year) > 0 ? String(video.year) : "",
      trim(video.area),
      ...splitCsv(video.tags || video.types),
    ].filter(Boolean),
  );

  const playSources = buildPlaySources(
    videoId,
    episodeResponse?.episodes,
    video.player,
    config.danmakuSource === "dandanplay"
      ? { title: matchTitle, aliases: matchAliases }
      : undefined,
  );
  const rows: MediaRow[] = [];
  try {
    const relatedResponse = await apiCall<{
      guessYouLike?: { videos?: unknown };
    }>("/api/v1/app/client/home/recommend", {
      categoryId: trim(video.categoryId) || DEFAULT_CATEGORY_ID,
      tags: splitCsv(video.tags || video.types).slice(0, 3),
      pageIndex: 1,
      pageSize: 12,
      videoId,
    });
    const related = relatedRow(
      videoId,
      asRecord(relatedResponse?.guessYouLike).videos,
    );
    if (related) rows.push(related);
  } catch (error) {
    logWarn("加载相关推荐失败", { videoId, error: errorText(error) });
  }
  const relatedRatings = await queryRatings(rows.flatMap((row) => row.items));
  const ratedRows = applyRowRatings(rows, relatedRatings);
  const detailDanmaku: DanmakuDescriptor | undefined =
    config.danmakuSource === "source"
      ? { type: "custom", static: true }
      : undefined;

  const result: MediaDetail = {
    id: videoId,
    title,
    ...(cover ? { cover } : {}),
    ...(descriptionParts.length > 0
      ? { description: descriptionParts.join("\n") }
      : {}),
    ...(status ? { status } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    ...(playSources.length > 0 ? { playSources } : {}),
    ...(ratedRows.length > 0 ? { rows: ratedRows } : {}),
    ...(detailDanmaku ? { danmaku: detailDanmaku } : {}),
  };
  logInfo("详情加载完成", {
    videoId,
    lines: playSources.length,
    episodes: playSources.reduce(
      (total, line) => total + line.episodes.length,
      0,
    ),
    related: ratedRows.reduce((total, row) => total + row.items.length, 0),
    ms: Date.now() - started,
  });
  return result;
}
