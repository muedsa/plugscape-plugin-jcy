/** 囧次元 1.0.0（MagicSDK V3）协议与站点常量。 */

export const APP_ID = "316890437103771648";
export const ADDR_APP_ID = "2090640174649008128";
export const ADDR_NODES = [
  "http://101.32.65.111:8080",
  "http://43.162.221.241:8080",
  "http://43.162.187.126:8080",
] as const;

/** 动态寻址服务不可用时的默认业务主机；可通过设置项 apiBase 整体覆盖。 */
export const DEFAULT_HOSTS = [
  "https://qbfbf.zshtys888.com",
  "https://rgxbm.xiaoxiangkj.com",
  "http://1.14.219.185:7090",
] as const;

export const BOOT_ROOT_KEY_HEX =
  "1b42b73cb747d2d12edefd868a7b9347d48d96d875515bd2b56b3f040386bb14";
export const BOOT_SV = 1;
export const BOOTSTRAP_SLOT_SECONDS = 2_592_000;
export const WIRE_MASK_SLOT_SECONDS = 3600;
export const DEFAULT_MASTER_SECRET = "cfa4effb3e5f5a53def03756dd9fa063";
export const DEFAULT_SIGN_SECRET = "4305bcdd0babff8ae919dccdf4a6ce8a";
export const UA_API = "okhttp/4.12.0";
export const API_TIMEOUT_MS = 15_000;
export const RESOLVE_TIMEOUT_MS = 6_000;
export const BOOTSTRAP_TIMEOUT_MS = 8_000;

export const KV_DID = "jcy.v1.did";
export const KV_HOSTS = "jcy.v1.hosts";
export const KV_BOOT = "jcy.v1.boot";
export const KV_CATS = "jcy.v1.cats";

export const HOSTS_CACHE_TTL_SECONDS = 6 * 3600;
export const BOOTSTRAP_CACHE_TTL_SECONDS = 12 * 3600;
export const CATEGORIES_CACHE_TTL_SECONDS = 6 * 3600;

export const PAGE_SIZE = 20;
export const POSTER_ASPECT = 3 / 4;
export const BANNER_ASPECT = 16 / 9;
export const DEFAULT_CATEGORY_ID = "316918479042117632";

export const DEFAULT_CAT_MAP: Readonly<Record<string, string>> = {
  日漫: "316918479042117632",
  日本动漫: "316918479042117632",
  國漫: "316918479834841088",
  国漫: "316918479834841088",
  国产动漫: "316918479834841088",
  韓國動漫: "316918481483202560",
  韩国动漫: "316918481483202560",
  韓漫: "316918481483202560",
  動漫電影: "316918480950525952",
  动漫电影: "316918480950525952",
  劇场版: "316918480950525952",
  剧场版: "316918480950525952",
  歐美動漫: "316918481835524097",
  欧美动漫: "316918481835524097",
  動態漫: "375846160431325184",
  动态漫: "375846160431325184",
  其他動漫: "316918480480763904",
  其他动漫: "316918480480763904",
};

/** 仅返回动漫内容：频道名命中非动漫/成人词条时过滤。 */
export const ADULT_RE =
  /伦理|福利|写真|三级|里番|无码|有码|成人|情色|色情|18禁|H漫/;
export const NON_ANIME_CAT_RE =
  /电影解说|真人短剧|短剧|电视剧|综艺|纪录片|体育|直播|午夜|伦理|福利/;

/** 源脚本里的排序筛选项（value 会被原样传给 categoryList 的 sort）。 */
export const SORT_OPTIONS = [
  { label: "综合", value: "" },
  { label: "最热", value: "hottest" },
  { label: "最新", value: "newest" },
  { label: "高分", value: "top_rated" },
  { label: "热议", value: "most_discussed" },
] as const;

export const QUALITY_VALUES = ["", "4k", "1080p", "720p", "480p"] as const;

/** BGM 评分批量查询，与 lmm 插件共用同一服务；使用插件标识 UA。 */
export const BGM_RATING_ENDPOINT =
  "https://bgm.muedsa.com/api/v1/ratings/batch";
export const BGM_RATING_USER_AGENT =
  "muedsa/plugscape-plugin-jcy (https://github.com/muedsa/plugscape-plugin-jcy)";
export const BGM_TIMEOUT_MS = 10_000;
export const BGM_BATCH_SIZE = 20;
