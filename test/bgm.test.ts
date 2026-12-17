import type {
  CatalogPage,
  DanmakuMatch,
  MediaDetail,
  MediaRow,
  PageSpec,
  SearchResult,
} from "@plugscape/sdk";
import {
  createMockHost,
  type MockHost,
  type MockHostOptions,
  type MockRequest,
  type MockResponse,
} from "@plugscape/testing";
import { afterEach, describe, expect, test } from "vitest";
import {
  applyRatings,
  applyRowRatings,
  queryBgmMatches,
  queryRatings,
  ratingSuffix,
  withRatingBadge,
} from "../src/bgm.ts";
import { clearChannelCache } from "../src/channels.ts";
import { config } from "../src/config.ts";
import { BGM_RATING_ENDPOINT, BGM_RATING_USER_AGENT } from "../src/consts.ts";
import { resetDeviceIdentityCache } from "../src/device.ts";
import source from "../src/index.ts";
import { resetRuntimeState } from "../src/session.ts";
import {
  jsonResponse,
  makeRawVideo,
  okData,
  requestPayload,
  TEST_DEVICE_STORAGE,
} from "./helpers.ts";

const hosts: MockHost[] = [];

afterEach(() => {
  for (let index = hosts.length - 1; index >= 0; index -= 1) {
    hosts[index].restore();
  }
  hosts.length = 0;
  clearChannelCache();
  resetRuntimeState();
  resetDeviceIdentityCache();
  config.apiBase = "";
  config.showBgmRating = true;
  config.danmakuSource = "dandanplay";
});

function openHost(
  http: MockHostOptions["http"],
  settings: Record<string, string> = {},
): MockHost {
  resetRuntimeState();
  resetDeviceIdentityCache();
  config.apiBase = "";
  config.showBgmRating = true;
  config.danmakuSource = "dandanplay";
  const host = createMockHost({
    settings: {
      apiBase: "http://jcy.test",
      ...settings,
    },
    storage: TEST_DEVICE_STORAGE,
    http,
  });
  hosts.push(host);
  return host;
}

interface BgmChunk {
  items: Array<{ inputId: string; names: string[] }>;
}

function isBgmRequest(request: MockRequest): boolean {
  return new URL(request.url).host === "bgm.muedsa.com";
}

function bgmChunk(request: MockRequest): BgmChunk {
  const text =
    typeof request.body === "string"
      ? request.body
      : new TextDecoder().decode(request.body ?? new Uint8Array(0));
  return JSON.parse(text) as BgmChunk;
}

interface BgmSpec {
  score?: number;
  name?: string;
  nameCn?: string;
}

function bgmPluginResponse(
  request: MockRequest,
  specs: Readonly<Record<string, BgmSpec>>,
): MockResponse {
  const chunk = bgmChunk(request);
  return jsonResponse({
    results: chunk.items.map((item) => {
      const spec = specs[item.inputId];
      if (!spec) {
        return { inputId: item.inputId, status: "not_found" };
      }
      return {
        inputId: item.inputId,
        status: "matched",
        subject: {
          ...(spec.name ? { name: spec.name } : {}),
          ...(spec.nameCn ? { nameCn: spec.nameCn } : {}),
        },
        rating: spec.score === undefined ? null : { score: spec.score },
      };
    }),
  });
}

