import {
  type MediaSummary,
  type PageEvent,
  type PageResult,
  type PageSpec,
  SourceError,
} from "@plugscape/sdk";
import { apiCall } from "./api.ts";
import { applyRatings, queryRatings } from "./bgm.ts";
import { POSTER_ASPECT } from "./consts.ts";
import { logInfo, logWarn } from "./logger.ts";
import { cardFromRaw, imageFromPic } from "./models.ts";
import { asArray, asRecord, trim, uniqueStrings } from "./util.ts";

export const CALENDAR_PAGE_ID = "calendar";

const CHINA_OFFSET_MS = 8 * 60 * 60 * 1000;
const CALENDAR_VIEW_ACTION = "calendar-view";
const CALENDAR_CLOSE_ACTION = "calendar-close";

/** 1=周一 … 7=周日。 */
const WEEKDAY_NAMES = [
  "",
  "周一",
  "周二",
  "周三",
  "周四",
  "周五",
  "周六",
  "周日",
] as const;

export function weekdayName(weekday: number): string {
  return WEEKDAY_NAMES[weekday] ?? "";
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** 当前东八区时间的星期序号（1=周一，7=周日）。 */
export function weekdayOfBeijing(nowMs: number = Date.now()): number {
  const day = new Date(nowMs + CHINA_OFFSET_MS).getUTCDay();
  return day === 0 ? 7 : day;
}

/** 校验星期参数；缺失或越界时回退到 fallback。 */
export function normalizeWeekday(
  value: unknown,
  fallback: number = weekdayOfBeijing(),
): number {
  const weekday = Number(value);
  return Number.isInteger(weekday) && weekday >= 1 && weekday <= 7
    ? weekday
    : fallback;
}

/**
 * 计算东八区本周 weekday 对应的 YYYY-MM-DD，与源脚本的
 * dateStrForWeekday 一致。本周从周一开始；跨日以北京时间零点为界。
 */
export function dateForWeekday(
  weekday: unknown,
  nowMs: number = Date.now(),
): string {
  const currentWeekday = weekdayOfBeijing(nowMs);
  const targetWeekday = normalizeWeekday(weekday, currentWeekday);
  const now = new Date(nowMs + CHINA_OFFSET_MS);
  const target = new Date(
    now.getTime() + (targetWeekday - currentWeekday) * 86_400_000,
  );
  return `${target.getUTCFullYear()}-${pad2(target.getUTCMonth() + 1)}-${pad2(target.getUTCDate())}`;
}

export interface CalendarEntry {
  id: string;
  name: string;
  weekday: number;
  cover: string;
  airTime: string;
  episode: number;
  /** 以下字段在源脚本日历项基础上补充，用于卡片副标题/角标。 */
  category: string;
  year: string;
  remarks: string;
}

export interface CalendarDay {
  weekday: number;
  date: string;
  items: CalendarEntry[];
}

/** 把一条日历记录转成宿主媒体卡片。 */
export function calendarSummary(entry: CalendarEntry): MediaSummary {
  const subtitle = uniqueStrings(
    [
      entry.airTime ? `${entry.airTime} 更新` : "",
      entry.remarks,
      entry.category,
      entry.year,
    ].filter(Boolean),
  ).join(" · ");
  const cover = imageFromPic(entry.cover, POSTER_ASPECT);
  return {
    id: entry.id,
    title: entry.name || entry.id,
    ...(subtitle ? { subtitle } : {}),
    ...(cover ? { cover } : {}),
  };
}

/**
 * 取某个星期（默认按东八区当前周）的追番排期。
 * 接口的 data 是「更新时间分组」，每组内是 videoCalendarData。
 */
export async function calendarDay(
  weekday: unknown,
  nowMs: number = Date.now(),
): Promise<CalendarDay> {
  const started = Date.now();
  const currentWeekday = weekdayOfBeijing(nowMs);
  const normalized = normalizeWeekday(weekday, currentWeekday);
  const date = dateForWeekday(normalized, nowMs);
  const response = await apiCall<Record<string, unknown>>(
    "/api/v1/app/client/schedule/calendar",
    {
      playDate: date,
      pageIndex: 1,
      pageSize: 50,
    },
  );
  if (!response) {
    logWarn("追番日历接口无响应", { weekday: normalized, date });
    throw new SourceError("NETWORK", "追番日历加载失败，请稍后重试");
  }
  if (response.success === false) {
    const message = trim(response.message);
    logWarn("追番日历接口返回失败", {
      weekday: normalized,
      date,
      message,
    });
    throw new SourceError("NETWORK", message || "追番日历加载失败，请稍后重试");
  }

  const items: CalendarEntry[] = [];
  const seen = new Set<string>();
  for (const rawGroup of asArray(response.data)) {
    const group = asRecord(rawGroup);
    const airTime = trim(group.updateTime);
    for (const rawVideo of asArray(group.videoCalendarData)) {
      const card = cardFromRaw(rawVideo);
      if (!card || seen.has(card.id)) continue;
      seen.add(card.id);
      const video = asRecord(rawVideo);
      const episodeMatch = String(
        video.episodeNum || video.updateDesc || "",
      ).match(/(\d+)/);
      items.push({
        id: card.id,
        name: card.name,
        weekday: normalized,
        cover: card.pic,
        airTime,
        episode: episodeMatch ? Number(episodeMatch[1]) : 0,
        category: card.type,
        year: card.year,
        remarks: card.remarks,
      });
    }
  }

  logInfo("追番日历加载完成", {
    weekday: normalized,
    date,
    items: items.length,
    ms: Date.now() - started,
  });
  return { weekday: normalized, date, items };
}

function weekdayOptions(
  nowMs: number,
): Array<{ label: string; value: string }> {
  const today = weekdayOfBeijing(nowMs);
  return [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
    label: `${weekdayName(weekday)} ${dateForWeekday(weekday, nowMs).slice(5)}${weekday === today ? " · 今天" : ""}`,
    value: String(weekday),
  }));
}

