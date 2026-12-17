import type {
  MediaSummary,
  PageEvent,
  PageResult,
  PageSpec,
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
  calendarDay,
  calendarSummary,
  dateForWeekday,
  normalizeWeekday,
  weekdayOfBeijing,
} from "../src/calendar.ts";
import { config } from "../src/config.ts";
import { resetDeviceIdentityCache } from "../src/device.ts";
import source from "../src/index.ts";
import { resetRuntimeState } from "../src/session.ts";
import {
  jsonResponse,
  okData,
  requestPayload,
  TEST_DEVICE_STORAGE,
} from "./helpers.ts";

let host: MockHost | null = null;

afterEach(() => {
  host?.restore();
  host = null;
  resetRuntimeState();
  resetDeviceIdentityCache();
  config.apiBase = "";
});

function openHost(http: MockHostOptions["http"]): MockHost {
  resetRuntimeState();
  resetDeviceIdentityCache();
  config.apiBase = "http://jcy.test";
  host = createMockHost({
    settings: {
      apiBase: "http://jcy.test",
      showBgmRating: "false",
      danmakuSource: "source",
    },
    storage: TEST_DEVICE_STORAGE,
    http,
  });
  return host;
}

/** 北京时间 2026-12-17 04:00，周四。 */
const THURSDAY_MORNING = Date.UTC(2026, 11, 16, 20);

function makeCalendarVideo(
  index: number,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    videoId: `video-${index}`,
    videoName: `作品${index}`,
    categoryName: "日漫",
    year: 2026,
    coverUrl: `https://img.example.com/${index}.jpg`,
    episodeNum: `更新至第${index}集`,
    updateDesc: `${index}|周四00:30更`,
    ...overrides,
  };
}

function makeCalendarPayload() {
  return {
    success: true,
    message: "获取追剧日历成功",
    data: [
      {
        playDate: "2026-12-17",
        updateTime: "00:30",
        videoCalendarData: [
          makeCalendarVideo(1, { videoName: "作品A" }),
          makeCalendarVideo(1, { videoName: "重复作品" }),
          makeCalendarVideo(99, {
            videoName: "福利视频",
            categoryName: "福利视频",
          }),
        ],
      },
      {
        playDate: "2026-12-17",
        updateTime: "18:00",
        videoCalendarData: [
          makeCalendarVideo(2, {
            videoName: "作品B",
            categoryName: "國漫",
            year: 2025,
            episodeNum: "更新至第3集",
            updateDesc: "3|周四18:00更",
          }),
        ],
      },
    ],
    channels: [],
    pageinfo: { total: 2, pages: 1 },
  };
}

function calendarHandler(
  captures: Array<Record<string, unknown>>,
  payload: unknown = makeCalendarPayload(),
): (request: MockRequest) => MockResponse | Promise<MockResponse> {
  return async (request: MockRequest): Promise<MockResponse> => {
    const url = new URL(request.url);
    if (url.pathname !== "/api/v1/app/client/schedule/calendar") {
      return jsonResponse({ code: 404 }, 404);
    }
    captures.push(await requestPayload(request));
    return okData(payload);
  };
}

describe("东八区星期与日期计算", () => {
  test("日期按北京时间计算，跨 UTC 日界不偏移", () => {
    expect(weekdayOfBeijing(THURSDAY_MORNING)).toBe(4);
    expect(weekdayOfBeijing(Date.UTC(2026, 11, 17, 15, 59))).toBe(4);
    expect(weekdayOfBeijing(Date.UTC(2026, 11, 17, 16, 0))).toBe(5);
    expect(dateForWeekday(1, THURSDAY_MORNING)).toBe("2026-12-14");
    expect(dateForWeekday(4, THURSDAY_MORNING)).toBe("2026-12-17");
    expect(dateForWeekday(7, THURSDAY_MORNING)).toBe("2026-12-20");
    expect(dateForWeekday("5", THURSDAY_MORNING)).toBe("2026-12-18");
  });

  test("非法星期回退到指定的 fallback，数字字符串可用", () => {
    expect(normalizeWeekday("3", 4)).toBe(3);
    expect(normalizeWeekday(8, 4)).toBe(4);
    expect(normalizeWeekday("", 4)).toBe(4);
    expect(normalizeWeekday("x", 4)).toBe(4);
    expect(normalizeWeekday(2.5, 4)).toBe(4);
  });
});

