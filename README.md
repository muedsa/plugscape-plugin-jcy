# plugscape-plugin-jcy

囧次元的 [Plugscape](https://github.com/muedsa/plugscape) 媒体源插件。

## 功能

- **插件首页**：一次 `video/modules` 拉回「热播榜 / 追更榜 / 新片榜 / 囧囧推荐 / 猜你喜欢」等动态模块，再请求 `banner/list` 追加尾部「精选推荐」轮播。模块和轮播各自容错；卡片按源脚本的动漫限定规则过滤成人/非动漫条目，轮播额外忽略纯数字占位标题和重复 `linkId`。
- **App 首页渠道**：`home-1` ~ `home-5`（对应首页前五个模块）与 `hero`（精选推荐）六个可订阅渠道。渠道复用一次首页加载结果，30 秒内连续订阅不重复请求；某一行缺失时返回空列表，未知渠道报 `NOT_FOUND`。
- **搜索**：`/api/v1/app/client/video/search`，`pageIndex` 从 1 开始，每页 20 条，用 `pageinfo.pages` 决定 `hasMore`。空关键词直接返回空结果；不再保留源脚本里把分类名/ID 当 AuvFun 首页标签页的兼容 hack（分类浏览由目录承担）。
- **筛选目录**：动态读取 `type/listActive` 与 `filter/dimensions`，提供「分类、排序、风格、地区、年份」筛选，字段 ID 原样作为 `categoryList` 的 `categoryId` / `filters[].optionId`。筛选选项按源规则过滤成人词条；构建各分类筛选项时沿用 `extendArea` 允许范围，再跨分类合并为并集。分类/维度结果缓存 6 小时；接口失败时退到内置分类（仅保留分类与排序）。
- **详情与剧集**：`video/detail` 取标题、封面、简介、评分、分类标签、声优/导演；`resolve/episodes` 的剧集按 `code` 分线路，线路内按 `episodeNum` 正序；线路名取 `video.player[].playerName`，缺失时用 `线路-CODE`。不同线路的同一集共享 `canonicalEpisodeId`，剧集 `extras.flag` 为 `videoId|code|episodeNum`。详情底部追加 `home/recommend` 的「相关推荐」（过滤掉当前作品）。
- **Bangumi 评分**：参考 lmm 插件批量请求 `https://bgm.muedsa.com/api/v1/ratings/batch`（每批 20 条、10 秒超时、插件标识 UA）。按 lmm 规则清理 `·泡面番` / `·动态漫` 后缀、跳过 `·AI漫剧`、去重别名（每项最多 8 个）。匹配到的 `rating.score` 以 `★8.5` 写入卡片 `badge`（首页模块/轮播、渠道、搜索、目录、详情相关推荐和追番日历）；详情状态优先用 BGM 的 `★` 评分代替站点评分。`showBgmRating` 关闭后列表不请求 BGM、也不显示角标，详情显示站点自己的 `评分`；未匹配到 BGM 评分或服务异常时同样回退站点 `评分 X`，不影响列表与取流。
- **弹弹play 弹幕匹配**：详情为每一集生成 `{ type: "dandanplay", match: { title, episode, db: "anime", aliases } }`。`title` 优先取 BGM 的 `subject.nameCn`，其次 `subject.name`，最后回退站点标题；`aliases` 合并站点标题、详情别名（`alias` / `videoName` / `subTitle` / `keywords`）和 BGM 的 `name`，去重并排除主标题（参考 lmm）。即使 `showBgmRating=false`，默认弹幕源仍会查询 BGM 以改善标题匹配。设置 `danmakuSource=source` 可改为详情级 `{ type: "custom", static: true }`，继续使用源站 `comment/danmaku`。
- **多清晰度取流**：`resolve/qualities` → 按画质分数从高到低排序（4K/2160 > 1080 > 720 > 480 > 360）→ 逐档 `resolve/exchange`，最多取前两档可用地址：第一档为主地址，第二档放入 `alternatives`。画质排序可由设置项 `quality` 置顶。不是会员时跳过 `isVipOnly` 档位；`exchange` 返回 `playlist.segments` 时按源规则拼成 `data:application/vnd.apple.mpegurl;base64,...`（带 `#EXT-X-KEY` 时保留 IV）。返回的媒体头为 `User-Agent: okhttp/4.12.0`。
- **源自带弹幕（可选）**：`danmakuSource=source` 时使用 `comment/danmaku`，按集取静态弹幕，`time` 直接映射为 Plugscape 的 `timeMs`（新版接口单位已是毫秒）；`type 1/5 → top`、`2/4 → bottom`、其余 `scroll`，颜色支持 `#RRGGBB` 与数字。清单声明 `danmaku: ["custom", "dandanplay"]`。
- **追番日历**：自定义页面 `calendar`（插件入口「追番日历」）。按当前东八区周内所选星期请求 `schedule/calendar`（`playDate`、`pageIndex=1`、`pageSize=50`），把 `updateTime` 分组映射成媒体卡片：副标题含 `HH:mm 更新`、更新集数、类型/年份，匹配到 BGM 时角标为评分；仍按动漫限定规则过滤并去重。页面用「星期」选择字段加「查看排期」动作切换周一至周日，初始为今天，选项标出本周日期和「今天」；空排期显示文字提示。清单增加 `pages` 权限。
- **MagicSDK V3 协议**：
  - 动态寻址：`/api/v1/resolve?app_id=...` 的 `data.endpoints.polyvision` 支持字符串与 `{protocol,host,port}` 对象两种形式；结果缓存 6 小时。失败/未刷新时用默认主机。
  - Bootstrap 隐写：从 `bootstrap.jpg` JPEG 中倒序寻找 `89 50 43 47` 魔数，用 `HMAC-SHA512(rootKey, "bootstrap:{appId}:{slot}")` 派生 AES-256-CBC 密钥与 HMAC-SHA256 校验密钥，尝试当前、上一、下一 30 天 slot；解出 `masterSecret/signSecret` 后保存 12 小时，并用 `HMAC-SHA256(masterSecret, "device:{deviceId}")` 重算 `deviceSecret`。
  - 请求封包：随机 8 字节 key + 自定义流 XOR；header 含 slot、`wire-code-mask` 混淆的算法列表、长度前缀的 key 列表；`HMAC-SHA256(deviceSecret, ...)` 完整性。
  - 响应解包：完整性校验后按算法列表逆序执行 6 种算法（MagicXOR、变体 RC4、定制 Blowfish、TEA、ChaCha20、自定义 Base64），支持 `ECSM` 分块逐块解密再拼接；线上 2026-12-16 实测的 `ChaCha20→TEA→Blowfish→Base64` 链已离线对拍通过。
  - 业务请求：`POST` 二进制 body，`X-App-Id`、`X-Platform: android`、`X-Device-Id`、`X-Timestamp`、`X-Nonce`、`X-Signature`（`MD5(ts + nonce + APP_ID + signSecret)`）；主循环会按序尝试主机，全部失败时刷新一次 bootstrap 再重试，业务 `code=403 && !data` 同样触发自愈。
  - 设备号：`android-<16 位 hex>` 独立生成并写入宿主 storage 的 `jcy.v1.did`；不再使用旧版的 32 位 hex 设备号。
- **诊断日志**：仅记录路径、主机 origin、状态和计数，不打印设备密钥、bootstrap 内容、exchangeToken、播放地址或弹幕正文。

## 开发

需要 pnpm 12.29.0 与 Node.js 24+。

```sh
pnpm install
pnpm run typecheck
pnpm test
pnpm run lint:check
pnpm run build      # 生成 dist/main.js、dist/plugin.json、dist/LICENSE
pnpm run package    # 生成 dist/plugscape-plugin-jcy-1.0.0.zip
```

`@plugscape/sdk` 与 `@plugscape/testing` 来自 GitHub Packages，首次安装需要具有 `read:packages` 权限的 `NODE_AUTH_TOKEN`。项目 `.npmrc` 只声明了 `@muedsa` 的 registry；pnpm 会忽略仓库级的 token 配置，请把 `//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}` 放进用户级 `.npmrc`，或通过环境变量提供令牌。

构建使用 esbuild 打包为单文件 ESM，只保留 `@plugscape/sdk` 为外部依赖；HMAC/SHA、AES 与安全随机数交给宿主 `crypto`（MagicSDK 的魔改算法、Blowfish 表与 V3 封包为本地实现），没有第三方密码学依赖。插件 ZIP 由 `archiver` 生成，包内是 `plugin.json`、`main.js`、`LICENSE`。

### 宿主 SDK 原生加速

协议中的原语尽量交给 SDK 的原生实现，而不是在 JS 里逐字节处理：

- **0x82 MagicBase64**：`binary.transform(data, [{ op: "decodeText", encoding: "us-ascii" }, { op: "base64Decode", alphabet }])`，一次原生调用完成 ASCII 文本解析 + 自定义字母表 Base64 解码，不再维护纯 JS 的反查表循环。
- **API JSON**：请求用 `codec.encodeText(..., "utf-8")` 编码；响应用 `json.parse(bytes)` 直接从 UTF-8 字节解析 JSON，省掉 JS 的 UTF-8 编解码和 `JSON.parse`。Bootstrap 解密后的密钥 JSON 与动态寻址响应也走原生 `json.parse`。
- **HLS data URI**：`binary.transform(lines.join("\n"), [{ op: "encodeText" }, { op: "base64Encode" }])` 一次完成合并播放列表的 UTF-8 编码与 Base64。
- 已经原生化的还有 `crypto.hmac`（V3 / bootstrap / deviceSecret）、`crypto.digest`（MD5 请求签名）、`crypto.randomBytes`（nonce、V3 临时 key、设备号）、`crypto.decrypt`（bootstrap AES-256-CBC）和 `http.fetch`。
- **Blowfish 阶段复用**：单次 `v3Decrypt` 内按算法链下标缓存已展开的 P/S 表；同一响应的 ECSM 多个分块共享该阶段时只展开一次，生命周期只覆盖本次调用，不跨请求或密钥复用。独立 `magicBlowfishDecrypt` 入口仍每次展开，签名与输出不变。
- MagicXOR、变体 RC4、TEA、ChaCha20、定制 Blowfish 与 ECSM 拆块没有等价的 SDK 原语，仍在 JS 中实现；它们是自定义协议算法，不能直接替换成标准 AES 或 RC4。

### 测试

默认 `pnpm test` 全离线：`createMockHost` 安装宿主桥，用真实线上抓取的一条 V3 响应链做固定向量，其余响应在测试里构造。

- `test/magic.test.ts`：MagicXOR、变体 RC4、自定义 Base64、ChaCha20→TEA→Blowfish→Base64 真实链、V3 `v3Encrypt` 与参考脚本确定性向量逐字节一致、HMAC 篡改拒绝、ECSM 分块拼接，以及 Blowfish 四块/多阶段/换密钥/非法长度与填充/截断/未知算法/缺失密钥等有效合成分块向量。
- `test/bootstrap.test.ts`：bootstrap JPEG 合成夹具（当前/上一 slot、篡改拒绝）、端点对象/字符串转换、`refreshBootstrap` 的动态寻址与缓存。
- `test/api.test.ts`：默认主机回退、`403` 无 data 触发 bootstrap 自愈、新 `signSecret`/`deviceSecret` 验证。
- `test/plugin.test.ts`：V3 请求头/签名/body 解密、设备号生成、加密响应、首页与轮播过滤、渠道缓存、搜索分页、动态目录与 `filters`、详情/多线路/相关推荐、取流（VIP 跳过、setting 优先、playlist data URI）、弹幕。
- `test/bgm.test.ts`：BGM 批量查询（20 条分批、别名清理/去重、UA/Content-Type、失败不影响列表）、`★` 角标 helper、首页/搜索/目录/详情相关推荐/追番日历的评分角标、`showBgmRating` 开关、BGM `nameCn` 优先的弹弹play 标题/别名匹配、`dandanplay`/`source` 两种弹幕来源与站点回退。
- `test/calendar.test.ts`：东八区星期/日期计算（UTC 日界）、`schedule/calendar` 请求载荷、更新时间分组、过滤重复/非动漫、卡片副标题/角标、星期选择页和「查看排期」/「关闭」动作、空排期与错误响应。
- `test/live.test.ts`（默认跳过）：`JCY_LIVE=1 pnpm exec vitest run test/live.test.ts` 会对线上执行「首页 → 目录 → 搜索 → 详情 → 取流 → 弹幕 → 追番日历 → bootstrap 刷新」，并检查 BGM 角标和弹弹play 描述存在；只断言结构不写死站点数据。2026-12-17 已实测通过。

### 目录结构

| 文件                               | 职责                                               |
| ---------------------------------- | -------------------------------------------------- |
| `src/index.ts`                     | `defineSource` 入口：init 清缓存、读设置           |
| `src/consts.ts`                    | 新协议常量、默认主机、默认分类、过滤正则           |
| `src/config.ts`                    | `apiBase` / `quality` / BGM / 弹幕来源设置         |
| `src/bytes.ts`                     | UTF-8、hex、标准 Base64、大端/小端整数、字节比较   |
| `src/magic.ts`                     | MagicSDK V3 六种算法、`v3Encrypt` / `v3Decrypt`    |
| `src/blowfish-table.ts`            | 定制 Blowfish P/S 表（从源脚本提取的 Base64 常量） |
| `src/bootstrap.ts`                 | 动态寻址、bootstrap 隐写解密、密钥派生与刷新       |
| `src/api.ts`                       | V3 业务 API 调用、签名头、主机轮转、403 自愈       |
| `src/session.ts` / `src/cache.ts`  | 会话内存状态与 storage TTL 缓存包装                |
| `src/device.ts`                    | `android-<hex>` 设备号的生成与持久化               |
| `src/models.ts`                    | 列表字段映射、动漫限定过滤、更新角标、封面         |
| `src/categories.ts`                | 分类/维度合并与筛选配置辅助                        |
| `src/home.ts` / `src/channels.ts`  | 首页模块 + 轮播、订阅渠道缓存                      |
| `src/catalog.ts` / `src/search.ts` | 目录筛选翻页、搜索                                 |
| `src/detail.ts`                    | 详情字段、剧集分组、BGM/弹弹play 匹配、相关推荐    |
| `src/bgm.ts`                       | BGM 批量评分、评分角标、评分/标题匹配辅助          |
| `src/media.ts` / `src/play.ts`     | 清晰度排序、HLS data URI、exchange 取流            |
| `src/danmaku.ts`                   | 自带静态弹幕                                       |
| `src/calendar.ts`                  | 追番日历日期计算、接口映射、自定义页面             |
| `src/util.ts` / `src/logger.ts`    | 通用工具与脱敏日志                                 |

## 设置项

| 键              | 类型   | 默认         | 说明                                                                                                           |
| --------------- | ------ | ------------ | -------------------------------------------------------------------------------------------------------------- |
| `apiBase`       | text   | 空           | 可选。填写 `http(s)://` 基址时**只使用**该主机（跳过动态寻址）；留空时走动态寻址/内置主机                      |
| `showBgmRating` | switch | `true`       | 是否在卡片角标和详情状态中显示 Bangumi 评分；关闭后默认弹幕源仍会用 BGM 标题做弹弹play匹配                     |
| `danmakuSource` | select | `dandanplay` | `dandanplay`：每集生成弹弹play描述并使用 BGM 标题；`source`：详情级 `custom/static` 使用源站 `comment/danmaku` |
| `quality`       | select | 空           | 希望置顶的画质关键字：空=按分数自动，或 `4k` / `1080p` / `720p` / `480p`；匹配不到时自动回退按分数排序         |

## 安装

1. 构建并打包：`pnpm run package`。
2. 在 Plugscape 打开「插件源 → 安装插件」，选择 `dist/plugscape-plugin-jcy-1.0.0.zip`。
3. 启用插件后可「进入」查看插件首页或打开「追番日历」自定义页面，或在应用首页「管理渠道」订阅六个栏目之一。

插件清单权限：`network`、`storage`、`pages`。
