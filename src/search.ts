import {
  type SearchOptions,
  type SearchResult,
  SourceError,
} from "@plugscape/sdk";
import { apiCall } from "./api.ts";
import { applyRatings, queryRatings } from "./bgm.ts";
import { PAGE_SIZE } from "./consts.ts";
import { errorText, logInfo, logWarn } from "./logger.ts";
import { mapCardList, summaryFromCard } from "./models.ts";
import { asArray, positiveInteger } from "./util.ts";

/**
 * 新版 /video/search 搜索。原脚本对空关键词与分类名/ID 的特殊分流是
 * AuvFun 首页 Tab 的兼容 hack，Plugscape 的目录已承担分类浏览，这里始终按关键词搜索。
 */
export async function search(
  query: string,
  options?: SearchOptions,
): Promise<SearchResult> {
  const started = Date.now();
  const keyword = query.trim();
  if (!keyword) {
    return { items: [], hasMore: false, title: "搜索结果" };
  }
  const page = positiveInteger(options?.page, 1);
  try {
    const data = await apiCall<{
      videos?: unknown;
      pageinfo?: { pages?: unknown };
    }>("/api/v1/app/client/video/search", {
      keyword,
      pageIndex: page,
      pageSize: PAGE_SIZE,
    });
    if (!data) throw new SourceError("NETWORK", "搜索失败");
    const rawVideos = asArray(data.videos);
    const baseItems = mapCardList(rawVideos).map((card) =>
      summaryFromCard(card),
    );
    const ratings = await queryRatings(baseItems);
    const items = applyRatings(baseItems, ratings);
    const pages = Number(data.pageinfo?.pages);
    const hasMore = Number.isFinite(pages)
      ? page < pages
      : rawVideos.length >= PAGE_SIZE;
    const result: SearchResult = {
      items,
      hasMore,
      title: "搜索结果",
      layout: "poster",
    };
    logInfo("搜索完成", {
      keywordLength: keyword.length,
      page,
      items: items.length,
      hasMore,
      ms: Date.now() - started,
    });
    return result;
  } catch (error) {
    logWarn("搜索失败", {
      keywordLength: keyword.length,
      page,
      error: errorText(error),
    });
    throw error;
  }
}
