import { createHash } from "node:crypto";
import type {
  CatalogConfig,
  CatalogPage,
  ChannelContent,
  DanmakuComment,
  Episode,
  MediaDetail,
  MediaRow,
  PlaybackDescriptor,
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
import { clearChannelCache } from "../src/channels.ts";
import { config } from "../src/config.ts";
import { APP_ID, DEFAULT_SIGN_SECRET, KV_DID } from "../src/consts.ts";
import { resetDeviceIdentityCache } from "../src/device.ts";
import source from "../src/index.ts";
import { resetRuntimeState } from "../src/session.ts";
import {
  bytesResponse,
  deviceSecretFor,
  jsonResponse,
  makeEncryptedResponse,
  makeRawVideo,
  okData,
  requestPayload,
  TEST_DEVICE_ID,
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
});

function openHost(options: MockHostOptions = {}): MockHost {
  clearChannelCache();
  resetRuntimeState();
  resetDeviceIdentityCache();
  config.apiBase = "";
  const host = createMockHost({
    ...options,
    settings: {
      apiBase: "http://jcy.test",
      showBgmRating: "false",
      danmakuSource: "source",
      ...(options.settings ?? {}),
    },
    storage: options.storage ?? TEST_DEVICE_STORAGE,
  });
  hosts.push(host);
  return host;
}

function md5(value: string): string {
  return createHash("md5").update(value, "utf8").digest("hex");
}

function requestUrl(request: MockRequest): URL {
  return new URL(request.url);
}

describe("V3 请求与响应通道", () => {
  test("业务请求使用 V3 封包、设备头与 MD5 签名，设备号落库", async () => {
    const host = openHost({
      http: async (request) => {
        const url = requestUrl(request);
        if (url.pathname === "/api/v1/app/client/type/listActive") {
          return okData({ types: [] });
        }
        if (url.pathname === "/api/v1/app/client/filter/dimensions") {
          return okData({ dimensions: [] });
        }
        return jsonResponse({ code: 404 }, 404);
      },
    });

    await host.call(source, "catalogConfig");
    expect(host.http.requests).toHaveLength(2);
    const request = host.http.requests[0];
    const url = requestUrl(request);
    expect(`${url.origin}${url.pathname}`).toBe(
      "http://jcy.test/api/v1/app/client/type/listActive",
    );
    expect(request.method).toBe("POST");
    const headers = request.headers;
    expect(headers["User-Agent"]).toBe("okhttp/4.12.0");
    expect(headers["Content-Type"]).toBe("application/octet-stream");
    expect(headers.Accept).toBe("application/json");
    expect(headers["X-App-Id"]).toBe(APP_ID);
    expect(headers["X-Platform"]).toBe("android");
    expect(headers["X-Device-Id"]).toBe(TEST_DEVICE_ID);
    expect(headers["X-Timestamp"]).toMatch(/^\d{13}$/);
    expect(headers["X-Nonce"]).toMatch(/^[0-9a-f]{32}$/);
    expect(headers["X-Signature"]).toBe(
      md5(
        `${headers["X-Timestamp"]}${headers["X-Nonce"]}${APP_ID}${DEFAULT_SIGN_SECRET}`,
      ),
    );

    expect(request.body).toBeInstanceOf(Uint8Array);
    const body = request.body as Uint8Array;
    expect(body[0]).toBe(3);
    const payload = await requestPayload(request);
    expect(payload).toEqual({ pageIndex: 1, pageSize: 100 });
    expect(host.storage.snapshot()[KV_DID]).toBe(TEST_DEVICE_ID);
  });

  test("没有设备号时生成 android-16hex 并持久化，后续请求复用", async () => {
    const host = openHost({
      storage: {},
      http: (request) => {
        const url = requestUrl(request);
        if (url.pathname === "/api/v1/app/client/type/listActive") {
          return okData({ types: [] });
        }
        if (url.pathname === "/api/v1/app/client/filter/dimensions") {
          return okData({ dimensions: [] });
        }
        if (url.pathname === "/api/v1/app/client/video/search") {
          return okData({ videos: [], pageinfo: { pages: 0 } });
        }
        return jsonResponse({ code: 404 }, 404);
      },
    });
    await host.call(source, "catalogConfig");
    const stored = host.storage.snapshot()[KV_DID];
    expect(stored).toMatch(/^android-[0-9a-f]{16}$/);
    expect(host.http.requests[0].headers["X-Device-Id"]).toBe(stored);
    const first = host.http.requests[0].headers["X-Device-Id"];
    await host.call(source, "search", ["测试"]);
    expect(host.http.requests[2].headers["X-Device-Id"]).toBe(first);
    expect(host.storage.snapshot()[KV_DID]).toBe(first);
  });

  test("识别 x-encrypted / 0x03 响应并用设备密钥解密", async () => {
    const secret = deviceSecretFor();
    const host = openHost({
      http: async (request) => {
        const url = requestUrl(request);
        if (url.pathname !== "/api/v1/app/client/video/search") {
          return jsonResponse({ code: 404 }, 404);
        }
        const body = await makeEncryptedResponse(
          {
            code: 200,
            success: true,
            data: {
              videos: [makeRawVideo(7, { id: "enc-7" })],
              pageinfo: { pages: 1 },
            },
          },
          secret,
        );
        return bytesResponse(body, { "X-Encrypted": "1" });
      },
    });
    const result = await host.call<SearchResult>(source, "search", ["加密"]);
    expect(result.items).toHaveLength(1);
    expect(result.items[0].id).toBe("enc-7");
    expect(result.hasMore).toBe(false);
  });
});

