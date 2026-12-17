import {
  type CatalogConfig,
  type CatalogGroup,
  type CatalogOption,
  type CatalogPage,
  SourceError,
} from "@plugscape/sdk";
import { apiCall } from "./api.ts";
import { applyRatings, queryRatings } from "./bgm.ts";
import {
  loadCategories,
  resolveCategoryId,
  sortFilterOptions,
  unionFilterOptions,
} from "./categories.ts";
import { PAGE_SIZE, SORT_OPTIONS } from "./consts.ts";
import { errorText, logInfo, logWarn } from "./logger.ts";
import { mapCardList, summaryFromCard } from "./models.ts";
import { asArray, positiveInteger, trim } from "./util.ts";

const FILTER_DIMENSIONS = [
  { key: "extend_class", title: "风格" },
  { key: "area", title: "地区" },
  { key: "year", title: "年份" },
] as const;

function firstSelected(
  selection: Record<string, string[]> | undefined,
  key: string,
): string {
  const raw = selection?.[key];
  if (!Array.isArray(raw)) return "";
  for (const value of raw) {
    const clean = trim(value);
    if (clean) return clean;
  }
  return "";
}

/** 目录筛选配置：分类来自 type/listActive，风格/地区/年份取各分类筛选项的并集。 */
export async function catalogConfig(): Promise<CatalogConfig> {
  const categories = await loadCategories();
  const groups: CatalogGroup[] = [];
  const categoryOptions: CatalogOption[] = categories.map(
    (category, index) => ({
      label: category.title || category.key || "推荐",
      value: category.key,
      ...(index === 0 && category.key === "" ? { selected: true } : {}),
    }),
  );
  groups.push({
    key: "category",
    title: "分类",
    required: true,
    options: categoryOptions,
  });
  groups.push({
    key: "sort",
    title: "排序",
    required: true,
    options: sortFilterOptions().map((option) => ({
      ...option,
      ...(option.value === "" ? { selected: true } : {}),
    })),
  });
  for (const definition of FILTER_DIMENSIONS) {
    const union = unionFilterOptions(categories, definition.key);
    if (!union) continue;
    groups.push({
      key: definition.key,
      title: union.title || definition.title,
      options: union.options.map((option) => ({
        ...option,
        ...(option.value === "" ? { selected: true } : {}),
      })),
    });
  }
  return { groups };
}

/**
 * 目录页：POST categoryList，filters 由风格/地区/年份的选中项转换而来；
 * 游标是页码，优先按 pageinfo.pages 判断末页。
 */
export async function catalog(
  selection: Record<string, string[]>,
  cursor?: string,
): Promise<CatalogPage> {
  const started = Date.now();
  const page = positiveInteger(cursor, 1);
  const categories = await loadCategories();
  const categoryInput = firstSelected(selection, "category");
  const categoryId = resolveCategoryId(categoryInput, categories);
  const rawSort = firstSelected(selection, "sort");
  const sort = SORT_OPTIONS.some((option) => option.value === rawSort)
    ? rawSort
    : "";
  const filters: Array<{ dimensionCode: string; optionId: string }> = [];
  for (const definition of FILTER_DIMENSIONS) {
    const value = firstSelected(selection, definition.key);
    if (!value || value === "全部") continue;
    filters.push({ dimensionCode: definition.key, optionId: value });
  }

  try {
    const data = await apiCall<{
      videos?: unknown;
      pageinfo?: { pages?: unknown };
    }>("/api/v1/app/client/video/categoryList", {
      pageIndex: page,
      pageSize: PAGE_SIZE,
      categoryId,
      filters,
      sort,
      billing: "",
    });
    if (!data) throw new SourceError("NETWORK", "加载目录失败");
    const rawVideos = asArray(data.videos);
    const baseItems = mapCardList(rawVideos).map((card) =>
      summaryFromCard(card),
    );
    const ratings = await queryRatings(baseItems);
    const items = applyRatings(baseItems, ratings);
    const pages = Number(data.pageinfo?.pages);
    const hasNext = Number.isFinite(pages)
      ? page < pages
      : rawVideos.length >= PAGE_SIZE;
    const result: CatalogPage = {
      items,
      next: hasNext ? String(page + 1) : null,
    };
    logInfo("目录加载完成", {
      categoryId,
      sort,
      filters: filters.length,
      page,
      items: items.length,
      next: result.next,
      ms: Date.now() - started,
    });
    return result;
  } catch (error) {
    logWarn("目录加载失败", {
      categoryId,
      page,
      error: errorText(error),
    });
    throw error;
  }
}
