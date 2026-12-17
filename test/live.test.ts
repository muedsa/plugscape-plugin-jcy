import type {
  CatalogConfig,
  DanmakuComment,
  Episode,
  MediaDetail,
  MediaRow,
  PageSpec,
  PlaybackDescriptor,
  SearchResult,
} from "@plugscape/sdk";
import type { MockHost } from "@plugscape/testing";
import { afterEach, describe, expect, test } from "vitest";
import { refreshBootstrap } from "../src/bootstrap.ts";
import { clearChannelCache } from "../src/channels.ts";
import { config } from "../src/config.ts";
import { resetDeviceIdentityCache } from "../src/device.ts";
import source from "../src/index.ts";
import { resetRuntimeState } from "../src/session.ts";
import { createLiveHost } from "./live-host.ts";

const LIVE = process.env.JCY_LIVE === "1";
const TIMEOUT = 120_000;

let liveHost: MockHost | null = null;

afterEach(() => {
  liveHost?.restore();
  liveHost = null;
  clearChannelCache();
  resetRuntimeState();
  resetDeviceIdentityCache();
  config.apiBase = "";
});

describe.skipIf(!LIVE)("线上链路（JCY_LIVE=1 才运行）", () => {
  test(
    "首页 → 目录配置 → 搜索 → 详情 → 取流 → 弹幕 → 追番日历 → bootstrap 刷新",
    async () => {
      liveHost = createLiveHost({ settings: {} });
      const { rows } = await liveHost.call<{ rows: MediaRow[] }>(
        source,
        "home",
      );
      expect(rows.length).toBeGreaterThan(0);
      expect(
        rows
          .flatMap((row) => row.items)
          .some((item) => item.badge?.startsWith("★")),
      ).toBe(true);
      const firstCard = rows.find((row) => row.items.length > 0)?.items[0];
      expect(firstCard?.id).toBeTruthy();
      expect(firstCard?.title).toBeTruthy();

      const catalog = await liveHost.call<CatalogConfig>(
        source,
        "catalogConfig",
      );
      expect(catalog.groups.map((group) => group.key)).toContain("category");
      expect(catalog.groups.map((group) => group.key)).toContain("sort");

      const search = await liveHost.call<SearchResult>(source, "search", [
        firstCard?.title ?? "",
      ]);
      expect(Array.isArray(search.items)).toBe(true);
      expect(typeof search.hasMore).toBe("boolean");

      const detail = await liveHost.call<MediaDetail>(source, "getDetail", [
        firstCard?.id ?? "",
      ]);
      expect(detail.id).toBe(firstCard?.id);
      expect(detail.title.length).toBeGreaterThan(0);
      expect(detail.playSources?.length ?? 0).toBeGreaterThan(0);
      const firstEpisode: Episode | undefined =
        detail.playSources?.[0]?.episodes[0];
      expect(firstEpisode).toBeTruthy();
      expect(firstEpisode?.danmaku?.type).toBe("dandanplay");

      const playback = await liveHost.call<PlaybackDescriptor>(
        source,
        "resolvePlay",
        [firstEpisode],
      );
      expect(playback.url.length).toBeGreaterThan(0);
      expect(playback.kind).toBeTruthy();
      expect(playback.headers?.["User-Agent"]).toBe("okhttp/4.12.0");

      const danmaku = await liveHost.call<DanmakuComment[]>(
        source,
        "getDanmaku",
        [firstEpisode],
      );
      expect(Array.isArray(danmaku)).toBe(true);

      const calendar = await liveHost.call<PageSpec>(source, "getPage", [
        "calendar",
        {},
      ]);
      expect(calendar.id).toBe("calendar");
      expect(calendar.type).toBe("screen");
      expect(
        calendar.fields?.find((field) => field.key === "weekday")?.options,
      ).toHaveLength(7);
      expect(calendar.blocks?.length ?? 0).toBeGreaterThan(0);

      await expect(refreshBootstrap()).resolves.toBe(true);
    },
    TIMEOUT,
  );
});