describe("首页与订阅渠道", () => {
  function homeHandler(request: MockRequest): MockResponse {
    const url = requestUrl(request);
    if (url.pathname === "/api/v1/app/client/video/modules") {
      return okData({
        list: [
          {
            name: "热播榜",
            items: [
              makeRawVideo(1),
              makeRawVideo(2, { title: "成人动画" }),
              makeRawVideo(3, {
                id: "video-3",
                title: "作品三",
                coverUrl: "",
                posterUrl: "https://poster.example.com/3.jpg",
              }),
            ],
          },
          { name: "追更榜", items: [makeRawVideo(4)] },
          { name: "新片榜", items: [makeRawVideo(5)] },
          { name: "囧囧推荐", items: [makeRawVideo(6)] },
          { name: "猜你喜欢", items: [makeRawVideo(7)] },
          { name: "空板块", items: [] },
        ],
      });
    }
    if (url.pathname === "/api/v1/app/client/banner/list") {
      return okData({
        banners: [
          { linkType: 2, linkId: "ignore-1", imageUrl: "x", title: "非视频" },
          { linkType: 1, linkId: "ignore-2", imageUrl: "x", title: "1" },
          {
            linkType: 1,
            linkId: "hero-1",
            imageUrl: "https://img.example.com/hero-1.jpg",
            title: "横幅一",
          },
          {
            linkType: 1,
            linkId: "hero-1",
            imageUrl: "https://img.example.com/hero-1-dup.jpg",
            title: "重复横幅",
          },
          {
            linkType: 1,
            linkId: "ignore-3",
            imageUrl: "https://img.example.com/adult.jpg",
            title: "福利",
          },
          {
            linkType: 1,
            linkId: "hero-2",
            imageUrl: "https://img.example.com/hero-2.jpg",
            title: "横幅二",
          },
        ],
      });
    }
    return jsonResponse({ code: 404 }, 404);
  }

  test("首页映射五个模块与轮播，过滤成人/占位条目并保持固定行 id", async () => {
    const host = openHost({ http: homeHandler });
    const { rows } = await host.call<{ rows: MediaRow[] }>(source, "home");
    expect(rows.map((row) => row.id)).toEqual([
      "home-1",
      "home-2",
      "home-3",
      "home-4",
      "home-5",
      "hero",
    ]);
    expect(rows.map((row) => row.title)).toEqual([
      "热播榜",
      "追更榜",
      "新片榜",
      "囧囧推荐",
      "猜你喜欢",
      "精选推荐",
    ]);
    expect(rows[0].items.map((item) => item.id)).toEqual([
      "video-1",
      "video-3",
    ]);
    expect(rows[0].items[0]).toMatchObject({
      id: "video-1",
      title: "作品1",
      subtitle: "更新至12集 · 日漫 · 2025",
      cover: {
        url: "https://img.example.com/1.jpg",
        aspect: 3 / 4,
      },
    });
    expect(rows[0].items[1].cover?.url).toBe(
      "https://poster.example.com/3.jpg",
    );
    const hero = rows[5];
    expect(hero.layout).toBe("wide");
    expect(hero.aspect).toBe(16 / 9);
    expect(hero.items.map((item) => item.id)).toEqual(["hero-1", "hero-2"]);
    expect(hero.items[0].cover?.aspect).toBe(16 / 9);
    expect(host.http.requests).toHaveLength(2);
    const modulesPayload = await requestPayload(host.http.requests[0]);
    expect(modulesPayload).toEqual({
      categoryId: "0",
      pageIndex: 1,
      pageSize: 12,
    });
    const bannerPayload = await requestPayload(host.http.requests[1]);
    expect(bannerPayload).toEqual({ categoryId: "0" });
  });

  test("订阅渠道复用首页缓存，未知渠道 NOT_FOUND，缺失行返回空列表", async () => {
    const host = openHost({ http: homeHandler });
    const channel = await host.call<ChannelContent>(source, "getChannel", [
      "home-2",
    ]);
    expect(channel.items.map((item) => item.id)).toEqual(["video-4"]);
    expect(channel.layout).toBe("poster");
    expect(channel.aspect).toBe(3 / 4);
    expect(host.http.requests).toHaveLength(2);

    const hero = await host.call<ChannelContent>(source, "getChannel", [
      "hero",
    ]);
    expect(hero.items.map((item) => item.id)).toEqual(["hero-1", "hero-2"]);
    expect(hero.layout).toBe("wide");
    expect(hero.aspect).toBe(16 / 9);
    expect(host.http.requests).toHaveLength(2);

    await expect(
      host.call(source, "getChannel", ["does-not-exist"]),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(host.http.requests).toHaveLength(2);
  });
});

describe("搜索与动态目录", () => {
  function catalogInfraHandler(
    request: MockRequest,
  ): MockResponse | Promise<MockResponse> {
    const url = requestUrl(request);
    if (url.pathname === "/api/v1/app/client/type/listActive") {
      return okData({
        types: [
          { id: "c1", name: "日漫", extendArea: "日本,欧美" },
          { id: "c2", name: "國漫", extendArea: "大陆" },
          { id: "bad", name: "福利视频" },
          { id: "c3", name: "動漫電影", extendArea: "日本,大陆" },
        ],
      });
    }
    if (url.pathname === "/api/v1/app/client/filter/dimensions") {
      return okData({
        dimensions: [
          {
            code: "extend_class",
            name: "风格",
            options: [
              { id: "g1", name: "热血" },
              { id: "g2", name: "搞笑" },
              { id: "g3", name: "福利" },
            ],
          },
          {
            code: "area",
            name: "地区",
            options: [
              { id: "a1", name: "日本" },
              { id: "a2", name: "大陆" },
              { id: "a3", name: "欧美" },
              { id: "a4", name: "韩国" },
              { id: "a5", name: "其他" },
            ],
          },
          {
            code: "year",
            name: "年份",
            options: [
              { id: "y1", name: "2026" },
              { id: "y2", name: "2025" },
            ],
          },
        ],
      });
    }
    if (url.pathname === "/api/v1/app/client/video/categoryList") {
      return requestPayload(request).then((payload) => {
        const page = Number(payload.pageIndex);
        const items =
          page === 2
            ? [makeRawVideo(20), makeRawVideo(21)]
            : [makeRawVideo(10)];
        return okData({ videos: items, pageinfo: { pages: 3, total: 5 } });
      });
    }
    return jsonResponse({ code: 404 }, 404);
  }

  test("搜索始终走 /video/search，分页 hasMore 取 pageinfo.pages，空关键词不发请求", async () => {
    const host = openHost({
      http: async (request) => {
        const url = requestUrl(request);
        if (url.pathname !== "/api/v1/app/client/video/search") {
          return jsonResponse({ code: 404 }, 404);
        }
        const payload = await requestPayload(request);
        const page = Number(payload.pageIndex);
        return okData({
          videos: [makeRawVideo(page === 1 ? 11 : 12)],
          pageinfo: { pages: 3, pageIndex: page },
        });
      },
    });

    const first = await host.call<SearchResult>(source, "search", ["仙逆"]);
    expect(first.items[0].id).toBe("video-11");
    expect(first.hasMore).toBe(true);
    expect(first.title).toBe("搜索结果");
    expect(first.layout).toBe("poster");
    expect(await requestPayload(host.http.requests[0])).toEqual({
      keyword: "仙逆",
      pageIndex: 1,
      pageSize: 20,
    });

    const third = await host.call<SearchResult>(source, "search", [
      "1",
      { page: 3 },
    ]);
    expect(third.hasMore).toBe(false);
    expect(await requestPayload(host.http.requests[1])).toEqual({
      keyword: "1",
      pageIndex: 3,
      pageSize: 20,
    });
    const count = host.http.requests.length;
    const empty = await host.call<SearchResult>(source, "search", ["   "]);
    expect(empty.items).toEqual([]);
    expect(empty.hasMore).toBe(false);
    expect(host.http.requests.length).toBe(count);
  });

  test("catalogConfig 取分类与维度并合并筛选；catalog 转成 categoryList 的 filters", async () => {
    const host = openHost({ http: catalogInfraHandler });
    const configResult = await host.call<CatalogConfig>(
      source,
      "catalogConfig",
    );
    expect(configResult.groups.map((group) => group.key)).toEqual([
      "category",
      "sort",
      "extend_class",
      "area",
      "year",
    ]);
    const groups = new Map(
      configResult.groups.map((group) => [group.key, group]),
    );
    expect(groups.get("category")?.options).toEqual([
      { label: "推荐", value: "", selected: true },
      { label: "日漫", value: "c1" },
      { label: "國漫", value: "c2" },
      { label: "動漫電影", value: "c3" },
    ]);
    expect(groups.get("sort")?.options).toEqual([
      { label: "综合", value: "", selected: true },
      { label: "最热", value: "hottest" },
      { label: "最新", value: "newest" },
      { label: "高分", value: "top_rated" },
      { label: "热议", value: "most_discussed" },
    ]);
    expect(groups.get("extend_class")?.options).toEqual([
      { label: "全部", value: "", selected: true },
      { label: "热血", value: "g1" },
      { label: "搞笑", value: "g2" },
    ]);
    expect(groups.get("area")?.options.map((option) => option.label)).toEqual([
      "全部",
      "日本",
      "欧美",
      "大陆",
    ]);
    expect(groups.get("year")?.options.map((option) => option.label)).toEqual([
      "全部",
      "2026",
      "2025",
    ]);
    const afterConfig = host.http.requests.length;
    expect(afterConfig).toBe(2);

    const page = await host.call<CatalogPage>(source, "catalog", [
      {
        category: ["c1"],
        sort: ["hottest"],
        extend_class: ["g1"],
        year: ["y2"],
        area: ["全部"],
      },
    ]);
    expect(page.items[0].id).toBe("video-10");
    expect(page.next).toBe("2");
    expect(await requestPayload(host.http.requests[2])).toEqual({
      pageIndex: 1,
      pageSize: 20,
      categoryId: "c1",
      filters: [
        { dimensionCode: "extend_class", optionId: "g1" },
        { dimensionCode: "year", optionId: "y2" },
      ],
      sort: "hottest",
      billing: "",
    });

    const second = await host.call<CatalogPage>(source, "catalog", [
      { category: [""], sort: [""] },
      "2",
    ]);
    expect(second.items).toHaveLength(2);
    expect(second.next).toBe("3");
    expect(await requestPayload(host.http.requests[3])).toEqual({
      pageIndex: 2,
      pageSize: 20,
      categoryId: "",
      filters: [],
      sort: "",
      billing: "",
    });
    expect(host.http.requests).toHaveLength(4);
  });
});

describe("详情与剧集", () => {
  const video = makeRawVideo(123, {
    id: "123",
    title: "仙逆",
    categoryName: "國漫",
    categoryId: "cat-x",
    tags: "战斗,奇幻",
    types: "战斗,奇幻",
    area: "大陆",
    year: 2023,
    updateSchedule: "171|周日18:00更",
    score: 8.5,
    actors: "声优A",
    director: "导演B",
    description: "剧情简介",
    player: [
      { playerCode: "mp4", playerName: "线路3" },
      { playerCode: "hd", playerName: "高清" },
    ],
  });
  const episodes = [
    { code: "mp4", episodeNum: 2, displayName: "第2集", episodeName: "2" },
    { code: "hd", episodeNum: 1, displayName: "HD第1集", episodeName: "1" },
    { code: "mp4", episodeNum: 1, displayName: "第1集", episodeName: "1" },
    { code: "mp4", episodeNum: 3, displayName: "", episodeName: "3" },
    { code: "hd", episodeNum: 2, episodeName: "2" },
    { code: "mp4", episodeNum: 4, displayName: "", episodeName: "" },
  ];

  function detailHandler(
    request: MockRequest,
  ): MockResponse | Promise<MockResponse> {
    const url = requestUrl(request);
    if (url.pathname === "/api/v1/app/client/video/detail") {
      return requestPayload(request).then((payload) =>
        payload.videoId === "missing"
          ? okData({ video: null })
          : okData({ video }),
      );
    }
    if (url.pathname === "/api/v1/app/client/resolve/episodes") {
      return okData({ episodes });
    }
    if (url.pathname === "/api/v1/app/client/home/recommend") {
      return requestPayload(request).then(() =>
        okData({
          guessYouLike: {
            videos: [
              makeRawVideo(123, { id: "123", title: "本作" }),
              makeRawVideo(456, { id: "456", title: "相关作品" }),
            ],
          },
        }),
      );
    }
    return jsonResponse({ code: 404 }, 404);
  }

  test("详情字段映射、按线路分组与排序、flag 与相关推荐", async () => {
    const host = openHost({ http: detailHandler });
    const detail = await host.call<MediaDetail>(source, "getDetail", ["123"]);
    expect(detail.id).toBe("123");
    expect(detail.title).toBe("仙逆");
    expect(detail.cover).toEqual({
      url: "https://img.example.com/123.jpg",
      aspect: 3 / 4,
    });
    expect(detail.description).toBe("剧情简介\n声优：声优A\n导演：导演B");
    expect(detail.status).toBe("更新至171集 | 评分 8.5");
    expect(detail.tags).toEqual(["國漫", "2023", "大陆", "战斗", "奇幻"]);
    expect(detail.danmaku).toEqual({ type: "custom", static: true });
    expect(detail.playSources).toHaveLength(2);
    const [mp4, hd] = detail.playSources ?? [];
    expect(mp4.episodes.every((episode) => episode.danmaku === undefined)).toBe(
      true,
    );
    expect(mp4.name).toBe("线路3");
    expect(hd.name).toBe("高清");
    expect(mp4.episodes.map((episode) => episode.title)).toEqual([
      "第1集",
      "第2集",
      "第3集",
      "第4集",
    ]);
    expect(hd.episodes.map((episode) => episode.title)).toEqual([
      "HD第1集",
      "第2集",
    ]);
    expect(mp4.episodes[0]).toMatchObject({
      id: "line-1-ep-1",
      index: 1,
      canonicalEpisodeId: "123:1",
      extras: { flag: "123|mp4|1" },
    });
    expect(hd.episodes[0].canonicalEpisodeId).toBe("123:1");
    expect(hd.episodes[0].extras?.flag).toBe("123|hd|1");
    expect(mp4.episodes[3].extras?.flag).toBe("123|mp4|4");
    expect(detail.rows).toHaveLength(1);
    expect(detail.rows?.[0]).toMatchObject({
      id: "related",
      title: "相关推荐",
      layout: "poster",
    });
    expect(detail.rows?.[0].items.map((item) => item.id)).toEqual(["456"]);
    expect(await requestPayload(host.http.requests[0])).toEqual({
      videoId: "123",
    });
    expect(await requestPayload(host.http.requests[1])).toEqual({
      videoId: "123",
    });
    expect(await requestPayload(host.http.requests[2])).toEqual({
      categoryId: "cat-x",
      tags: ["战斗", "奇幻"],
      pageIndex: 1,
      pageSize: 12,
      videoId: "123",
    });
    expect(host.http.requests).toHaveLength(3);
  });

  test("详情缺失返回 NOT_FOUND，空 ID 直接 INVALID_ARGUMENT", async () => {
    const host = openHost({ http: detailHandler });
    await expect(
      host.call(source, "getDetail", ["missing"]),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const count = host.http.requests.length;
    await expect(host.call(source, "getDetail", ["   "])).rejects.toMatchObject(
      { code: "INVALID_ARGUMENT" },
    );
    expect(host.http.requests.length).toBe(count);
  });
});

describe("取流与弹幕", () => {
  function flagEpisode(code = "mp4", episodeNum = 1): Episode {
    return {
      id: "line-1-ep-1",
      title: "第1集",
      extras: { flag: `123|${code}|${episodeNum}` },
    };
  }

  function playHandler(
    overrides: {
      qualities?: unknown[];
      exchange?: (
        payload: Record<string, unknown>,
      ) => MockResponse | Promise<MockResponse>;
    } = {},
  ) {
    return async (request: MockRequest): Promise<MockResponse> => {
      const url = requestUrl(request);
      if (url.pathname === "/api/v1/app/client/resolve/qualities") {
        return okData({
          qualities: overrides.qualities ?? [
            { quality: "720p", label: "高清", isVipOnly: false },
            { quality: "1080p", label: "超清", isVipOnly: false },
            { quality: "4k", label: "4K", isVipOnly: true },
          ],
          exchangeToken: "exchange-token-1",
        });
      }
      if (url.pathname === "/api/v1/app/client/resolve/exchange") {
        const payload = await requestPayload(request);
        if (overrides.exchange) return overrides.exchange(payload);
        const quality = String(payload.quality);
        return okData({
          playUrl: `https://cdn.example.com/${quality}.mp4?sign=1`,
        });
      }
      return jsonResponse({ code: 404 }, 404);
    };
  }

  test("qualities 按画质排序并跳过 VIP 档，exchange 取两档作为主地址与 alternatives", async () => {
    const host = openHost({ http: playHandler() });
    const playback = await host.call<PlaybackDescriptor>(
      source,
      "resolvePlay",
      [flagEpisode()],
    );
    expect(playback).toEqual({
      url: "https://cdn.example.com/1080p.mp4?sign=1",
      kind: "mp4",
      headers: { "User-Agent": "okhttp/4.12.0" },
      alternatives: [
        {
          id: "quality-1",
          label: "高清 720P",
          url: "https://cdn.example.com/720p.mp4?sign=1",
          kind: "mp4",
          headers: { "User-Agent": "okhttp/4.12.0" },
        },
      ],
    });
    const exchangePayloads = await Promise.all(
      host.http.requests.slice(1).map((request) => requestPayload(request)),
    );
    expect(exchangePayloads).toEqual([
      {
        videoId: "123",
        code: "mp4",
        episodeNum: 1,
        quality: "1080p",
        exchangeToken: "exchange-token-1",
      },
      {
        videoId: "123",
        code: "mp4",
        episodeNum: 1,
        quality: "720p",
        exchangeToken: "exchange-token-1",
      },
    ]);
    expect(await requestPayload(host.http.requests[0])).toEqual({
      videoId: "123",
      code: "mp4",
      episodeNum: 1,
    });
  });

  test("quality 设置命中时优先该档；4032 档位被跳过并继续下一档", async () => {
    const host = openHost({
      settings: { apiBase: "http://jcy.test", quality: "720p" },
      http: playHandler({
        qualities: [
          { quality: "1080p", label: "超清", isVipOnly: false },
          { quality: "720p", label: "高清", isVipOnly: false },
        ],
        exchange: (payload) => {
          if (payload.quality === "1080p") {
            return jsonResponse({ code: 4032, msg: "需要会员", data: null });
          }
          return okData({
            playUrl: "https://cdn.example.com/720p.mp4?sign=2",
          });
        },
      }),
    });
    const playback = await host.call<PlaybackDescriptor>(
      source,
      "resolvePlay",
      [flagEpisode()],
    );
    expect(playback.url).toBe("https://cdn.example.com/720p.mp4?sign=2");
    expect(playback.alternatives).toBeUndefined();
    const exchanged = await Promise.all(
      host.http.requests.slice(1).map((request) => requestPayload(request)),
    );
    expect(exchanged.map((payload) => payload.quality)).toEqual([
      "720p",
      "1080p",
    ]);
  });

  test("exchange 返回 playlist.segments 时组装 HLS data URI", async () => {
    const host = openHost({
      http: playHandler({
        qualities: [{ quality: "720p", label: "高清", isVipOnly: false }],
        exchange: () =>
          okData({
            playlist: {
              key: { uri: "https://key.example.com/key", iv: "0x1" },
              segments: [
                { url: "https://cdn.example.com/1.ts", duration: 4.5 },
                { url: "https://cdn.example.com/2.ts", duration: 6 },
              ],
            },
          }),
      }),
    });
    const playback = await host.call<PlaybackDescriptor>(
      source,
      "resolvePlay",
      [flagEpisode()],
    );
    expect(playback.kind).toBe("hls");
    expect(
      playback.url.startsWith("data:application/vnd.apple.mpegurl;base64,"),
    ).toBe(true);
    const decoded = Buffer.from(
      playback.url.split(",", 2)[1],
      "base64",
    ).toString("utf8");
    expect(decoded).toContain("#EXT-X-TARGETDURATION:6");
    expect(decoded).toContain(
      '#EXT-X-KEY:METHOD=AES-128,URI="https://key.example.com/key",IV=0x1',
    );
    expect(decoded).toContain("#EXTINF:4.500,");
    expect(decoded).toContain("https://cdn.example.com/2.ts");
    expect(decoded.endsWith("#EXT-X-ENDLIST")).toBe(true);
  });

  test("无可用 exchange 时报错，缺少 flag 直接 INVALID_ARGUMENT", async () => {
    const host = openHost({
      http: playHandler({
        qualities: [{ quality: "1080p", label: "超清", isVipOnly: false }],
        exchange: () =>
          jsonResponse({ code: 500, msg: "上游失败", data: null }),
      }),
    });
    await expect(
      host.call(source, "resolvePlay", [flagEpisode()]),
    ).rejects.toMatchObject({ code: "PARSE" });
    const count = host.http.requests.length;
    await expect(
      host.call(source, "resolvePlay", [{ id: "no-flag", title: "坏剧集" }]),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(host.http.requests.length).toBe(count);
  });

  test("弹幕 time 毫秒映射为 timeMs，mode/color/id 映射且异常条目被略过", async () => {
    const host = openHost({
      http: async (request) => {
        const url = requestUrl(request);
        if (url.pathname !== "/api/v1/app/client/comment/danmaku") {
          return jsonResponse({ code: 404 }, 404);
        }
        return okData({
          list: [
            { id: "d1", time: 12000, color: "#FFFFFF", text: "好看", type: 1 },
            { id: "d2", time: 500, color: "#FF0000", text: "底部", type: 4 },
            { id: "d3", time: 600, color: "255", text: "滚动" },
            { time: "bad", text: "坏时间" },
            { time: 1, text: "   " },
          ],
        });
      },
    });
    const comments = await host.call<DanmakuComment[]>(source, "getDanmaku", [
      flagEpisode(),
    ]);
    expect(comments).toEqual([
      {
        id: "d1",
        timeMs: 12000,
        mode: "top",
        color: 0xffffff,
        text: "好看",
      },
      {
        id: "d2",
        timeMs: 500,
        mode: "bottom",
        color: 0xff0000,
        text: "底部",
      },
      {
        id: "d3",
        timeMs: 600,
        mode: "scroll",
        color: 255,
        text: "滚动",
      },
    ]);
    expect(await requestPayload(host.http.requests[0])).toEqual({
      videoId: "123",
      playerCode: "mp4",
      episodeNum: 1,
    });
  });
});