describe("BGM 评分批量查询", () => {
  test("使用 BGM 协议头，清理栏目后缀、去重别名并跳过 AI 短剧", async () => {
    let received: BgmChunk | null = null;
    const host = openHost(async (request) => {
      if (!isBgmRequest(request)) return jsonResponse({ code: 404 }, 404);
      received = bgmChunk(request);
      return jsonResponse({
        results: [
          {
            inputId: "a",
            status: "matched",
            subject: { name: "作品 A", nameCn: "中文名 A" },
            rating: { score: 8.46 },
          },
          {
            inputId: "b",
            status: "matched",
            subject: { name: "作品 B" },
            rating: { score: 7.26 },
          },
          { inputId: "c", status: "not_found" },
        ],
      });
    });
    const matches = await queryBgmMatches([
      {
        id: "a",
        title: "作品 A·动态漫",
        aliases: ["别名 A", "作品 A", "作品 A"],
      },
      { id: "b", title: "作品 B·泡面番" },
      { id: "c", title: "短剧 C·AI漫剧" },
    ]);

    expect(received).toEqual({
      items: [
        { inputId: "a", names: ["作品 A", "别名 A"] },
        { inputId: "b", names: ["作品 B"] },
      ],
    });
    expect(matches.get("a")).toEqual({
      score: 8.46,
      nameCn: "中文名 A",
      name: "作品 A",
    });
    expect(matches.get("b")).toEqual({ score: 7.26, name: "作品 B" });
    expect(matches.has("c")).toBe(false);
    const request = host.http.requests[0];
    expect(request.url).toBe(BGM_RATING_ENDPOINT);
    expect(request.method).toBe("POST");
    expect(request.headers["User-Agent"]).toBe(BGM_RATING_USER_AGENT);
    expect(request.headers["Content-Type"]).toContain("application/json");
  });

  test("按 20 条一批查询；关闭显示时不请求，respectSetting=false 仍可作标题匹配", async () => {
    const chunks: BgmChunk[] = [];
    openHost((request) => {
      if (!isBgmRequest(request)) return jsonResponse({ code: 404 }, 404);
      const chunk = bgmChunk(request);
      chunks.push(chunk);
      return jsonResponse({
        results: chunk.items.map((item) => ({
          inputId: item.inputId,
          status: "matched",
          subject: {
            name: `原名-${item.inputId}`,
            nameCn: `中文名-${item.inputId}`,
          },
          rating: { score: 7 },
        })),
      });
    });
    const medias = Array.from({ length: 21 }, (_, index) => ({
      id: `id-${index}`,
      title: `作品-${index}`,
    }));
    const matches = await queryBgmMatches(medias);
    expect(matches.size).toBe(21);
    expect(chunks.map((chunk) => chunk.items.length)).toEqual([20, 1]);

    config.showBgmRating = false;
    const shownOff = await queryBgmMatches(medias.slice(0, 2));
    expect(shownOff.size).toBe(0);
    expect(chunks).toHaveLength(2);

    const forMatching = await queryBgmMatches(medias.slice(0, 2), {
      respectSetting: false,
    });
    expect(forMatching.size).toBe(2);
    expect(forMatching.get("id-0")?.nameCn).toBe("中文名-id-0");
    expect(chunks).toHaveLength(3);
  });

  test("服务端错误或非 JSON 响应不影响调用方，返回已取得的空匹配", async () => {
    const host = openHost((request) => {
      if (!isBgmRequest(request)) return jsonResponse({ code: 404 }, 404);
      return { status: 500, body: "upstream down" };
    });
    await expect(
      queryBgmMatches([{ id: "a", title: "作品 A" }]),
    ).resolves.toEqual(new Map());
    expect(host.http.requests).toHaveLength(1);
  });

  test("评分角标与批量应用 helper 保持 lmm 的 ★ 格式", async () => {
    expect(ratingSuffix(8.46)).toBe("★8.5");
    expect(withRatingBadge(undefined, 8.5)).toBe("★8.5");
    expect(withRatingBadge("更新至1集", 8.5)).toBe("更新至1集 · ★8.5");
    expect(withRatingBadge("更新至1集", undefined)).toBe("更新至1集");

    const items = [
      { id: "a", title: "作品 A" },
      { id: "b", title: "作品 B", badge: "旧标签" },
    ];
    const rated = applyRatings(items, new Map([["a", 8.5]]));
    expect(rated[0].badge).toBe("★8.5");
    expect(rated[1]).toBe(items[1]);
    const rows: MediaRow[] = [{ title: "行", items }];
    expect(
      applyRowRatings(rows, new Map([["b", 7.25]]))[0].items[1].badge,
    ).toBe("旧标签 · ★7.3");
    expect(await queryRatings([])).toEqual(new Map());
  });
});

