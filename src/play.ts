import {
  type Alternative,
  type Episode,
  type PlaybackDescriptor,
  SourceError,
  type StreamKind,
} from "@plugscape/sdk";
import { apiCall, apiCallRaw } from "./api.ts";
import { config } from "./config.ts";
import { UA_API } from "./consts.ts";
import { errorText, logInfo, logWarn } from "./logger.ts";
import {
  buildPlaylistDataUri,
  detectStreamType,
  qualityDisplayName,
  qualityMatchesDesired,
  qualityRank,
} from "./media.ts";
import { asArray, asRecord, isRecord, trim } from "./util.ts";

interface ParsedFlag {
  videoId: string;
  code: string;
  episodeNum: number;
}

interface ExchangeResult {
  ok: boolean;
  url?: string;
  kind?: StreamKind;
  code: number;
  msg: string;
}

interface Resolution {
  name: string;
  url: string;
  kind: StreamKind;
}

function parseFlag(episode: Episode): ParsedFlag {
  const raw = episode.extras?.flag;
  if (!raw) throw new SourceError("INVALID_ARGUMENT", "缺少播放参数");
  const parts = String(raw).split("|");
  if (parts.length < 3) {
    throw new SourceError("INVALID_ARGUMENT", "播放参数格式无效");
  }
  const videoId = trim(parts[0]);
  const code = trim(parts[1]);
  const episodeNum = Number(parts[2]) || 1;
  if (!videoId || !code) {
    throw new SourceError("INVALID_ARGUMENT", "播放参数缺少作品或线路");
  }
  return { videoId, code, episodeNum };
}

/** exchange 用完整响应信封读取业务错误码（4032 表示该清晰度需会员）。 */
async function exchangeQualityUrl(
  videoId: string,
  code: string,
  episodeNum: number,
  quality: string,
  exchangeToken: string,
): Promise<ExchangeResult> {
  const response = await apiCallRaw(
    "/api/v1/app/client/resolve/exchange",
    {
      videoId,
      code,
      episodeNum,
      quality: trim(quality || ""),
      exchangeToken,
    },
    false,
  );
  if (!response) return { ok: false, code: 0, msg: "" };
  const ex = isRecord(response.data) ? response.data : null;
  if ((response.code === 200 || response.success === true) && ex) {
    const playUrl = trim(ex.playUrl || "");
    if (playUrl && /^https?:\/\//i.test(playUrl)) {
      return {
        ok: true,
        url: playUrl,
        kind: detectStreamType(playUrl),
        code: 200,
        msg: "",
      };
    }
    if (isRecord(ex.playlist) && asArray(ex.playlist.segments).length > 0) {
      const dataUri = await buildPlaylistDataUri(ex.playlist);
      if (dataUri) {
        return { ok: true, url: dataUri, kind: "hls", code: 200, msg: "" };
      }
    }
  }
  return {
    ok: false,
    code: Number(response.code || 0),
    msg: trim(ex?.message || response.msg || ""),
  };
}

/** 新版取流：qualities → 逐档 exchange → 取前两档可用地址，主地址 + alternatives。 */
export async function resolvePlay(
  episode: Episode,
): Promise<PlaybackDescriptor> {
  const started = Date.now();
  try {
    const { videoId, code, episodeNum } = parseFlag(episode);
    const qualityResponse = await apiCall<{
      qualities?: unknown;
      exchangeToken?: unknown;
    }>("/api/v1/app/client/resolve/qualities", {
      videoId,
      code,
      episodeNum,
    });
    if (!qualityResponse) {
      throw new SourceError("PARSE", "获取清晰度列表失败");
    }

    let exchangeToken = trim(qualityResponse.exchangeToken || "");
    const qualities: Record<string, unknown>[] = asArray(
      qualityResponse.qualities,
    ).map((item) => asRecord(item));
    if (qualities.length === 0) {
      qualities.push({
        quality: "1080p",
        label: "超清",
        isVipOnly: false,
      });
    }

    let ordered = qualities
      .slice()
      .sort(
        (left, right) => qualityRank(right.quality) - qualityRank(left.quality),
      );
    if (config.quality) {
      const preferred = ordered.filter((item) =>
        qualityMatchesDesired(item, config.quality),
      );
      if (preferred.length > 0) {
        ordered = [
          ...preferred,
          ...ordered.filter((item) => !preferred.includes(item)),
        ];
      }
    }

    // 没有账号会话时跳过 isVipOnly 清晰度；若全部是会员档则仍按原顺序尝试。
    const free = ordered.filter((item) => !item.isVipOnly);
    const candidates = free.length > 0 ? free : ordered;

    const resolutions: Resolution[] = [];
    let lastMessage = "";
    for (const qualityItem of candidates) {
      let exchangeResult = await exchangeQualityUrl(
        videoId,
        code,
        episodeNum,
        String(qualityItem.quality ?? ""),
        exchangeToken,
      );
      if (
        !exchangeResult.ok &&
        exchangeResult.code !== 4032 &&
        resolutions.length > 0
      ) {
        const refreshed = await apiCall<{ exchangeToken?: unknown }>(
          "/api/v1/app/client/resolve/qualities",
          { videoId, code, episodeNum },
        );
        if (refreshed?.exchangeToken) {
          exchangeToken = trim(refreshed.exchangeToken);
          exchangeResult = await exchangeQualityUrl(
            videoId,
            code,
            episodeNum,
            String(qualityItem.quality ?? ""),
            exchangeToken,
          );
        }
      }
      if (exchangeResult.ok && exchangeResult.url && exchangeResult.kind) {
        resolutions.push({
          name: qualityDisplayName(qualityItem),
          url: exchangeResult.url,
          kind: exchangeResult.kind,
        });
        if (resolutions.length >= 2) break;
      } else if (exchangeResult.msg) {
        lastMessage = exchangeResult.msg;
      }
    }

    if (resolutions.length === 0) {
      throw new SourceError(
        "PARSE",
        lastMessage ? `获取播放地址失败：${lastMessage}` : "获取播放地址失败",
      );
    }

    const headers = { "User-Agent": UA_API };
    const best = resolutions[0];
    const alternatives: Alternative[] = resolutions
      .slice(1)
      .map((item, index) => ({
        id: `quality-${index + 1}`,
        label: item.name,
        url: item.url,
        kind: item.kind,
        headers: { ...headers },
      }));
    const result: PlaybackDescriptor = {
      url: best.url,
      kind: best.kind,
      headers,
      ...(alternatives.length > 0 ? { alternatives } : {}),
    };
    logInfo("播放地址解析完成", {
      kind: best.kind,
      resolutions: resolutions.length,
      ms: Date.now() - started,
    });
    return result;
  } catch (error) {
    logWarn("解析播放地址失败", { error: errorText(error) });
    if (error instanceof SourceError) throw error;
    throw new SourceError("PARSE", `解析播放地址失败：${errorText(error)}`);
  }
}