describe("calendarDay 契约与卡片映射", () => {
  test("按 playDate 取分组日历，过滤非动漫/重复项并保留更新时间", async () => {
    const captures: Array<Record<string, unknown>> = [];
    const mock = openHost(calendarHandler(captures));
    const day = await calendarDay(4, THURSDAY_MORNING);
    expect(captures).toEqual([
      { playDate: "2026-12-17", pageIndex: 1, pageSize: 50 },
    ]);
    expect(day.weekday).toBe(4);
    expect(day.date).toBe("2026-12-17");
    expect(day.items.map((item) => item.id)).toEqual(["video-1", "video-2"]);
    expect(day.items[0]).toMatchObject({
      name: "作品A",
      weekday: 4,
      cover: "https://img.example.com/1.jpg",
      airTime: "00:30",
      episode: 1,
      category: "日漫",
      year: "2026",
      remarks: "更新至1集",
    });
    expect(day.items[1]).toMatchObject({
      name: "作品B",
      airTime: "18:00",
      episode: 3,
      category: "國漫",
      year: "2025",
      remarks: "更新至3集",
    });

    const summary = calendarSummary(day.items[0]);
    expect(summary).toEqual({
      id: "video-1",
      title: "作品A",
      subtitle: "00:30 更新 · 更新至1集 · 日漫 · 2026",
      cover: { url: "https://img.example.com/1.jpg", aspect: 3 / 4 },
    });
    expect(mock.http.requests[0].method).toBe("POST");
  });

  test("接口 data 为空时返回空日；success=false 抛 NETWORK 并带上游提示", async () => {
    openHost(calendarHandler([], { success: true, data: [] }));
    await expect(calendarDay(4, THURSDAY_MORNING)).resolves.toEqual({
      weekday: 4,
      date: "2026-12-17",
      items: [],
    });
    host?.restore();
    host = null;
    openHost(
      calendarHandler([], {
        success: false,
        message: "日历服务暂不可用",
      }),
    );
    await expect(calendarDay(4, THURSDAY_MORNING)).rejects.toMatchObject({
      code: "NETWORK",
      message: "日历服务暂不可用",
    });
  });
});

describe("追番日历页面", () => {
  test("getPage 返回星期选择、海报卡片和查看/关闭动作，可切换到另一天", async () => {
    const captures: Array<Record<string, unknown>> = [];
    const mock = openHost(calendarHandler(captures));
    const page = await mock.call<PageSpec>(source, "getPage", [
      "calendar",
      { weekday: "4" },
    ]);
    expect(page).toMatchObject({
      id: "calendar",
      type: "screen",
      title: "追番日历",
    });
    expect(page.description).toContain("东八区本周排期");
    expect(page.description).toContain(`${dateForWeekday(4, Date.now())} 周四`);
    expect(page.description).toContain("共 2 部");
    expect(captures.at(-1)?.playDate).toBe(dateForWeekday(4, Date.now()));
    const field = page.fields?.[0];
    expect(field).toMatchObject({
      key: "weekday",
      label: "星期",
      type: "select",
      required: true,
      default: "4",
    });
    expect(field?.options).toHaveLength(7);
    expect(field?.options?.map((option) => option.value)).toEqual([
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
    ]);
    expect(field?.options?.[3].label).toContain("周四");
    expect(field?.options?.[weekdayOfBeijing(Date.now()) - 1].label).toContain(
      "今天",
    );

    const viewAction = page.actions?.find(
      (action) => action.label === "查看排期",
    );
    const closeAction = page.actions?.find((action) => action.label === "关闭");
    expect(viewAction).toMatchObject({ style: "primary" });
    expect(closeAction).toMatchObject({ style: "secondary", validate: false });

    const block = page.blocks?.[0];
    expect(block?.type).toBe("media");
    if (block?.type !== "media") throw new Error("calendar block is not media");
    expect(block.title).toBe("周四排期");
    expect(block.layout).toBe("poster");
    expect(block.aspect).toBe(3 / 4);
    expect(block.items.map((item) => item.id)).toEqual(["video-1", "video-2"]);
    const firstSummary: MediaSummary | undefined = block.items[0];
    expect(firstSummary?.subtitle).toBe("00:30 更新 · 更新至1集 · 日漫 · 2026");
    expect(firstSummary?.badge).toBeUndefined();

    const event: PageEvent = {
      actionId: viewAction?.id ?? "",
      values: { weekday: "1" },
      state: page.state ?? {},
    };
    const result = await mock.call<PageResult>(source, "onPageEvent", [
      "calendar",
      event,
    ]);
    expect(result.type).toBe("update");
    if (result.type !== "update") throw new Error("expected update result");
    expect(result.page.fields?.[0].default).toBe("1");
    expect(result.page.description).toContain("周一");
    expect(result.page.description).toContain(dateForWeekday(1, Date.now()));
    expect(captures).toHaveLength(2);
    expect(captures[1]).toMatchObject({
      pageIndex: 1,
      pageSize: 50,
    });
    expect(captures[1].playDate).toBe(dateForWeekday(1, Date.now()));

    const beforeClose = mock.http.requests.length;
    await expect(
      mock.call<PageResult>(source, "onPageEvent", [
        "calendar",
        {
          actionId: closeAction?.id ?? "",
          values: { weekday: "1" },
          state: {},
        },
      ]),
    ).resolves.toEqual({ type: "close" });
    expect(mock.http.requests.length).toBe(beforeClose);
  });

  test("空排期显示文字块；未知页面或动作 NOT_FOUND", async () => {
    const mock = openHost(calendarHandler([], { success: true, data: [] }));
    const page = await mock.call<PageSpec>(source, "getPage", [
      "calendar",
      { weekday: "2" },
    ]);
    expect(page.blocks).toEqual([
      { type: "text", text: "这一天暂时没有排期，换个星期看看。" },
    ]);
    expect(page.description).toContain("暂无排期");

    await expect(
      mock.call(source, "getPage", ["not-calendar"]),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      mock.call(source, "onPageEvent", [
        "calendar",
        { actionId: "unknown", values: {}, state: {} },
      ]),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      mock.call(source, "onPageEvent", [
        "not-calendar",
        { actionId: "unknown", values: {}, state: {} },
      ]),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