describe("卡片评分接入", () => {
  test("搜索结果的卡片角标为 BGM 评分，未匹配项保持不变", async () => {
    const chunks: BgmChunk[] = [];
    const host = openHost(
      async (request) => {
        const url = new URL(request.url);
        if (isBgmRequest(request)) {
          chunks.push(bgmChunk(request));
          return bgmPluginResponse(request, {
            s1: { score: 8.4 },
            s2: { score: 7.26 },
          });
        }
        if (url.pathname === "/api/v1/app/client/video/search") {
          await requestPayload(request);
          return okData({
            videos: [
              makeRawVideo(1, { id: "s1", title: "作品 A" }),
              makeRawVideo(2, { id: "s2", title: "作品 B" }),
              makeRawVideo(3, { id: "s3", title: "作品 C" }),
            ],
            pageinfo: { pages: 1 },
          });
        }
        return jsonResponse({ code: 404 }, 404);
      },
      { showBgmRating: "true" },
    );
    const result = await host.call<SearchResult>(source, "search", ["关键词"]);
    expect(result.items.map((item) => item.badge)).toEqual([
      "★8.4",
      "★7.3",
      undefined,
    ]);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].items.map((item) => item.inputId)).toEqual([
      "s1",
      "s2",
      "s3",
    ]);
  });

  test("首页模块和轮播行都会给卡片写入 BGM 评分角标", async () => {
    const host = openHost(
      async (request) => {
        const url = new URL(request.url);
        if (isBgmRequest(request)) {
          return bgmPluginResponse(request, {
            h1: { score: 9.1 },
            h2: { score: 8.0 },
          });
        }
        if (url.pathname === "/api/v1/app/client/video/modules") {
          await requestPayload(request);
          return okData({
            list: [
              {
                name: "热播榜",
                items: [makeRawVideo(10, { id: "h1", title: "作品 H1" })],
              },
            ],
          });
        }
        if (url.pathname === "/api/v1/app/client/banner/list") {
          await requestPayload(request);
          return okData({
            banners: [
              {
                linkType: 1,
                linkId: "h2",
                imageUrl: "https://img.example.com/h2.jpg",
                title: "作品 H2",
              },
            ],
          });
        }
        return jsonResponse({ code: 404 }, 404);
      },
      { showBgmRating: "true" },
    );
    const { rows } = await host.call<{ rows: MediaRow[] }>(source, "home");
    expect(rows.map((row) => row.id)).toEqual(["home-1", "hero"]);
    expect(rows[0].items[0].badge).toBe("★9.1");
    expect(rows[1].items[0].badge).toBe("★8.0");
  });

  test("筛选目录卡片同样写入 BGM 评分角标", async () => {
    const host = openHost(async (request) => {
      const url = new URL(request.url);
      if (isBgmRequest(request)) {
        return bgmPluginResponse(request, { "cat-1": { score: 8.7 } });
      }
      if (url.pathname === "/api/v1/app/client/type/listActive") {
        return okData({ types: [] });
      }
      if (url.pathname === "/api/v1/app/client/filter/dimensions") {
        return okData({ dimensions: [] });
      }
      if (url.pathname === "/api/v1/app/client/video/categoryList") {
        return okData({
          videos: [makeRawVideo(30, { id: "cat-1", title: "目录作品" })],
          pageinfo: { pages: 1 },
        });
      }
      return jsonResponse({ code: 404 }, 404);
    });
    const page = await host.call<CatalogPage>(source, "catalog", [
      { category: [""], sort: [""] },
    ]);
    expect(page.items[0].badge).toBe("★8.7");
  });

  test("showBgmRating=false 时列表不请求 BGM，也不改写角标", async () => {
    let bgmRequests = 0;
    const host = openHost(
      async (request) => {
        const url = new URL(request.url);
        if (isBgmRequest(request)) {
          bgmRequests += 1;
          return bgmPluginResponse(request, { s1: { score: 8.4 } });
        }
        if (url.pathname === "/api/v1/app/client/video/search") {
          await requestPayload(request);
          return okData({
            videos: [makeRawVideo(1, { id: "s1", title: "作品 A" })],
            pageinfo: { pages: 1 },
          });
        }
        return jsonResponse({ code: 404 }, 404);
      },
      { showBgmRating: "false" },
    );
    const result = await host.call<SearchResult>(source, "search", ["关键词"]);
    expect(result.items[0].badge).toBeUndefined();
    expect(bgmRequests).toBe(0);
  });

  test("追番日历页面的媒体卡片角标也写入 BGM 评分", async () => {
    const host = openHost(async (request) => {
      const url = new URL(request.url);
      if (isBgmRequest(request)) {
        return bgmPluginResponse(request, { "cal-1": { score: 8.36 } });
      }
      if (url.pathname === "/api/v1/app/client/schedule/calendar") {
        await requestPayload(request);
        return okData({
          success: true,
          message: "获取追剧日历成功",
          data: [
            {
              updateTime: "12:00",
              videoCalendarData: [
                makeRawVideo(90, {
                  id: "cal-1",
                  title: "日历作品",
                  episodeNum: "更新至第5集",
                  updateDesc: "5|周四12:00更",
                }),
              ],
            },
          ],
          pageinfo: { pages: 1 },
        });
      }
      return jsonResponse({ code: 404 }, 404);
    });
    const page = await host.call<PageSpec>(source, "getPage", [
      "calendar",
      { weekday: "4" },
    ]);
    const block = page.blocks?.[0];
    if (block?.type !== "media") throw new Error("calendar block is not media");
    expect(block.items[0].badge).toBe("★8.4");
    expect(block.items[0].subtitle).toContain("12:00 更新");
  });
});