async function calendarPage(weekday: number, nowMs: number): Promise<PageSpec> {
  const day = await calendarDay(weekday, nowMs);
  const name = weekdayName(day.weekday);
  const baseItems = day.items.map(calendarSummary);
  const items = applyRatings(baseItems, await queryRatings(baseItems));
  return {
    id: CALENDAR_PAGE_ID,
    type: "screen",
    title: "追番日历",
    description: `东八区本周排期 · ${day.date} ${name} · ${day.items.length > 0 ? `共 ${day.items.length} 部` : "暂无排期"}`,
    fields: [
      {
        key: "weekday",
        label: "星期",
        type: "select",
        required: true,
        default: String(day.weekday),
        options: weekdayOptions(nowMs),
      },
    ],
    actions: [
      { id: CALENDAR_VIEW_ACTION, label: "查看排期", style: "primary" },
      {
        id: CALENDAR_CLOSE_ACTION,
        label: "关闭",
        style: "secondary",
        validate: false,
      },
    ],
    blocks:
      day.items.length > 0
        ? [
            {
              type: "media",
              title: `${name}排期`,
              items,
              layout: "poster",
              aspect: POSTER_ASPECT,
            },
          ]
        : [
            {
              type: "text",
              text: "这一天暂时没有排期，换个星期看看。",
            },
          ],
  };
}

/** 插件页面入口：目前只有追番日历。 */
export async function getCalendarPage(
  pageId: string,
  args: Record<string, string> = {},
): Promise<PageSpec> {
  if (pageId !== CALENDAR_PAGE_ID) {
    throw new SourceError("NOT_FOUND", `未知页面：${pageId}`);
  }
  const nowMs = Date.now();
  return calendarPage(
    normalizeWeekday(args.weekday, weekdayOfBeijing(nowMs)),
    nowMs,
  );
}

/** 处理「查看排期」切换星期和「关闭」按钮。 */
export async function onCalendarPageEvent(
  pageId: string,
  event: PageEvent,
): Promise<PageResult> {
  if (pageId !== CALENDAR_PAGE_ID) {
    throw new SourceError("NOT_FOUND", `未知页面：${pageId}`);
  }
  if (event.actionId === CALENDAR_CLOSE_ACTION) return { type: "close" };
  if (event.actionId !== CALENDAR_VIEW_ACTION) {
    throw new SourceError("NOT_FOUND", `未知操作：${event.actionId}`);
  }
  const nowMs = Date.now();
  const weekday = normalizeWeekday(
    event.values?.weekday,
    weekdayOfBeijing(nowMs),
  );
  return {
    type: "update",
    page: await calendarPage(weekday, nowMs),
  };
}
