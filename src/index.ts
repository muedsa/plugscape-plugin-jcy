import { defineSource } from "@plugscape/sdk";
import { getCalendarPage, onCalendarPageEvent } from "./calendar.ts";
import { catalog, catalogConfig } from "./catalog.ts";
import { clearChannelCache, getChannel } from "./channels.ts";
import { config, loadConfig } from "./config.ts";
import { getDanmaku } from "./danmaku.ts";
import { getDetail } from "./detail.ts";
import { resetDeviceIdentityCache } from "./device.ts";
import { home } from "./home.ts";
import { logInfo } from "./logger.ts";
import { resolvePlay } from "./play.ts";
import { search } from "./search.ts";
import { resetRuntimeState } from "./session.ts";

/** 囧次元插件入口：连接宿主生命周期与首页、渠道、目录、搜索、详情、取流、弹幕和追番日历。 */
export default defineSource({
  async init() {
    clearChannelCache();
    resetRuntimeState();
    resetDeviceIdentityCache();
    await loadConfig();
    logInfo("插件初始化完成", {
      customApiBase: Boolean(config.apiBase),
      quality: config.quality || "auto",
      showBgmRating: config.showBgmRating,
      danmakuSource: config.danmakuSource,
    });
  },
  home,
  getChannel,
  catalogConfig,
  catalog,
  search,
  getDetail,
  resolvePlay,
  getDanmaku,
  getPage: getCalendarPage,
  onPageEvent: onCalendarPageEvent,
});
