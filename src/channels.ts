import {
  type ChannelContent,
  type MediaRow,
  SourceError,
} from "@plugscape/sdk";
import { HOME_CHANNELS, home } from "./home.ts";
import { logInfo, logWarn } from "./logger.ts";

/** App 首页通常会连续加载多个订阅渠道，短暂缓存一次首页结果，避免重复请求。 */
const HOME_CACHE_TTL_MS = 30_000;

let homeCache: { rows: MediaRow[]; at: number } | null = null;
let homePending: Promise<MediaRow[]> | null = null;

export function clearChannelCache(): void {
  homeCache = null;
  homePending = null;
}

async function loadHomeRows(): Promise<MediaRow[]> {
  if (homeCache && Date.now() - homeCache.at < HOME_CACHE_TTL_MS) {
    return homeCache.rows;
  }
  if (!homePending) {
    homePending = home()
      .then(({ rows }) => {
        homeCache = { rows, at: Date.now() };
        return rows;
      })
      .finally(() => {
        homePending = null;
      });
  }
  return homePending;
}

/** App 首页订阅渠道：取插件首页中同 id 的栏目。 */
export async function getChannel(channelId: string): Promise<ChannelContent> {
  const definition = HOME_CHANNELS.find((item) => item.id === channelId);
  if (!definition) {
    logWarn("未知渠道", { channelId });
    throw new SourceError("NOT_FOUND", `未知渠道：${channelId}`);
  }

  const rows = await loadHomeRows();
  const row = rows.find((item) => item.id === channelId);
  if (!row) {
    logWarn("首页栏目不存在", { channelId, rows: rows.length });
    return {
      items: [],
      layout: definition.layout,
      aspect: definition.aspect,
    };
  }

  logInfo("渠道加载完成", {
    channelId,
    title: row.title,
    items: row.items.length,
  });
  return {
    items: row.items,
    layout: row.layout ?? definition.layout,
    aspect: row.aspect ?? definition.aspect,
  };
}
