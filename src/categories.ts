import type { CatalogOption } from "@plugscape/sdk";
import { apiCall } from "./api.ts";
import { readCache, writeCache } from "./cache.ts";
import {
  ADULT_RE,
  CATEGORIES_CACHE_TTL_SECONDS,
  DEFAULT_CAT_MAP,
  KV_CATS,
  NON_ANIME_CAT_RE,
  SORT_OPTIONS,
} from "./consts.ts";
import { asArray, asRecord, text, trim } from "./util.ts";

export interface CategoryFilter {
  /** 传给 categoryList 的 filters[].dimensionCode。 */
  key: string;
  name: string;
  options: CatalogOption[];
}

export interface CategoryData {
  key: string;
  title: string;
  filters?: CategoryFilter[];
}

interface RawType {
  id?: unknown;
  name?: unknown;
  extendArea?: unknown;
}

interface RawDimension {
  code?: unknown;
  canonicalCode?: unknown;
  name?: unknown;
  options?: unknown;
}

interface RawDimensionOption {
  id?: unknown;
  name?: unknown;
}

const SORT_FILTER: CategoryFilter = {
  key: "sort",
  name: "排序",
  options: SORT_OPTIONS.map((option) => ({
    label: option.label,
    value: option.value,
  })),
};

/** 把 filter/dimensions 的一个维度按源规则转换成筛选项，过滤成人词条与允许范围。 */
export function buildFilterGroup(
  dimension: RawDimension | null,
  allowedNames?: readonly string[],
): CategoryFilter | null {
  if (!dimension || !Array.isArray(dimension.options)) return null;
  const options: CatalogOption[] = [{ label: "全部", value: "" }];
  for (const raw of dimension.options) {
    const option = asRecord(raw) as RawDimensionOption;
    const name = trim(option.name);
    const id = trim(option.id);
    if (!name || !id || ADULT_RE.test(name)) continue;
    if (
      allowedNames &&
      allowedNames.length > 0 &&
      !allowedNames.includes(name)
    ) {
      continue;
    }
    options.push({ label: name, value: id });
  }
  if (options.length <= 1) return null;
  return {
    key: trim(dimension.code || dimension.canonicalCode || ""),
    name: trim(dimension.name || ""),
    options,
  };
}

function fallbackCategories(): CategoryData[] {
  const seen = new Set<string>();
  const result: CategoryData[] = [{ key: "", title: "推荐" }];
  for (const [title, key] of Object.entries(DEFAULT_CAT_MAP)) {
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      key,
      title,
      filters: [SORT_FILTER],
    });
  }
  return result;
}

/**
 * 拉取 type/listActive 与 filter/dimensions，生成「推荐」+ 各动漫分类及其筛选组。
 * 成功结果缓存 6 小时；接口失败时返回内置分类（仅带排序）。
 */
export async function loadCategories(): Promise<CategoryData[]> {
  const cached = await readCache<CategoryData[]>(KV_CATS);
  if (Array.isArray(cached) && cached.length > 1) return cached;

  const typeResponse = await apiCall<{ types?: unknown }>(
    "/api/v1/app/client/type/listActive",
    { pageIndex: 1, pageSize: 100 },
  );
  const dimensionResponse = await apiCall<{ dimensions?: unknown }>(
    "/api/v1/app/client/filter/dimensions",
    {},
  );
  if (!typeResponse || !dimensionResponse) {
    return fallbackCategories();
  }

  const types = asArray(typeResponse.types) as RawType[];
  const dimensions = asArray(dimensionResponse.dimensions) as RawDimension[];
  const dimensionByCode = new Map<string, RawDimension>();
  for (const raw of dimensions) {
    const dimension = asRecord(raw) as RawDimension;
    const code = trim(dimension.code);
    if (code) dimensionByCode.set(code, dimension);
  }

  const result: CategoryData[] = [{ key: "", title: "推荐" }];
  const seenKeys = new Set<string>();
  for (const rawType of types) {
    const typeValue = asRecord(rawType) as RawType;
    const id = trim(typeValue.id);
    const name = trim(typeValue.name);
    if (!id || !name || seenKeys.has(id)) continue;
    if (NON_ANIME_CAT_RE.test(name) || ADULT_RE.test(name)) continue;
    seenKeys.add(id);

    const filters: CategoryFilter[] = [SORT_FILTER];
    const styleGroup = buildFilterGroup(
      dimensionByCode.get("extend_class") ?? null,
    );
    if (styleGroup) filters.push(styleGroup);

    const allowedAreas = trim(typeValue.extendArea)
      .split(",")
      .map((value) => trim(value))
      .filter(Boolean);
    const areaGroup = buildFilterGroup(
      dimensionByCode.get("area") ?? null,
      allowedAreas.length > 0 ? allowedAreas : undefined,
    );
    if (areaGroup && areaGroup.options.length > 2) filters.push(areaGroup);

    const yearGroup = buildFilterGroup(dimensionByCode.get("year") ?? null);
    if (yearGroup) filters.push(yearGroup);

    result.push({ key: id, title: name, filters });
  }

  if (result.length <= 1) return fallbackCategories();
  await writeCache(KV_CATS, result, CATEGORIES_CACHE_TTL_SECONDS);
  return result;
}

/** 把分类名、雪花 ID 或 DEFAULT_CAT_MAP 中的别名解析成 categoryId。 */
export function resolveCategoryId(
  input: unknown,
  categories: readonly CategoryData[] = [],
): string {
  const value = trim(input);
  if (!value) return "";
  if (/^\d{15,20}$/.test(value)) return value;
  const byList = categories.find(
    (category) =>
      category.key && (category.key === value || category.title === value),
  );
  if (byList) return byList.key;
  const mapped = DEFAULT_CAT_MAP[value];
  return mapped ? text(mapped) : value;
}

/** 合并所有分类的同名筛选维度（排除空值与重复值）。 */
export function unionFilterOptions(
  categories: readonly CategoryData[],
  key: string,
): { title: string; options: CatalogOption[] } | null {
  const seen = new Set<string>([""]);
  const options: CatalogOption[] = [{ label: "全部", value: "" }];
  let title = "";
  for (const category of categories) {
    const filter = category.filters?.find((item) => item.key === key);
    if (!filter) continue;
    if (!title) title = filter.name || key;
    for (const option of filter.options) {
      if (!option.value || seen.has(option.value)) continue;
      seen.add(option.value);
      options.push({ label: option.label, value: option.value });
    }
  }
  if (options.length <= 1) return null;
  return { title: title || key, options };
}

export function sortFilterOptions(): CatalogOption[] {
  return SORT_OPTIONS.map((option) => ({
    label: option.label,
    value: option.value,
  }));
}