const DETAIL_VIDEO = makeRawVideo(77, {
  id: "d1",
  title: "作品 D",
  videoName: "作品 D",
  alias: "aliasD",
  subTitle: "",
  score: 8.9,
  updateSchedule: "12|周四20:00更",
  updateDesc: "",
  categoryId: "cat-d",
  categoryName: "日漫",
  tags: "奇幻,冒险",
  types: "奇幻,冒险",
  actors: "声优D",
  director: "导演D",
  player: [
    { playerCode: "mp4", playerName: "线路 A" },
    { playerCode: "hd", playerName: "高清" },
  ],
});
const DETAIL_EPISODES = [
  { code: "mp4", episodeNum: 2, displayName: "第2集", episodeName: "2" },
  { code: "mp4", episodeNum: 1, displayName: "第1集", episodeName: "1" },
  { code: "hd", episodeNum: 1, displayName: "高清第1集", episodeName: "1" },
];
const DETAIL_RELATED = [
  makeRawVideo(78, { id: "r1", title: "相关一" }),
  makeRawVideo(79, { id: "r2", title: "相关二" }),
];

const DETAIL_BGM = {
  d1: {
    score: 7.8,
    name: "BGM原名D",
    nameCn: "BGM中文名D",
  },
  r1: { score: 6.1 },
  r2: { score: 8.9 },
};

function detailHandler(
  bgmChunks: BgmChunk[],
  options: { bgm?: boolean } = {},
): MockHostOptions["http"] {
  return async (request) => {
    const url = new URL(request.url);
    if (isBgmRequest(request)) {
      if (options.bgm === false) {
        return jsonResponse({ code: 500 }, 500);
      }
      const chunk = bgmChunk(request);
      bgmChunks.push(chunk);
      return bgmPluginResponse(request, DETAIL_BGM);
    }
    if (url.pathname === "/api/v1/app/client/video/detail") {
      await requestPayload(request);
      return okData({ video: DETAIL_VIDEO });
    }
    if (url.pathname === "/api/v1/app/client/resolve/episodes") {
      await requestPayload(request);
      return okData({ episodes: DETAIL_EPISODES });
    }
    if (url.pathname === "/api/v1/app/client/home/recommend") {
      await requestPayload(request);
      return okData({ guessYouLike: { videos: DETAIL_RELATED } });
    }
    return jsonResponse({ code: 404 }, 404);
  };
}

function dandanplayMatchOf(detail: MediaDetail): DanmakuMatch {
  const episode = detail.playSources?.[0]?.episodes[0];
  if (episode?.danmaku?.type !== "dandanplay" || !episode.danmaku.match) {
    throw new Error("expected dandanplay descriptor");
  }
  return episode.danmaku.match;
}

