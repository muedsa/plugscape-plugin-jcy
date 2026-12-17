import type { CardLayout, MediaRow } from "@plugscape/sdk";
import { apiCall } from "./api.ts";
import { applyRowRatings, queryRatings } from "./bgm.ts";
import { ADULT_RE, BANNER_ASPECT, POSTER_ASPECT } from "./consts.ts";
import { errorText, logInfo, logWarn } from "./logger.ts";
import { type JiongCard, mapCardList, summaryFromCard } from "./models.ts";
import { asArray, asRecord, trim } from "./util.ts";

export interface HomeChannelDefinition {
  id: string;
  title: string;
  layout: CardLayout;
  aspect: number;
}

/** 当前线上首页前五个模块的名称；模块顺序由服务端决定，行 id 按出现顺序生成。 */
export const HOME_CHANNELS: readonly HomeChannelDefinition[] = [
  {
    id: "home-1",
    title: "热播榜",
    layout: "poster",
    aspect: POSTER_ASPECT,
  },
  {
    id: "home-2",
    title: "追更榜",
    layout: "poster",
    aspect: POSTER_ASPECT,
  },
  {
    id: "home-3",
    title: "新片榜",
    layout: "poster",
    aspect: POSTER_ASPECT,
  },
  {
    id: "home-4",
    title: "囧囧推荐",
    layout: "poster",
    aspect: POSTER_ASPECT,
  },
  {
    id: "home-5",
    title: "猜你喜欢",
    layout: "poster",
    aspect: POSTER_ASPECT,
  },
  {
    id: "hero",
    title: "精选推荐",
    layout: "wide",
    aspect: BANNER_ASPECT,
  },
];

function homeModuleRows(modules: readonly unknown[]): MediaRow[] {
  const rows: MediaRow[] = [];
  for (const rawModule of modules) {
    const module = asRecord(rawModule);
    const cards = mapCardList(module.items);
    if (cards.length === 0) continue;
    const title = trim(module.name) || "推荐";
    rows.push({
      id: `home-${rows.length + 1}`,
      title,
      layout: "poster",
      aspect: POSTER_ASPECT,
      items: cards.map((card) => summaryFromCard(card, POSTER_ASPECT)),
    });
  }
  return rows;
}

async function bannerRow(): Promise<MediaRow | null> {
  const response = await apiCall<{ banners?: unknown }>(
    "/api/v1/app/client/banner/list",
    { categoryId: "0" },
  );
  if (!response) return null;
  const banners = asArray(response.banners);
  const cards: JiongCard[] = [];
  const seen = new Set<string>();
  for (const rawBanner of banners) {
    const banner = asRecord(rawBanner);
    if (!rawBanner || Number(banner.linkType) !== 1) continue;
    const videoId = trim(banner.linkId);
    const image = trim(banner.imageUrl);
    const title = trim(banner.title);
    if (!videoId || !image || seen.has(videoId)) continue;
    if (!title || /^\d+$/.test(title)) continue;
    if (ADULT_RE.test(title)) continue;
    seen.add(videoId);
    cards.push({
      id: videoId,
      name: title,
      pic: image,
      type: "动漫",
      year: "",
      remarks: "精选推荐",
      desc: "",
    });
  }
  if (cards.length === 0) return null;
  return {
    id: "hero",
    title: "精选推荐",
    layout: "wide",
    aspect: BANNER_ASPECT,
    items: cards.map((card) => summaryFromCard(card, BANNER_ASPECT)),
  };
}

/**
 * 插件首页：一次 video/modules 返回所有推荐模块，再追加独立 banner 轮播。
 * 两个请求各自容错；模块失败不影响轮播，反之亦然。
 */
export async function home(): Promise<{ rows: MediaRow[] }> {
  const started = Date.now();
  let rows: MediaRow[] = [];
  try {
    const modulesResponse = await apiCall<{ list?: unknown }>(
      "/api/v1/app/client/video/modules",
      { categoryId: "0", pageIndex: 1, pageSize: 12 },
    );
    if (modulesResponse) {
      rows = homeModuleRows(asArray(modulesResponse.list));
    }
  } catch (error) {
    logWarn("首页模块加载失败", { error: errorText(error) });
  }
  try {
    const hero = await bannerRow();
    if (hero) rows.push(hero);
  } catch (error) {
    logWarn("首页轮播加载失败", { error: errorText(error) });
  }
  const ratings = await queryRatings(rows.flatMap((row) => row.items));
  rows = applyRowRatings(rows, ratings);
  logInfo("首页加载完成", {
    rows: rows.length,
    items: rows.reduce((total, row) => total + row.items.length, 0),
    ms: Date.now() - started,
  });
  return { rows };
}
