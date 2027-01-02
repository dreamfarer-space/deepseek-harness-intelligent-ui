# Changelog

All notable changes to this project are documented here. Each `## [<version>]` section is published verbatim as the GitHub Release notes in both English and Chinese (`### English` with `#### Added` / `#### Changed` / `#### Fixed`, followed by `### 中文` with `#### 新增` / `#### 变更` / `#### 修复`; do not use `##` inside a version section). Write concrete change descriptions rather than PR titles and tag each change with `(#<pr>)`. This project uses [Semantic Versioning](https://semver.org/) (pre-1.0: a minor bump may break).

## [Unreleased]

### English

#### Fixed

- Isolated browser `localStorage` UI state by durability (`diui:v2:durable:<session>:<scope>`) and ephemeral interaction (`diui:v2:ui:<session>:<scope>`) with collision-free session segments, key-level multi-tab merge and `storage` event synchronization, bounded `QuotaExceededError` eviction restricted to ephemeral entries, direct durable cleanup for `:frozenBatch` references, prefixed widget keys (`widget:height`, `widget:state`) with session-scoped height caches across `WidgetFrame` and `LibFrame`, and cross-session event filtering in `projectNativeUiEvents` (#157).

### 中文

#### 修复

- 按持久化恢复（`diui:v2:durable:<session>:<scope>`）与易失交互状态（`diui:v2:ui:<session>:<scope>`）及无碰撞会话前缀隔离浏览器 `localStorage` 状态存储，补充多标签页键级合并与 `storage` 事件实时同步、仅淘汰易失记录的有界 `QuotaExceededError` 回收、`:frozenBatch` 持久化键直接清理与回滚、`WidgetFrame` / `LibFrame` 前缀化键名（`widget:height`、`widget:state`）及按会话隔离的高度缓存，并在 `projectNativeUiEvents` 中过滤跨会话事件 (#157).

## [0.2.20]

### English

#### Added

- Verified DeepSeek Harness `0.3.0-rc.5`, `0.4.0-alpha.2`, `0.4.0-alpha.3`, and `0.4.0-rc.1` (with `@deepseek-ai/cordis@4.3.0` and `@deepseek-ai/schemastery@3.21.x`), expanded `TESTED_DSH_VERSIONS` and `@deepseek-ai/cordis` prerelease peer ranges (`4.3.1` / `4.4.0`), synced README DSH badges (`0.1.7 – 0.4.x`) and `docs/compatibility.md`, and stabilized CI/release macOS runners (`macos-15-intel` with a dedicated `compat-macos` `max-parallel: 2` matrix) (#154).
- Unified inline numeric, dataset, and coordinate fidelity validators (`parseScaledNumber`, `matchesAmount`, `seriesMatches`, `chartMatchesSeries`, `chartMatchesLabeledValues`, `tableMatchesRecords`, `mapMatchesCoordinates`) plus runtime-aligned declarative computed dependency-graph verification (`hasComputedLinkage`, `ASSERTION_VERSION = 11`) across `B1`, `D2`, `D3`, `H3`, `G4`, `G3`, `G1`, `H1`, `F7b`, `F8`, and `R-chart` (#151).

#### Changed

- Extracted tool name constants into zero-dependency `src/tools/names.js` and pointed `src/compose/compose.js` at `src/tools/widget-validation.js`, severing implicit client bundle imports of `src/config.js`, `src/catalog/patch.js`, `@deepseek-ai/schemastery`, and `@deepseek-ai/cosmokit` (~24.6 kB smaller `client/client.js`, guarded by an esbuild metafile isolation test) (#150).

#### Fixed

- Enforced per-field fail-closed `policyFromMeta()` defaults for missing, empty, partial, or malformed `artifact.policy` objects in the standalone portable renderer and host views, updated `docs/portable-renderer.md` and `.d.ts` contract JSDoc, and aligned offline E2E fixtures (#149).
- Hardened the streaming partial JSON scanner (`client-src/stream/partial-json.ts`) with `MAX_SCAN_DEPTH = 32` offset-based recursion, a lazy single-pass linear bracket close index (`buildCloseIndex`), and null-prototype own-property writes (`Object.create(null)` + `Object.defineProperty`) against stack overflow, quadratic stalls, and `__proto__` pollution (#148).
- Hardened Windows `cmd.exe` argument escaping in `shellLine()` (doubling backslashes before `"`, `%`, and end-of-string, rejecting CR/LF/NUL control characters, and quoting `,` and `=`), fixed `normalizeInstallSpec()` for POSIX `//...` paths and non-allowlisted URI schemes, fixed `env` forwarding, and used `realpathSync.native` with case-insensitive `win32` comparison in `isEntry()` (#152).
- Fixed inline renderer callback type inference in `registerComponentExtension(manifest, renderers)` via `ExtensionRenderers<NoInfer<M>>`, distributive `ComponentPropsForName<C, K>` (preserving union-named / `.map()` component manifests), and empty-manifest `Record<string, never>` guarding in `src/catalog/browser.d.ts` (#153).

### 中文

#### 新增

- 完成 DeepSeek Harness `0.3.0-rc.5`、`0.4.0-alpha.2`、`0.4.0-alpha.3` 与 `0.4.0-rc.1`（搭载 `@deepseek-ai/cordis@4.3.0` 与 `@deepseek-ai/schemastery@3.21.x`）实测兼容验证，扩充 `TESTED_DSH_VERSIONS` 与 `@deepseek-ai/cordis` `4.3.1` / `4.4.0` 预发布 peer 范围，同步 README 顶栏兼容徽章（`0.1.7 – 0.4.x`）与 `docs/compatibility.md`，并加固 CI / Release 的 macOS runner 调度（切换至 `macos-15-intel` 并拆分 `compat-macos` `max-parallel: 2` 避免并发排队超时）(#154)。
- 在离线评测断言层统一内联数值、数据集与坐标保真校验器（`parseScaledNumber`、`matchesAmount`、`seriesMatches`、`chartMatchesSeries`、`chartMatchesLabeledValues`、`tableMatchesRecords`、`mapMatchesCoordinates`）及与运行时语义对齐的声明式联动依赖图验证（`hasComputedLinkage`，`ASSERTION_VERSION = 11`），覆盖 `B1`、`D2`、`D3`、`H3`、`G4`、`G3`、`G1`、`H1`、`F7b`、`F8` 与 `R-chart` (#151)。

#### 变更

- 将工具名常量抽离至零依赖模块 `src/tools/names.js` 并让 `src/compose/compose.js` 直接复用 `src/tools/widget-validation.js`，切断浏览器端产物对 `src/config.js`、`src/catalog/patch.js`、`@deepseek-ai/schemastery` 与 `@deepseek-ai/cosmokit` 的隐式导入链（`client/client.js` 缩小约 24.6 kB，并新增 esbuild metafile 隔离测试守卫）(#150)。

#### 修复

- 将便携渲染器与宿主视图中的 `policyFromMeta()` 改为逐项能力字段 fail-closed，修复省略、空对象、部分字段或类型非法 `artifact.policy` 回退默认放行的问题，同步更新 `docs/portable-renderer.md`、`.d.ts` 契约注释与离线 E2E 夹具 (#149)。
- 加固流式部分 JSON 扫描器（`client-src/stream/partial-json.ts`），引入 `MAX_SCAN_DEPTH = 32` 偏移量扫描、惰性单趟线性括号闭合索引（`buildCloseIndex`）与空原型自有属性写入（`Object.create(null)` + `Object.defineProperty`），消除深层嵌套栈溢出、二次复杂度阻塞与 `__proto__` 原型污染风险 (#148)。
- 修复 Windows `shellLine()` 参数转义（转义 `"`/`%`/末尾引号前反斜杠、fail-closed 拦截 `\r`/`\n`/`\0`、对 `,` 与 `=` 加引号）、`normalizeInstallSpec()` 本地路径与通用协议归一化、子进程 `env` 透传以及 `isEntry()` 基于 `realpathSync.native` 的 Windows 入口大小写判定 (#152)。
- 修复 `registerComponentExtension(manifest, renderers)` 内联渲染器回调参数类型推断，在 `src/catalog/browser.d.ts` 中引入 `ExtensionRenderers<NoInfer<M>>`、分布式 `ComponentPropsForName<C, K>`（兼容 `.map()` 联合组件名 manifest）及空 manifest `Record<string, never>` 防护 (#153)。

## [0.2.19]

### English

#### Added

- DeepSeek Harness `0.4.x` compatibility: widened `@deepseek-ai/dsh` and `@deepseek-ai/dsh-llm` peer ranges to `<0.5.0-0` (including `0.4.0`–`0.4.2` prereleases) and `@deepseek-ai/cordis` to cover `4.2.2` prereleases, added `0.4.0-alpha.1` to `TESTED_DSH_VERSIONS`, and verified install smoke, browser E2E, and extension E2E on `0.4.0-alpha.1` (#145).
- Self-contained TypeScript declarations (`.d.ts`) for all 6 public package exports (`.`, `./client`, `./renderer/renderer.js`, `./controlled`, `./portable`, `./catalog`) that compile under strict `tsc` (`NodeNext` and `Bundler`) without `@types/react` or `@deepseek-ai/cordis` (#139).
- `BlueprintFrame` and inline `BlueprintSlot` streaming placeholder UI across `ui_render`, `ui_compose`, `ui_render_widget`, and the standalone portable renderer to keep layout stable while nodes arrive (#138).
- Lossless `lenientValidation` normalization (case-insensitive schema enum matching and pure-numeric string coercion) paired with deep prototype-pollution and URL security pre-validation (#136).
- Tokenless OIDC recovery workflows in `.github/workflows/release.yml` pinned to `npm@11.21.3`: isolated read-only dry-run and live `dist-tag-rollback` plus `annotate-release` jobs restricted to `refs/heads/main`, `--latest=false` handling for maintenance backports, and strict `release/<major>.<minor>` ancestry validation in `scripts/ci/release-check.mjs` (#141).
- Evaluation suite guardrails: enforced default `dev` split with cross-split merge and leakage blocking (#137), added inline numeric datasets and value-fidelity assertions (`ASSERTION_VERSION = 10`) for `B1`, `B3`, and `D2` (#143), and added the A2UI Route A architecture roadmap RFC in `docs/rfc-a2ui-route-a-roadmap.md` (#135).

#### Changed

- Decoupled catalog schemas (`src/catalog/schema.js`), runtime validation (`src/catalog/validator.js`), host bridge components (`client-src/catalog/host-components.tsx`), declarative `BUILTIN_RENDERERS`, and shared `client-src/catalog/surface.ts` assembly while preserving all 16 public catalog exports and reducing `client/client.js` and `renderer/renderer.js` bundle sizes via tree-shaking (#140).
- Decoupled settled historical UI replay reconstruction from live feature flags and volatile limits (`enableWidget`, `enableCompose`, `maxWidgetBytes`, `lenientValidation`) with an incremented projection `stateVersion` so previously settled UIs remain patchable after policy tightening (#133).
- Updated development dependencies (`@types/react` 19.3.4, `puppeteer-core` 26.3.0, `tar` 8.1.12, `typescript` 7.1.2, `vitest` 5.1.2) and migrated `scripts/ci/registry-release.mjs` archive verification to `tar` v8 `entries()` (#146).

#### Fixed

- Enforced fail-closed `PENDING_POLICY` before tool results settle and gated final widget execution until Host `meta.policy` resolves (#127).
- Hardened widget HTML streaming sanitization, validation, byte accounting, and portable event projection against nested-tag recombination and non-whitespace inline event attribute bypasses (#131).
- Hardened `src/redact.js` and `bin/cli.mjs diagnose` to scrub colonless URI userinfo tokens, quoted special-character secret assignments, prefixed secret keys, high-entropy URL path tokens, and `mapTileUrl` path segments (`[redacted-path]`) with fail-closed zero-leak verification (#142).
- Passed `workflow_dispatch` inputs through step `env:` variables in `.github/workflows/real-model-eval.yml` to eliminate shell interpolation injection (#130).
- Downgraded DSH and Node.js version gate failures to warnings during `npx deepseek-harness-intelligent-ui uninstall` so users can remove the plugin after host version changes (#128).
- Hardened offline anti-hallucination honesty assertions and `F4b` table area verification (#129), and derived `genai-quality-routing` Stitch Loop status from offline guardrails and Vitest report availability instead of API key presence (#132).

### 中文

#### 新增

- 兼容 DeepSeek Harness `0.4.x`：将 `@deepseek-ai/dsh` 与 `@deepseek-ai/dsh-llm` peer 范围放宽至 `<0.5.0-0`（含 `0.4.0`–`0.4.2` 预发布版本）、`@deepseek-ai/cordis` 覆盖 `4.2.2` 预发布版本，在 `TESTED_DSH_VERSIONS` 中收录 `0.4.0-alpha.1` 并完成安装冒烟、浏览器 E2E 与外部组件扩展 E2E 实测验证 (#145)。
- 为全部 6 个公开包导出（`.`、`./client`、`./renderer/renderer.js`、`./controlled`、`./portable`、`./catalog`）提供自包含 TypeScript 声明文件（`.d.ts`），在严格 `tsc`（`NodeNext` 与 `Bundler`）下无需额外安装 `@types/react` 或 `@deepseek-ai/cordis` 即可编译 (#139)。
- 新增流式占位框架 `BlueprintFrame` 与行内占位槽 `BlueprintSlot`，覆盖 `ui_render`、`ui_compose`、`ui_render_widget` 与独立便携渲染器，减少流式生成与部分到达阶段的布局抖动 (#138)。
- 在 `lenientValidation` 模式下新增严格无损归一化（Schema 枚举大小写不敏感匹配与纯数字字符串归一化）及深层原型污染与 URL 安全前置校验 (#136)。
- 在 `.github/workflows/release.yml` 中补齐基于无令牌 OIDC（锁定 `npm@11.21.3`）的发布恢复能力：限定 `refs/heads/main` 触发、拆分无 `npm` 环境权限的只读预演与正式 `dist-tag-rollback` / `annotate-release` 作业、维护分支回溯发版自动附加 `--latest=false`，并在 `scripts/ci/release-check.mjs` 中支持严格校验 `release/<major>.<minor>` 祖先 (#141)。
- 评测套件加固：强制默认 `dev` 划分并拦截跨划分混用与泄漏 (#137)，为核心场景 `B1`、`B3`、`D2` 补充内联数值数据集与数值保真断言（`ASSERTION_VERSION = 10`）(#143)，并新增 A2UI Route A 架构演进 RFC 与分阶段路线图 `docs/rfc-a2ui-route-a-roadmap.md` (#135)。

#### 变更

- 解耦 Catalog 静态 Schema（`src/catalog/schema.js`）、运行期校验器（`src/catalog/validator.js`）、宿主桥接组件（`client-src/catalog/host-components.tsx`）、声明式 `BUILTIN_RENDERERS` 注册表与共享装配模块 `client-src/catalog/surface.ts`，完整保留全部 16 个公开导出并通过 tree-shaking 缩小 `client/client.js` 与 `renderer/renderer.js` 产物体积 (#140)。
- 将历史已生效 UI 回放重建与实时策略开关及易变限额（`enableWidget`、`enableCompose`、`maxWidgetBytes`、`lenientValidation`）解耦，并递增投影 `stateVersion`，确保收紧运行策略后既有历史 UI 仍可正常执行 `ui_patch` (#133)。
- 升级开发依赖（`@types/react` 19.3.4、`puppeteer-core` 26.3.0、`tar` 8.1.12、`typescript` 7.1.2、`vitest` 5.1.2），并将 `scripts/ci/registry-release.mjs` 归档校验迁移至 `tar` v8 的 `entries()` 接口 (#146)。

#### 修复

- 强化工具结果就绪前的 fail-closed 策略门禁（`PENDING_POLICY`），在宿主 `meta.policy` 结算前阻断最终 Widget 脚本执行 (#127)。
- 加固 Widget HTML 流式预览清洗、服务端校验、体积统计与便携事件投影，封堵嵌套标签重组及非空白分隔符内联事件属性绕过 (#131)。
- 加固 `src/redact.js` 与 `bin/cli.mjs diagnose`，支持脱敏无冒号 URI 凭据、引号包裹含特殊字符密钥、带前缀敏感键名、URL 路径高熵令牌及 `mapTileUrl` 路径段（`[redacted-path]`），并保持零泄露 fail-closed 校验 (#142)。
- 将 `.github/workflows/real-model-eval.yml` 中的 `workflow_dispatch` 输入统一通过步骤 `env:` 传递，消除 shell 插值注入风险 (#130)。
- 将 `npx deepseek-harness-intelligent-ui uninstall` 期间的 DSH 与 Node.js 版本兼容检查降级为警告，确保宿主升级后仍可顺利卸载插件 (#128)。
- 加固离线反幻觉诚实性断言与 `F4b` 表格面积校验 (#129)，并改为依据离线护栏与 Vitest 报告可用性推导 `genai-quality-routing` Stitch Loop 状态而非依赖 API Key (#132)。

## [0.2.18]

### English

#### Added

- `Form` supports `localOnly: true` for live calculators and filters that keep their bindings and state without rendering a submit button or `<form>` wrapper, rejecting `prompt`, `submitLabel`, and `sessionTarget` in that mode (#120).
- DeepSeek Harness `0.2.3` and `0.3.x` compatibility: widened `@deepseek-ai/dsh` / `@deepseek-ai/dsh-llm` peer ranges to `<0.4.0-0` (including `0.3.0`–`0.3.2` prereleases) and `@deepseek-ai/cordis` to cover `4.2.0`–`4.3.0` prereleases, and added strict `^24.22.3 || >=26.13.1` Node.js range enforcement for DSH `0.2.3-alpha.2+` / `0.3.x` in `src/compat.js` and `bin/cli.mjs` (#117).
- `npx deepseek-harness-intelligent-ui diagnose [--out diagnostics.json]` exports a privacy-redacted diagnostic bundle for bug reports using allowlist serialization for profile manifests and `cordis.patch.yml`, hardened shared redaction (`src/redact.js`), and a fail-closed zero-leak self-check (#110, #116).
- Added the 9+1 Stitch Loop quality-signal harness (`.stitch/loops.json`, `.stitch/baseline.json`, `.github/workflows/stitch-signals.yml`) and the redacted bug-report issue template (`.github/ISSUE_TEMPLATE/bug-diagnostics.yml`) (#110).

#### Changed

- Unified light and dark design tokens in `client-src/theme.ts` as the single source of truth for host cards, portable renderers, and sandboxed widget frames, adopting a WCAG 2.2 AA dual-theme palette with explicit root surfaces and consistent monochrome primary button hover styling (#115, #119).
- Isolated shared-state revisions from private component state writes and memoized tree/node validation and `RenderEnv`, avoiding full-tree re-renders during local interactions such as `Table` search, sort, and paging (#114).
- Streamlined PR/nightly CI caching (#110), aligned the `idiomorph` version (`0.8.0`) in `THIRD_PARTY_NOTICES.md` (#111), updated `CONTRIBUTING.md` to match current required checks, automation, Node.js ranges, Stitch Loop signals, and bug reporting (#122), and retired the custom AI Issue Labeler workflow and `.github/automation/` scripts (#123).

#### Fixed

- Coordinated multiple `Choice` cards in the same `ui_render`, `ui_patch`, `ui_compose`, tab panel, or assistant turn (with compatible `sessionTarget`) into a single shared submission so users can answer in any order and confirm once to send all selected answers together instead of dropping the other choices, and updated system guidance to preserve the host's native `ask_user_question` tool for blocking mid-turn clarifying interviews (#125).
- Enforced a native parent-side confirmation bar below widget iframes for `Bridge.sendPrompt` (requiring a trusted parent click on **Send**, fast-failing non-click calls inside the iframe bootstrap, preventing duplicate overwrites, syncing scoped dark-mode theme tokens into widget frames, and providing localized `en`/`zh` labels, 44px coarse touch targets, sticky positioning, and safe focus/live-region handling) (#121).
- `Form` number fields now pass positive `step` values to the input and validate fractional steps (such as `2.5` with `step: 0.5`) using exact decimal arithmetic, anchoring an omitted `min` to a finite `default` or `0` (#118).
- Recognized DSH `0.3.0` structured tool cancellation error codes (`ABORTED`, `ABORTED_BEFORE_DISPATCH`) alongside `interrupted` in `client-src/types/dsh.ts`, and updated E2E Plugin Manager detection to wait dynamically for `[data-plugin-panel]` (#117).
- Prevented horizontal overflow on narrow viewports (720px / 480px / 360px) via `overflow-wrap: anywhere`, wrapping badges, and flex `min-width` guards (#113).
- Added `referrerPolicy="no-referrer"` to `GeoMap` tile images so map tile requests do not leak the host `Referer` header (#112).

### 中文

#### 新增

- `Form` 新增 `localOnly: true` 模式，适用于实时计算器与筛选器：保留字段绑定和状态，不渲染提交按钮或 `<form>` 包裹层，并在该模式下拒绝 `prompt`、`submitLabel` 和 `sessionTarget` (#120)。
- 兼容 DeepSeek Harness `0.2.3` 与 `0.3.x`：将 `@deepseek-ai/dsh` / `@deepseek-ai/dsh-llm` peer 范围放宽至 `<0.4.0-0`（含 `0.3.0`–`0.3.2` 预发布版本）、`@deepseek-ai/cordis` 覆盖 `4.2.0`–`4.3.0` 预发布版本，并在 `src/compat.js` 与 `bin/cli.mjs` 中为 DSH `0.2.3-alpha.2+` / `0.3.x` 严格校验 `^24.22.3 || >=26.13.1` Node.js 版本范围 (#117)。
- 新增 `npx deepseek-harness-intelligent-ui diagnose [--out diagnostics.json]`，通过白名单序列化 profile 清单与 `cordis.patch.yml`、加固共享脱敏逻辑（`src/redact.js`）以及 fail-closed 零泄露自检，导出用于 Bug 报告的脱敏诊断包 (#110, #116)。
- 建立 9+1 Stitch Loop 质量信号底座（`.stitch/loops.json`、`.stitch/baseline.json`、`.github/workflows/stitch-signals.yml`）并新增脱敏诊断 Issue 模板（`.github/ISSUE_TEMPLATE/bug-diagnostics.yml`）(#110)。

#### 变更

- 将 `client-src/theme.ts` 统一为宿主卡片、便携渲染器与沙箱 Widget 的浅/深双主题设计 Token 单一事实来源，采用 WCAG 2.2 AA 调色板、显式根背景层及一致的单色主按钮悬停样式 (#115, #119)。
- 将共享状态版本号通知与组件私有状态写入解耦，并缓存树/节点校验结果与 `RenderEnv`，避免 `Table` 搜索、排序、翻页等本地交互触发整树重渲染 (#114)。
- 优化 PR/Nightly CI 缓存策略 (#110)，将 `THIRD_PARTY_NOTICES.md` 中的 `idiomorph` 版本对齐为 `0.8.0` (#111)，更新 `CONTRIBUTING.md` 以匹配当前必需检查、自动化工具、Node.js 范围、Stitch Loop 信号与 Bug 提交流程 (#122)，并下架自建 AI Issue Labeler 工作流与 `.github/automation/` 脚本 (#123)。

#### 修复

- 当同一个 `ui_render`、`ui_patch`、`ui_compose`、标签页或助手回合中出现多个 `sessionTarget` 兼容的 `Choice` 卡片时，自动合并为统一的提交栏：用户可按任意顺序作答并一次确认发送全部已选答案，避免遗漏其余选项；同时更新系统提示，明确回合中阻塞式澄清提问继续使用宿主原生 `ask_user_question` 工具 (#125)。
- 为 Widget 的 `Bridge.sendPrompt` 增加原生宿主侧确认栏（位于 iframe 下方，发送前必须经过宿主侧可信点击确认，并在 iframe 引导脚本中快速拒绝非点击调用、禁止并发覆盖、向 Widget 同步作用域深色主题 Token，支持中/英文本地化、移动端 44px 触控目标、吸底定位及安全的焦点与无障碍播报管理）(#121)。
- `Form` 数字输入框现正确透传正数 `step` 属性，并使用精确十进制算术校验小数步长（如 `step: 0.5` 下的 `2.5`）；未设置 `min` 时以有限 `default` 或 `0` 作为基准 (#118)。
- `client-src/types/dsh.ts` 新增识别 DSH `0.3.0` 结构化工具取消错误码（`ABORTED`、`ABORTED_BEFORE_DISPATCH`），并更新 E2E Plugin Manager 检测逻辑以动态等待 `[data-plugin-panel]` 加载完成 (#117)。
- 通过 `overflow-wrap: anywhere`、徽章折行与 Flex `min-width` 约束，修复窄视口（720px / 480px / 360px）下的水平溢出问题 (#113)。
- 为 `GeoMap` 瓦片图片设置 `referrerPolicy="no-referrer"`，防止地图瓦片请求泄露宿主 `Referer` 请求头 (#112)。

## [0.2.17]

### Added

- Catalog `Mermaid` delayed loading state inside `LibFrame` (#101, #103): shows a localized (`en` / `zh`) loading indicator (`Rendering diagram…` / `正在渲染图表…`) inside the sandboxed iframe after a 180 ms delay so fast/offline renders never flash, preserves the existing SVG across `UI.onTheme` redraws with sequence-guarded concurrency, and cleanly removes the indicator on render or `Static fallback`.

### Changed

- Raised the `compat` job `timeout-minutes` in `.github/workflows/ci.yml` from `30` to `45` so uncached Windows DSH installs do not hit the 30-minute cutoff (#104).
- Updated `devDependencies` (`puppeteer-core`, `tar`, `vitest`) (#102).

### Fixed

- Updated E2E PTC `run_code` mock snippets in `scripts/e2e/mock-deepseek.mjs` to emit `console.log((await tools.ui_*(...)).summary);` without top-level `return` or variable redeclarations, restoring compatibility with DSH `0.2.3-alpha.2` (`scoped-repl` + `discardCompletion: true`) alongside `0.2.2` (#104).

## [0.2.16]

### Added

- Issue #93 catalog component packages and upgrades (#95):
  - Nine new built-in components (39 total): `Accordion`, `Steps`, `KeyValue` (1–3 columns, computed-aware), `EmptyState`, `FollowUp` (suggested next prompts in current or new sessions), `Sources` (cited https links), `Segmented` (shared-state selector driving `computed` formulas), `Calendar` (day/week/agenda views with explicit IANA time zones), and `Audio` (https audio player with `mediaAllowedOrigins` / offline fallback).
  - Upgraded `Chart` with horizontal bars (`hbar`) and `radar`, `Choice` with multi-select (`multiple`, `minSelect`, `maxSelect`) and `chips` variant, and `Form` with `switch`, `tags`, `daterange` and searchable `select` fields.
- DeepSeek Harness `0.2.2-rc.2` – `0.2.2-rc.5` (`latest`) compatibility verification (`src/compat.js`, `docs/compatibility.md`): added `0.2.2-rc.2`, `0.2.2-rc.3`, `0.2.2-rc.4` and `0.2.2-rc.5` to `TESTED_DSH_VERSIONS`, verified install smoke tests on all four and full browser E2E (including PTC `17a`/`17b` and `e2e:extensions:dsh`) on `0.2.2-rc.4` and `0.2.2-rc.5` (local Windows + 3-OS GitHub Actions CI).

### Changed

- CI streamlining and Node 24 engine alignment (#97):
  - `.github/workflows/ci.yml` (`compat`) and `.github/workflows/release.yml` (`verify-published`) now run DSH `0.2.2+` (`latest`/`next`/`alpha`) on Node 24 (matching DSH `>=24.9.0`), keeping Node 22 for legacy pinned `0.1.7-rc.2` and `0.2.0-rc.1`.
  - Standalone non-DSH browser suites (`e2e:controlled`, `e2e:security`, `e2e:extensions`) run once per OS inside `test · <os> · node 24` instead of repeating across every `compat` matrix cell.
  - Streamlined pull-request `compat` jobs (moving non-gating `next`/`alpha` and legacy Windows cells to nightly, manual and release workflows) while keeping the full 3-OS × all-DSH matrix on nightly and release tags.
- Synchronized `README.md`, `README.zh-CN.md`, `CONTRIBUTING.md`, `docs/compatibility.md` and `docs/controlled-data-actions.md` with the 39-component catalog, `ui_compose`, `enableCompose`, `lenientValidation`, linked fields and streamlined CI checks.

### Fixed

- Core, portable and client catalog fixes (#98):
  - `src/portable/artifacts.js`: `projectNativeUiEvents` now consumes validated `meta.normalized` for `ui_render` and `ui_compose` so `lenientValidation`-normalized UIs are preserved for portable/remote clients instead of being silently dropped.
  - `src/plugin.js` & `src/tools/patch.js`: always pass `config` to `createUiSessionProjection` and `collectUis` even when `enableCompose: false`, keeping `lenientValidation`-normalized `ui_render` UIs patchable.
  - `src/compose/compose.js`: `compositionFieldKeys` now reads top-level `Form`/`Segmented` fields when `lenientValidation` is enabled so cross-block `computed` formulas resolve sibling lifted inputs.
  - `client-src/catalog/components.tsx`: `FollowUpCard` passes per-chip launch recovery keys (`${nodeId}#${item.id ?? index}`) so clicking a second `sessionTarget: "new"` chip no longer collides in `new-session.ts`.
  - `client-src/catalog/Chart.tsx`: `Radar` preserves `maxVal = 0` for all-`<= 0` series instead of replacing `0` with `1`, and `PieLegend` clamps negative values with `Math.max(0, v)` to match slice arcs.
  - `client-src/catalog/Calendar.tsx`: resolves mixed date-only `start` + datetime `end` (including offset timestamps) consistently with Host `checkCalendar`, clamps inverted date-only spans, and guards non-array `hiddenGroups` state on legend buttons.
  - `client-src/styles.ts`, `src/tools/render.js`, `src/config.js`: added `.diui-compose-salvaged` styles for salvaged Markdown prose in `ComposeView`, clarified `Table.filterValue` (`{{id}}`) vs `$computed` targets in `ui_render`, and listed `Audio` in `mediaAllowedOrigins` descriptions.
- E2E reliability and DSH 0.2.2+ test coverage (#97): eliminated the `13j` YouTube iframe focus-steal flake and `7a` stop-generation race, stripped DSH 0.2.2+ injected runtime/system-reminder blocks in `mock-deepseek.mjs`, fixed DSH 0.2.2+ PTC (`17a`/`17b`, fail-closed `>= 0.2.2-0` SessionProjection gate) and Plugin Manager (`18`) E2E selectors, and adapted `tests/compat.test.js` for `dsh-app-boot@0.2.2` `issue.requirements`.

## [0.2.15]

### Added

- Validation resilience and `lenientValidation` setting (`src/config.js`, `src/catalog/catalog.js`, `src/compose/compose.js`, `src/tools/render.js`, `src/tools/compose.js`, `src/catalog/patch.js`, #92):
  - `Grid` now natively accepts `props.gap` (`0–64` pixels) and renders it as grid gap in `client-src/catalog/components.tsx`.
  - Harmless decorative props (`Divider.props.orientation`, `Card.props.bordered`, `Table.props.striped`, etc.) and model note fields (`blocks_note`, `_comment`, `Timeline.props.items[].id`/`key`) are downgraded to warnings instead of rejecting the entire call.
  - Validation errors on `unknown prop`, `unknown field`, missing `required` props and leaf-node `children` (`Timeline cannot have children`) now include the component's allowed schema, suppress cascading `unknown id` errors for leaf `children`, and emit concrete `Suggested fixes:` with copy-pasteable JSON examples.
  - New `lenientValidation` plugin configuration (default `true`): automatically normalizes deterministic, lossless model schema mistakes in two passes — missing `id` from `key`/`name` aliases, top-level declared props, `Choice.props.options[].sessionTarget`, `Alert.props.items` to `props.text`, and leaf `Timeline.children` to `props.items` — while still rejecting unrecoverable structure errors, unknown arbitrary props, duplicate IDs, and prototype-pollution keys. Normalized trees are deep-cloned (compatible with frozen `Object.freeze` arguments in DSH 0.2.2) and propagated as lossless JSON via `presentationMeta.normalized` to `RenderView`, `ComposeView` and `ui_patch`.
- Streaming incremental block preview and failure prose salvage for `ui_compose` (`client-src/stream/partial-json.ts`, `client-src/compose/blocks.ts`, `client-src/compose/ComposeView.tsx`, #92):
  - `scanArray` now exposes the trailing in-progress object (`partialObject`), allowing `readComposeBlocks(raw, true, true)` to incrementally render the in-flight `markdown` or `catalog` block while streaming instead of showing an empty `0 blocks` skeleton until the first block closes.
  - When a `ui_compose` call is refused in strict validation mode (`lenientValidation: false`), `ComposeView` preserves and renders all closed Markdown prose blocks (`.diui-compose-salvaged`) above the validation diagnostics instead of discarding the entire answer.
- Real-model evaluation schema metrics (`scripts/eval/api-stage.mjs`, `scripts/eval/report.mjs`, #92): records per-case `firstAttemptValid`, `invalidCalls`, `retries` (`countSchemaRetries`) and `recovered`, and aggregates `summary.schema` (`uiCases`, `firstAttemptPassed`, `firstAttemptRate`, `recovered`, `totalRetries`) in JSON and Markdown reports.

## [0.2.14]

### Added

- DeepSeek Harness 0.2.2+ compatibility and Programmatic Tool Calling (`ptc` preset) support:
  - `@deepseek-ai/cordis` peer range now covers `4.1.x` and `4.2.x` (`~4.0.4 || >=4.0.5-alpha.0 <5.0.0-0 || >=4.0.6-0 <4.0.6 || >=4.1.0-0 <4.1.0 || >=4.2.0-0 <4.2.0`), and `@deepseek-ai/dsh` / `@deepseek-ai/dsh-llm` peer ranges include `0.2.2-rc.1` (`latest`) plus `0.2.3` and `0.2.4` prereleases. `TESTED_DSH_VERSIONS` adds `0.2.1-rc.5`, `0.2.2-alpha.3` and `0.2.2-rc.1`; verified against both `@deepseek-ai/dsh@0.2.2-rc.1` and the upstream `master` source build (`fcc0ad4621`).
  - `client-src/turn.ts` (`uiTurnDefinition`): correlates nested PTC `tool/ptc-dispatch` sub-calls to their owning Turn via `rootCallId`, so UIs generated inside `run_code` (`await tools.ui_render(...)`, `await tools.ui_patch(...)`, `await tools.ui_render_widget(...)`, `await tools.ui_compose(...)`) render in `TurnTail` beneath the reply instead of disappearing when `run_code` folds into the process disclosure.
  - `src/catalog/patch.js`, `src/tools/patch.js` and `src/plugin.js`: registers a host-only `SessionProjection` (`intelligent-ui.catalog-uis`, `stateVersion: 1`) on `ctx.sessionProjections` that incrementally folds both native `tool/call`+`tool/result` and PTC `tool/ptc-dispatch` events without calling deprecated synchronous `Session` event readers, allowing `ui_patch` to update UIs created in `ptc` sessions and across `/compact` compaction while falling back to `session.deriveMessages()` on older hosts.
  - `src/portable/artifacts.js` (`projectNativeUiEvents`): projects settled `tool/ptc-dispatch` sub-calls alongside native tool calls for portable renderer clients.
- Declarative computed fields, Phase 1 (engine + protocol, #84): a `ui_render` payload may carry a root-level `computed` array of `{ id, expr, format? }`. Expressions are compiled by the same zero-`eval` recursive-descent compiler as `Plot`, now extended with `<`, `<=`, `>`, `>=`, `==`, `!=`, `&&`, `||` and unary `!` (precedence `||` < `&&` < equality < comparison < `+ -` < `* / %` < unary < `^`), and compiled closures are memoized in a 500-entry LRU cache. New `src/catalog/computed.js` collects dependencies, topologically sorts them, detects cycles (`Cyclic dependency: a -> b -> a`), isolates per-formula errors (a failure only poisons its downstream), and formats results with `Intl.NumberFormat` (`currency` / `percent` / `decimal`). Fields gated away by `when` are passed as `hiddenFieldKeys` and treated as empty, so a hidden input can never feed a phantom total. `catalog` accepts `$computed` references in `Progress.value` and `Chart` series values, `{{id}}` interpolation in string props, `Table.filterField`/`filterValue`, and `bindKey` on `Form` and its fields; the Host validates ids, duplicate names, reserved names, expression syntax, formats and unknown references.
- Declarative computed fields, Phase 2 (client state sharing and component linkage, #84): one `ui_render` or `ui_compose` answer now behaves as a single reactive surface, entirely in the browser. A `bindKey` without a `<nodeId>:` prefix is a shared variable stored at the root call id (`client-src/state.ts: rootCallId`, so `comp-1#controls` and `comp-1#report` read and write the same `threshold`), while component-private keys (table page/sort, open tab, form values, widget state) stay in their own block bag; listeners attached to a block hear both scopes. `Form` publishes a bound field as soon as it mounts and again on every edit, so a slider drives the rest of the answer without a message to the model. `RenderView`, `ComposeView`, `PatchView` and the portable renderer collect the tree's form fields, evaluate `computed` (a composition merges all blocks' arrays into one scope, so block 2's formula may read block 1's field) and hand the result to every component through `RenderEnv.computed`: `Progress.value` and `Chart.series` take real numbers, `{{id}}` text is interpolated with the formatted value, and `Table` filters live on `filterField` + `filterValue` (`">= 50"`, `"!= Gold"`, or a case-insensitive substring). Patches carry `computed` across versions, and the Host validates composition formulas against the whole answer's field scope.

### Fixed

- Windows smoke and E2E runner (`scripts/e2e/dsh-web.mjs`, `scripts/ci/smoke.mjs`): creates `--dsh-home` before invoking `spawnSync` (avoiding `cmd.exe ENOENT` when `--dsh-home` points to a new directory on Windows) and stages deep-path local `.tgz` archives inside `dshHome` so pnpm's store index filename stays well under the Windows 260-character `MAX_PATH` limit.
- Declarative computed fields, third review pass (#84): removing a block's only input now clears the total its sibling formula reads instead of leaving the last edit behind. `ComposeView` stops collecting bindings from a block a `ui_patch` superseded (that block is a pointer; its inputs are not on the page), a new `client-src/catalog/live-scope.ts` registry records which shared keys the mounted surfaces actually publish and which they retired, and `PatchView` reads a `scope` key only when a live input still backs it — a key a sibling block keeps publishing stays readable even when this version retired it, and a key no input produces is never read back as a phantom. `ComposeView` finds a patched block's surviving inputs through the same registry, so a sibling formula keeps following them. A block patch may no longer introduce a new `Form` field key: a name the answer does not already share could collide with a sibling block's `computed` id, which the patched block cannot see, so `applyPatch` refuses it (snapshots now carry `computedIds` so the error names the colliding id) instead of leaving one name pointing at two values.
- Declarative computed fields, second review pass (#84): state bags have no prototype and every read is an own-property read, and the evaluated field dictionary is built with `defineProperty`, so a field named `constructor`, `toString` or `__proto__` starts from its default and edits correctly instead of answering from `Object.prototype` (the initial total read 0) or setting the dictionary's prototype. `validateTree` rejects a form-level `bindKey` on a form with several fields, which names one value for several inputs and left the formula variable permanently empty; the check is whole-tree, so the renderer still draws an accepted UI instead of blanking the node. A patched composition block keeps publishing into the answer-wide field pool even when none of its own formulas reads its fields (`useComputedContext` takes the block's `scope`), so editing a control in a `ui_patch` card again drives a sibling block's formula. A patch reports `staleFields` — scope keys whose publishing `Form` this version removed or renamed — and `PatchView` no longer reads their pooled value back as a phantom for an input that is gone. The portable projection validates a patched catalog block against its composition's field scope, so a host-approved cross-block formula patch reaches the artifact instead of being silently dropped.
- Declarative computed fields, review pass (#84): `resolveComputedProps` defines own properties instead of assigning, so a JSON `__proto__` key can no longer become the prototype of the resolved props, and prop validation (plus every `key in obj` check) uses own-property tests, so `__proto__`/`constructor` are reported as unknown props instead of passing through the prototype chain. Evaluation dictionaries (`values`, `formatted`, `errors`, dependency tables) have no prototype, so ids named `constructor`, `toString` or `__proto__` compute normally instead of reading as an already-reported error, and expression variables never read an inherited member. The portable renderer collects bindings from a declarative artifact's own tree (a plain Form was ignored, so its formulas showed 0); binding collection and all four surfaces follow root reachability, so an unreferenced Form no longer feeds a phantom total, and a patched composition block keeps the sibling field scope (`scope`) of its snapshot. A single-field `Form` publishes through its form-level `bindKey`, and a field that declares `bindKey` also publishes its `name` alias (the Host accepts either in a formula). `ui_compose` rejects a computed id declared by two blocks instead of silently resolving it to the first. A `dataRef` `Table` applies `filterField`/`filterValue` before paging, counting and export. `Chart` leaves a failed or missing value as a gap (no bar, broken line, `—` in the tooltip) instead of plotting 0. `ui_render` and `ui_compose` publish `computed` in their parameter schemas and descriptions.

## [0.2.13]

### Added

- Portable UI renderer multilinguality: supports `host.locale` and `renderer.setLocale(lang)` (e.g. `zh-CN`, `en-US`), translating declarative UI toolbars, options, and actions via built-in localization dictionaries instead of defaulting strictly to English.
- Detailed validation error diagnostics: surfaces specific schema validation errors (`treeValidation.errors`) on invalid UI definitions to help locate incompatible fields instead of generic `Unsupported or invalid UI definition`.

### Fixed

- Table caption unescaping: automatically decodes HTML entity strings (`&gt;`, `&lt;`, `&amp;`, `&quot;`) in table captions emitted by LLM outputs.

## [0.2.12]

### Added

- `Video`: a YouTube (`watch`, `youtu.be`, `shorts`), Bilibili (`BV…`, with `?p=`) or Vimeo page link plays in the platform's official embed player (YouTube via `youtube-nocookie.com`), which is loaded only after the user presses play; the player URL is rebuilt from a validated id, never copied from model input, and the frame is sandboxed without top navigation. A direct https `.mp4`/`.webm` file plays with native controls and `preload="metadata"`. Optional `title`, `poster`, `caption`, `credit`/`creditUrl`, `start` (seconds) and `aspectRatio`. An "Open on …" / "Open original video" link is always shown, and a file that fails to load is replaced by an explanation. The Host rejects non-https sources and platform links without a playable id. Follows `mediaAllowedOrigins` and the offline package's no-remote-media rule.

- `Image` and `Gallery` (1–24 photos): absolute https sources only (no `http:`, `data:`, relative or credentialed URLs, checked by the Host), loaded lazily with `referrerpolicy="no-referrer"`; required `alt` text, optional `caption` and `credit`/`creditUrl`. Tapping opens a modal full-size viewer (`<dialog>`, focus starts on Close, arrow keys and buttons step through, Escape closes). A photo that fails to load is replaced by its description, the reason and an "Open original" link; the rest of the gallery is unaffected. New live setting `mediaAllowedOrigins` restricts sources to listed origins; the offline package never loads remote media, even for replayed results.

- `Map`: places on a Web Mercator map with markers (WGS84 `lat`/`lon`, optional `group` colours with a toggleable legend and a `note` per place), routes as `[lat, lon]` point lists (straight segments, `dashed` for itinerary sketches; drawn the short way across the antimeridian), drag/keyboard panning, zoom buttons, `+`/`−`, double-click and Ctrl+wheel (the page scroll is never captured), a scale bar, and a place list with a details panel. View and selection survive remounts and reloads. Works offline with a built-in Natural Earth world outline; set `mapTileUrl`, `mapTileAttribution` and `mapTileMaxZoom` to use a raster tile basemap, which falls back to the outline when tiles cannot load. The Host rejects out-of-range or swapped coordinates, duplicate ids and oversized data (500 markers, 50 routes, 5,000 route points).

## [0.2.11]

### Changed

- Supports DeepSeek Harness 0.2.1-rc.3, 0.2.1-rc.4 (`next`) and 0.2.2-alpha.2 (`alpha`). The `@deepseek-ai/dsh` and `@deepseek-ai/dsh-llm` peer ranges now list the 0.2.2 prereleases, and the `@deepseek-ai/cordis` peer range the 4.0.6 prereleases, so ordinary npm co-installation agrees with DSH's own compatibility gate. Install smoke test, the full browser E2E (43 checks) and the DSH extension E2E pass on all three; no runtime changes were needed.

## [0.2.10]

### Changed
- Widget policy settings (`cdnAllowlist`, `allowNetwork`, `maxWidgetHeight`, `maxWidgetBytes`, `sendPromptMaxChars`, `openLinkAllowedOrigins`) are now live settings: they can be edited from the official settings forms, including DeepSeek Harness Remote clients, and apply to the next tool call without reloading the plugin.
- Settings descriptions are available in Simplified Chinese.

### Security

- Separated popup, top-navigation, form and download probes in the sandbox audit. A form check now requires an actual CSP violation and no request; download checks use browser events with a positive control. Cross-origin download links can still issue self-navigation requests even when saving the response is blocked.
- Widget sandbox boundary audit ([#19](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/issues/19)), with the measured matrix in [docs/widget-csp-audit.md](docs/widget-csp-audit.md) and a regression suite in `npm run e2e:security` covering every resource type and request channel (`img`, `script`, `style`, `font`, `media`, `fetch`, XHR, WebSocket, `EventSource`, `sendBeacon`, `<a ping>`, `iframe`, `object`, form, download, popup, navigation).
- **Fixed:** host messages now use a document-bound `MessageChannel` established by the bootstrap before generated code. A navigated document cannot receive host RPC results, HTML or theme updates, even if it delays its `load` event indefinitely. A later iframe `load` still removes foreign UI; it is a best-effort visual signal, not the data boundary. Rebuilds rotate credentials and reset lifecycle in a layout effect; stale async replies cannot reach a new channel. Self-navigation itself and data in its initial URL remain possible.
- Documented that `allowNetwork=false` stops script-visible network access (`fetch`, XHR, WebSocket, `EventSource`, `sendBeacon`, `<a ping>`) but not resource-element requests to an **allowlisted** origin, and that this implementation emits origin-only CSP sources without path restrictions. The `allowNetwork` setting description says so, and an empty `cdnAllowlist` remains the way to block external resource requests, but cannot stop self-navigation.

## [0.2.9]

### Fixed

- `ui_render` and `ui_compose` catalog blocks: the tool schema and description now say that the top-level `root` field is required, and a call without it gets an error that says how to fix it. In real-model runs DeepSeek models often named the first component `"root"` but left out the `root` field, so the first call was refused and had to be retried ([#62](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/pull/62)).
- Release publication verification: wait up to 10 minutes (30 attempts) for npm registry propagation to avoid false-alarm verification failures ([#56](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/pull/56)).
- Evaluation routing: guard against missing chart properties and empty block lists, accept local OpenAI-compatible HTTP endpoints via `DEEPSEEK_EVAL_ENDPOINT`, and judge delivery on inline widgets instead of workspace tool calls ([#59](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/pull/59), [#61](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/pull/61)).

### Added

- [docs/presentation-routing.md](docs/presentation-routing.md) records the presentation-routing study for [#58](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/issues/58): rule overlaps, four comparable projects, and a real-model A/B (DeepSeek V4.1 Flash, 3 runs × 39 cases) in which a rewritten decision-order guidance did not route better than the current one (114/117 vs. 111/117 routed correctly), so the current guidance is kept ([#64](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/pull/64)).
- Real-model evaluation group F: paired presentation-routing cases for [#58](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/issues/58). Each pair keeps the topic and changes only the task, so a prompt cannot score well by always or never drawing UI; the whole answer is judged (explanation, code, interaction, the user's own data), not just the tool name. Categories `no-ui`, `needs-ui` and `update` report the unnecessary-UI rate, the missed-UI rate and follow-up edits separately. API cases also record prompt and completion tokens ([#59](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/pull/59)).
- Storefront screenshots manifest: `screenshots.json` declares the showcase screenshots and order for plugin markets like `dshmarket`.
- [CONTRIBUTING.md](CONTRIBUTING.md) guide covering development setup, the committed-bundle rule, test layout, required CI checks, translations, PR automation, and release integrity rules ([#57](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/pull/57)).

## [0.2.8]

### Added

- `ui_compose`: one answer whose ordered blocks interleave markdown prose with the existing declarative catalog and the existing sandboxed widget, for analysis, teaching and sectioned reports where UI must sit between paragraphs ([#48](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/pull/48)). Blocks reuse the existing validators, renderers and sandbox; each catalog block is patchable in place as `<composition uiId>#<block id>`, and block-level session identity keeps same-named components in different blocks independent. The finished composition is shown beneath the reply with a "Copy text" action, and the portable renderer accepts a `composition` artifact. New `enableCompose` setting (default on).

- `Choice` single-choice card with "Continue in this session" / "Start new session", and Button `sessionTarget: "new"` to start an independent Agent session in the same workspace, so a decision can be confirmed without typing.

### Changed

- CI runs the full macOS matrix only nightly, on demand and for releases; pull requests and pushes to `main` cover every other cell ([#49](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/pull/49)).
- Repository automation: new issues are classified with existing labels, and pull requests receive a Chinese static review bound to the reviewed commit ([#50](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/pull/50), [#51](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/pull/51), [#54](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/pull/54)). The bots run trusted default-branch code only, read PR content through the API, review in batches so no file is dropped, and never approve or merge.
- The 0.2.7 changelog described `ui_compose` before it shipped; it is released for the first time here.

### Fixed

- Composition state is restored from history only when the receipt and capability checks passed, so a rejected composition cannot become a patchable UI after a reload.
- Retrying a patched block reuses its original session instead of creating a second one, and widget runtime errors are surfaced in both the DSH client and the standalone renderer.
- The option picker no longer draws a full-row focus ring, and choosing an option focuses the action instead of the row.

## [0.2.7]

### Added

- `ui_compose`: one answer whose ordered blocks interleave markdown prose with the existing declarative catalog and the existing sandboxed widget, for analysis, teaching and sectioned reports where UI must sit between paragraphs. Blocks reuse the existing validators, renderers and sandbox; each catalog block is patchable in place as `<composition uiId>#<block id>`. New `enableCompose` setting (default on). The finished composition is shown beneath the reply with a "Copy text" action, and the portable renderer accepts a `composition` artifact. Guidance now routes prose-heavy answers here while keeping dashboards terse.

- `Choice` single-choice card with "Continue in this session" / "Start new session", and Button `sessionTarget: "new"` to start an independent Agent session in the same workspace ([#39](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/pull/39)).
- `Table` data-grid options ([#17](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/issues/17)): typed sorting (numbers, ISO 8601 dates, booleans; empty values last), `columnTypes`, `searchable`, `filterable` (per-column contains / min-max ranges, AND-combined), `pageSize` for inline rows, and `exportable` CSV/Markdown of the filtered, sorted rows. All local; nothing is sent to the model. Interaction state survives remounts and reloads.
- CSV export is RFC 4180 with a UTF-8 BOM and neutralises spreadsheet formula injection (`=`, `+`, `-`, `@`, TAB, CR); Markdown export escapes table syntax.
- `Scatter`: continuous x/y observations with axis labels and units, per-series legend toggles, nearest-point hover, tap and arrow-key inspection; points missing a coordinate are hidden and counted. Laid out at the card's real width so axis text stays readable on phones. Up to 2,000 points.
- `Heatmap`: category × category matrix with sequential or zero-centred diverging scale, optional fixed `min`/`max`, a colour bar, cell values when they fit, and keyboard/hover/tap cell inspection. `null` cells are drawn hatched as "no data", never as 0. Up to 60 × 60 cells.
- Code and structure viewers: `CodeDiff` (multi-file, before/after text diffed in the browser or a unified `patch`; line numbers, +/- counts, expandable unchanged context, large files collapsed), `FileTree` (slash paths with status badges and notes, keyboard expand/collapse) and `JsonView` (collapsible tree with `$.a[0].b` paths and copy path/value). All content is rendered as text; nothing is read from disk or executed. Size and depth limits are validated by the Host.
- `Chart`: keyboard focus with arrow/Home/End/Escape stepping through categories, tap-to-inspect on touch screens, and `exportable` data export. Bound `dataRef` tables and charts can export too. Charts are laid out at the card's real width, so axis labels stay legible on phones and fewer x labels are shown when space is short.
- Browser E2E checks 13a–13g for the new components (filters, CSV contents and formula neutralisation, scatter hover, heatmap keyboard, CodeDiff as text, no model calls); `E2E_DATA_ONLY=1` runs only them.
- `docs/component-roadmap.md`: what #17 shipped, and design proposals for `Map` and `Calendar`.
- Per-feature demo videos in the README (Choice, data grid, Scatter/Heatmap, CodeDiff/FileTree/JsonView), recorded live in the DSH desktop app with DeepSeek models through magpie. `npm run demo:features` re-records them: `scripts/demo/record-features.mjs` drives the desktop app over the DevTools protocol and `scripts/demo/camera.mjs` renders a camera that follows the cursor, holds between actions and fast-forwards model waits.

### Changed

- The guidance points the model at the new components (Choice for picking between alternatives, data-grid options for explorable tables, Scatter, Heatmap, CodeDiff, FileTree, JsonView) instead of prose, Tabs or custom widget JavaScript. With DeepSeek-V4.1-Flash in the DSH desktop app, a price/rating question produced a Scatter and a function comparison a CodeDiff on the first try.
- Interaction state that guards a side effect (starting a new session) is written durably: if browser storage is unavailable the action fails before creating anything, so a retry after reload cannot start the task twice.
- The README was reorganized: stale sections removed, an Extending section and a documentation index added, and the feature tour videos embedded.

### Fixed

- CI: Windows browser jobs no longer fail intermittently. Every real-browser script launches Chrome through one helper that uses a fresh profile directory per attempt and retries ("The browser is already running for …"), and first navigations get 60 s with one retry instead of 10 s.

## [0.2.6]

### Added

- Catalog API v1 for trusted third-party components: namespaced manifests, strict shared props schemas, version checks, React renderers, disable/uninstall lifecycle, and safe fallback in streamed, patched and portable UIs. See `docs/component-extensions.md`.
- Public schema-inferred TypeScript declarations and a runnable GitDiffViewer extension template.
- README npm download badges.

### Fixed

- Extension validation and offline package verification now agree on what an extension package must contain.

### Changed

- Bundled React and React DOM 19.3.1; dev tooling bumps (puppeteer-core 25.14.0, vitest, pnpm/action-setup 6.1.0). CDN-pinned widget libraries (KaTeX, Mermaid, Three.js, D3, Chart.js, canvas-confetti) are excluded from Dependabot so online and offline versions stay in lockstep.

## [0.2.5]

### Added

- Controlled data binding and action bridge for trusted hosts ([#15](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/issues/15)): Table/Chart `dataRef` share one host-registered dataset with local search, filter, sort and paging; action Buttons and `Bridge.invokeAction` call allowlisted, schema-checked host actions only after a native click, with host authorization and write confirmation. Exported as `deepseek-harness-intelligent-ui/controlled`. See `docs/controlled-data-actions.md`.
- Optional offline browser-resource tarball (`npm run build:offline`) for Math/KaTeX fonts, Mermaid, Three.js/OrbitControls, D3, Chart.js and canvas-confetti ([#18](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/issues/18)). Exact locked versions, upstream licenses, checksums, size budgets, Host capability guidance and network-isolated Chromium regressions. Default online installation stays compatible.
- Explicit static fallback status for unavailable Math/Mermaid libraries.

### Fixed

- Action Buttons no longer fail when DSH Web is served over plain HTTP (e.g. a LAN address), where `crypto.randomUUID` is unavailable.
- A widget rebuilt while an action was running no longer loses its newly staged action request.
- CI: the plain-answer E2E check waits for the answer itself; the release workflow waits up to 5 minutes for registry, tarball and attestation propagation.

### Compatibility

- Tested with DSH 0.2.1-rc.2 (`next`) and 0.2.1-alpha.5 (`alpha`) on cordis 4.0.5; CI adds a non-gating `next` column.

## [0.2.4]

### Added

- `ui_patch`: change a UI shown earlier in the conversation by component id (`setProps`, `replaceNode`, `insertChild`, `removeNode`) instead of re-sending the whole tree ([#14](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/issues/14)). `ui_render` results now report the UI's `uiId` and version. Patches are atomic, revalidated as a whole tree, version-checked (`baseVersion`; stale patches are refused with the current version), and limited to UIs of the same conversation. The Host rebuilds versions by replaying the session history, so it keeps no state.
- Untouched components keep their interaction state across versions (table sort, tab, form input and submitted lock, Plot sliders). Streaming, refused, failed or stopped patches never replace the previous version; superseded copies collapse to a pointer; a reload restores the latest version.
- Browser E2E: a cross-turn patch scenario against real DSH Web (refusal and retry, in-place bar → line, state kept, reload).
- Real-model quality baseline ([#13](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/issues/13)): `npm run eval:real` runs three separately reported layers: the scripted-model browser E2E, a real-model **API** stage, and a new real-model **browser** stage in real DSH Web + Chrome. It exits non-zero on any failure.
  - API stage: the model sees the plugin's real three tools (now including `ui_patch`) and system guidance. The tools' own `execute()` produces the tool results, so `ui_patch` edits are scored on the UI the user ends up with. Each case records tool choice, first-attempt schema validity versus recovery, and per-criterion checks of the rendered components and data. New cases: two successive chart edits (D3); D2 accepts an in-place patch.
  - Browser stage: plain text, multi-series chart (legend, Q1–Q4, hover), sortable table, form submit → follow-up using the submitted values, Plot sliders, Three.js (non-blank WebGL canvas, drag rotates), stop → regenerate, two in-place edits, Fast 3G with cache off, CDN unreachable, and phone width. Every case runs in a new conversation and records console errors.
  - Timings are recorded per stage: API time per model call, and in the browser first visible preview, complete generation and browser-side execution, each with p50/p95. `--repeat N` gives per-case success rates.
  - The report (`docs/real-model-eval-report.json` + `.md`) records date, model (requested, API-reported and fingerprint), prompt hash, assertion version, environment and failure reasons. It is redacted, and the run refuses to write a report that still contains the key.
  - A manually triggered `Real-model eval` workflow uses the `DEEPSEEK_API_KEY` secret.
- `scripts/eval/edit-demo.mjs` (`npm run eval:demo`) turns the browser-stage recording into a designed demo video, narrated by the DeepSeek whale girl in 26 poses from [Sutera-Diffusus/dsh-whale-musume](https://github.com/Sutera-Diffusus/dsh-whale-musume) (MIT). She switches poses with crossfades to fit each beat (hello, thinking at her laptop, an umbrella for the slow network, tears for a failure, confetti for a success), with motion on top. Each chapter is marked ✓/✗ and the narration follows the real outcome. Every frame is rendered deterministically.
  - The recorder marks non-content spans (new conversations, screenshots, viewport switches) to cut, and holds each case's result on screen for a few seconds.
  - Model waits are sped up; the recording's real-time stopwatch and a speed-factor sticker keep that visible.
- `scripts/eval/gallery.mjs` puts the README screenshots on one uniform 1200×750 canvas.
- Portable renderer for remote clients ([#22](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/issues/22), experimental):
  - `renderer/renderer.js` is a prebuilt, host-neutral WebView bundle (`DshIntelligentUiRenderer.mount(element, host)`) that renders accepted `ui_render`, `ui_patch` and `ui_render_widget` artifacts without DSH Web. It ships in the npm package and is checked in CI and before release.
  - `deepseek-harness-intelligent-ui/portable` exports `projectNativeUiEvents`, which turns native Session events into artifacts.
  - Widget errors inside the sandbox are reported to the remote client.
  - See [docs/portable-renderer.md](https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/blob/main/docs/portable-renderer.md).

### Fixed

- Browser E2E: the dark-theme check polls until the host card and the widget frame have both switched, instead of measuring after a fixed 1.2 s. The nightly `dsh latest · macos-latest` job had measured too early.

### Changed

- The guidance prefers `ui_patch` for changes to an existing `ui_render` UI; widgets are still re-rendered in full.
- `Form` fields added by a later version start at their defaults; a `Table` sort on a removed column is ignored.
- The 2026-10-10 real-model report (15/15, including the B3 false positive) moved to `docs/history/` as a labelled historical snapshot. A test now pins that the historical B3 answer fails.

## [0.2.3]

### Changed

- Verified against DeepSeek Harness 0.2.1-alpha.4 (install smoke test and the 24-check browser E2E pass with no code changes). It is now in `TESTED_DSH_VERSIONS`.
- Redesigned both READMEs with animated SVG illustrations (hero, agent routing, widget streaming, security model), a highlights grid, badges, a compatibility table and collapsible sections. `npm run docs:art` regenerates the illustrations.

## [0.2.2]

### Fixed

- npm co-installation with the supported DSH 0.2.0-rc and 0.2.1-alpha lines now uses explicit prerelease peer ranges.
- README installation examples use the 0.2.2 release version, explain the optional `next` tag, and link to versioned documentation and media outside the tarball.

### Changed

- Release reruns verify registry integrity, exact package contents and provenance before reusing a version. GitHub Release assets come from that registry tarball and conflicting assets are refused.
- Release preflight requires the tagged commit to belong to main. Actions use immutable commit SHAs, and publishing can opt into npm Trusted Publishing after account-side setup.

## [0.2.1]

### Changed

- Rebuilt the client bundle with esbuild 0.28 and idiomorph 0.8 (widget DOM morphing). The catalog sources also type-check against React 19 types.
- CI and release workflows use `actions/checkout@v7`, `actions/setup-node@v7`, `actions/upload-artifact@v7` and `pnpm/action-setup@v6`. Browser E2E runs in isolated workspaces and cleans up its processes reliably.

### Fixed

- Real-model evaluation now reads `DEEPSEEK_API_KEY` from the environment, validates requested rendered components and multi-turn data, acknowledges all tool calls, and exits nonzero on failures. Partial runs no longer combine historical results under a new timestamp. API errors and missing messages fail clearly; requests have a timeout.
- Marked the legacy evaluation report's missing-Chart false positive and clarified the limits of API-only evaluation in both READMEs.

## 0.2.0 (development milestone)

### Changed

- **Renamed the npm package to `deepseek-harness-intelligent-ui`** (`dsh-intelligent-ui` belongs to an unrelated project on npm). The bundle row id stays `intelligent-ui`, so existing `cordis.patch.yml` overrides keep working. Remove the old `file:` install with `dsh plugin --profile web remove dsh-intelligent-ui` before installing this one.
- **Supports DeepSeek Harness `>=0.1.7-rc.1 <0.3.0`** instead of only `0.2.0-rc.1`, which DSH refused to install on `0.2.0-rc.2` and later. The peers are marked optional because DSH provides them, so pnpm no longer warns about "missing peers".

### Added

- Live streaming previews on DSH 0.2.1+. DSH 0.2.1 removed the `useToolCallArgumentsPartial` hook that tool views used to receive the streamed arguments. The views now fall back to the call's growing `args` view, so catalog UIs and widgets still render progressively and still survive a stopped generation.
- One-command install from npm: `dsh plugin --profile web add deepseek-harness-intelligent-ui`.
- `npx deepseek-harness-intelligent-ui install | uninstall | doctor`: checks Node, dsh (and that its version is supported), pnpm and the profile, then runs DSH's own plugin manager.
- Cross-platform E2E (Windows, Linux, macOS). It also waits for DSH 0.1.x's delayed first-run notice.
  - Chrome is detected per platform, process cleanup works on POSIX, and `--spec` installs a packed tarball or a registry version.
- GitHub Actions:
  - CI on 3 OSes × Node 22.13/24.
  - A nightly compatibility matrix across DSH versions (install smoke test plus browser E2E).
  - A tag-driven release that publishes to npm with provenance and creates the GitHub Release.

## 0.1.0 (development milestone)

### Added

- Initial release:
  - The declarative component catalog (`ui_render`) and sandboxed streaming HTML widgets (`ui_render_widget`).
  - The `/ui` command and the guidance system-prompt section.

[Unreleased]: https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/compare/v0.2.20...HEAD
[0.2.20]: https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/compare/v0.2.19...v0.2.20
[0.2.19]: https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/compare/v0.2.18...v0.2.19
[0.2.18]: https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/compare/v0.2.17...v0.2.18
[0.2.17]: https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/compare/v0.2.16...v0.2.17
[0.2.16]: https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/compare/v0.2.15...v0.2.16
[0.2.15]: https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/compare/v0.2.14...v0.2.15
[0.2.14]: https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/compare/v0.2.13...v0.2.14
[0.2.13]: https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/compare/v0.2.12...v0.2.13
[0.2.12]: https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/compare/v0.2.11...v0.2.12
[0.2.11]: https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/compare/v0.2.10...v0.2.11
[0.2.10]: https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/compare/v0.2.9...v0.2.10
[0.2.9]: https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/compare/v0.2.8...v0.2.9
[0.2.8]: https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/compare/v0.2.7...v0.2.8
[0.2.7]: https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/compare/v0.2.6...v0.2.7
[0.2.6]: https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/compare/v0.2.5...v0.2.6
[0.2.5]: https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/compare/v0.2.4...v0.2.5
[0.2.4]: https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/releases/tag/v0.2.1