describe("详情 BGM 与弹弹play 标题匹配", () => {
  test("优先使用 BGM 的 nameCn 作为标题，原标题/别名/BGM name 作回退；详情与推荐显示 ★ 评分", async () => {
    const bgmChunks: BgmChunk[] = [];
    const host = openHost(detailHandler(bgmChunks), {
      showBgmRating: "true",
      danmakuSource: "dandanplay",
    });
    const detail = await host.call<MediaDetail>(source, "getDetail", ["d1"]);
    const match = dandanplayMatchOf(detail);
    expect(match).toMatchObject({
      title: "BGM中文名D",
      episode: 1,
      db: "anime",
    });
    expect(match.aliases).toEqual(
      expect.arrayContaining(["作品 D", "aliasD", "BGM原名D"]),
    );
    expect(match.aliases).not.toContain("BGM中文名D");
    expect(detail.playSources?.[0]?.episodes[1].danmaku).toMatchObject({
      type: "dandanplay",
      match: { title: "BGM中文名D", episode: 2 },
    });
    expect(detail.playSources?.[1]?.episodes[0].danmaku).toMatchObject({
      type: "dandanplay",
      match: { title: "BGM中文名D", episode: 1 },
    });
    expect(detail.status).toBe("更新至12集 | ★7.8");
    expect(detail.rows?.[0]?.items.map((item) => item.badge)).toEqual([
      "★6.1",
      "★8.9",
    ]);
    expect(detail.danmaku).toBeUndefined();

    const detailQuery = bgmChunks
      .flatMap((chunk) => chunk.items)
      .find((item) => item.inputId === "d1");
    expect(detailQuery?.names).toEqual(
      expect.arrayContaining(["作品 D", "aliasD"]),
    );
  });

  test("关闭评分显示仍为标题匹配查询 BGM，但不显示 ★ 且回退站点评分", async () => {
    const bgmChunks: BgmChunk[] = [];
    const host = openHost(detailHandler(bgmChunks), {
      showBgmRating: "false",
      danmakuSource: "dandanplay",
    });
    const detail = await host.call<MediaDetail>(source, "getDetail", ["d1"]);
    expect(dandanplayMatchOf(detail).title).toBe("BGM中文名D");
    expect(detail.status).toBe("更新至12集 | 评分 8.9");
    expect(
      detail.rows?.[0]?.items.every((item) => item.badge === undefined),
    ).toBe(true);
    expect(bgmChunks.length).toBe(1);
  });

  test("danmakuSource=source 时保留自定义静态弹幕，不发 BGM 查询，剧集不带 dandanplay 描述", async () => {
    const bgmChunks: BgmChunk[] = [];
    const host = openHost(detailHandler(bgmChunks), {
      showBgmRating: "false",
      danmakuSource: "source",
    });
    const detail = await host.call<MediaDetail>(source, "getDetail", ["d1"]);
    expect(detail.danmaku).toEqual({ type: "custom", static: true });
    expect(
      detail.playSources?.every((line) =>
        line.episodes.every((episode) => episode.danmaku === undefined),
      ),
    ).toBe(true);
    expect(detail.status).toBe("更新至12集 | 评分 8.9");
    expect(detail.rows?.[0]?.items[0].badge).toBeUndefined();
    expect(host.http.requests.filter(isBgmRequest)).toHaveLength(0);
    expect(bgmChunks).toHaveLength(0);
  });

  test("BGM 查询失败不影响详情，回退站点标题/评分且仍可播放", async () => {
    const host = openHost(detailHandler([], { bgm: false }), {
      showBgmRating: "true",
      danmakuSource: "dandanplay",
    });
    const detail = await host.call<MediaDetail>(source, "getDetail", ["d1"]);
    const match = dandanplayMatchOf(detail);
    expect(match.title).toBe("作品 D");
    expect(match.episode).toBe(1);
    expect(match.aliases).toEqual(expect.arrayContaining(["aliasD"]));
    expect(detail.status).toBe("更新至12集 | 评分 8.9");
    expect(detail.playSources?.length).toBe(2);
  });
});
