# RFC：A2UI Route A 架构演进与分阶段实施路线图

- **文档状态**：已采纳（维护者 `@dreamfarer-space` 已在 PR #135 确认采纳 Route A 路线图及 `PR-1` 至 `PR-5` 的取舍顺序，并确认该类 RFC 合入 `docs/`；后续按阶段独立发起代码 PR）
- **关联记录**：已关闭 PR #134（`stitch/feat/a2ui-express-dsl-repair-jm1-66fd88f0-774e-4a40-a5a0-e131ff1c0978`，提交 `a09c16ba`）
- **基线依据**：[`product.md`](../product.md)、[`.stitch/loops.json`](../.stitch/loops.json)、[`docs/component-roadmap.md`](./component-roadmap.md)、[`docs/stitch-loop.md`](./stitch-loop.md)、[`package.json`](../package.json)（当前版本 `0.2.18`）
- **当前产物基线**：`client/client.js` = `584,000 B`（目标预算 `<= 600,000 B`，剩余空间 `16,000 B`）；`renderer/renderer.js` = `746,386 B`（目标预算 `<= 900,000 B`）；默认 npm tarball = `570,580 B`（`557.2 kB`，硬上限 `<= 1,000,000 B`）

---

## 1. 背景与 Route A 架构演进目标

### 1.1 背景与立项原因

`deepseek-harness-intelligent-ui` 当前已具备稳定的 39 种原生声明式组件目录（[`src/catalog/catalog.js`](../src/catalog/catalog.js)）、原位增量补丁（`ui_patch`）、图文混排（`ui_compose`）、声明式 `computed` 本地联动，以及严格沙箱隔离的流式自定义组件（`ui_render_widget`），并运行于 DSH Web、DSH Desktop（Electron）、DSH Remote 与独立便携渲染器（`renderer/renderer.js`）四个终端形态。

已关闭的 PR #134 试图在缺乏设计共识的情况下一次性合入大型 DSL 编译器与有损自动修复模块，暴露出范围过大、缺少真实模型评测依据、放宽工具 Schema、客户端产物超预算以及多处可复现回归缺陷等问题。按照维护者 `@dreamfarer-space` 的评审建议，本 RFC 先行对齐 **Route A** 架构演进的方向、红线边界、缺陷整改准则与小步拆分的独立 PR 路线图；在维护者就关键决策点达成共识之前，不合入任何相关的运行时或协议代码改动。

### 1.2 参考对象与 Route A 演进目标

本路线图参考 `a2ui.open.bot`（即 `CopilotKit/CopilotKit/examples/showcases/a2ui-playground` 及其 `skills/a2ui-catalog/`）在声明式组件目录组织、流式渐进体验、Schema/渲染解耦与高信息密度 UI 表达上的工程实践，但坚持 **Route A（原生轻量演进路线）**——即完全立足于本仓库现有的纯 ESM Host 架构、DSH 扩展点与零构建安装形态，只吸收其经过验证的架构模式，而**不移植外部框架生态**。

Route A 聚焦四个具体演进方向：
1. **更稳健的无损容错**：在不改变既有安全/交互语义与 `lenientValidation` 契约的前提下，仅以极小、可逆的无损归一化减少模型偶发格式偏差导致的整树拒绝。
2. **更平滑的流式首屏体验**：通过轻量级 `BlueprintFrame` 流式骨架/占位机制改善组件树生成阶段的视觉稳定性，严格守住 `streamingCls < 0.05` 与 `client/client.js <= 600,000 B` 预算。
3. **Catalog Schema 与 Renderer 解耦**：在 `src/catalog/catalog.js` 已独立于 React、`renderer-src/index.tsx` 已直接复用 `client-src/catalog/components.tsx` 的 `renderNode` 的基础上，进一步拆分单体目录定义/校验模块与宿主状态/桥接装配胶水，降低双端（`client/client.js` 与 `renderer/renderer.js`）维护耦合，并为后续扩展与按需优化留出空间。
4. **以真实模型数据驱动的可选协议与预设演进**：仅在 `dev` 集真实模型评测显著优于现行 JSON 协议且不突破包体与安全红线的前提下，才评估是否立项 Express DSL、Macro 路由或设计系统预设。

### 1.3 严格外部依赖边界（Non-Goals）

为保持本插件轻量、零构建、可离线与高安全性，Route A 明确以下**绝对禁区**：
- **绝不引入重型外部生产依赖**：严禁将 `@copilotkit/*`、`next`、`zod`、`@tanstack/*`、`maplibre-gl`、LangGraph 或任何外部 UI 组件库/状态框架引入 `package.json` 的 `dependencies`（亦不得通过打包内联将其带入 `client/client.js` 或 `renderer/renderer.js`）。
- **生产依赖保持极简**：`package.json` 的 `dependencies` 继续仅保留 `@deepseek-ai/schemastery` 与 `semver` 两项。
- **不引入外部路由服务或构建期钩子**：所有呈现路由、校验、投影与本地交互继续在 DSH Host 与浏览器本地完成。

---

## 2. 六条不可逾越的红线与资源预算硬约束

任何归属本路线图的后续 PR 都必须严格遵守 [`product.md`](../product.md) 定义的 6 条仓库红线与 [`.stitch/loops.json`](../.stitch/loops.json) 的资源预算；任意一条被突破即直接阻断合并。

| 红线 | 硬性要求 | 校验命令与量化门禁 |
| --- | --- | --- |
| **红线 1：浏览器产物一致性** | 凡修改 `client-src/`、`renderer-src/` 或浏览器端引用的 `src/` 模块，必须执行 `npm run build` 并同步提交更新后的 `client/client.js` 与 `renderer/renderer.js`，保持工作区干净。 | `npm run build && git diff --exit-code -- client/client.js renderer/renderer.js` |
| **红线 2：零构建安装与体积预算** | 禁止在 `package.json` 中添加 `prepare`、`postinstall` 等安装期脚本；生产依赖仅保留 `@deepseek-ai/schemastery`、`semver`；测试/审计工具仅放 `devDependencies`。默认 npm tarball 必须 `<= 1,000,000 B`；严格遵守 `.stitch/loops.json` 预算：`client/client.js <= 600,000 B`（当前 `584,000 B`，余量 `16,000 B`）、`renderer/renderer.js <= 900,000 B`（当前 `746,386 B`）。**任何涉及前端产物的 PR 必须在 PR 描述中显式披露 `client/client.js` 与 `renderer/renderer.js` 修改前后的精确字节数及增减量**。 | `node scripts/ci/check-pack.mjs`、`npm run loop:perf` |
| **红线 3：零沙箱 / CSP / 断言放松** | Widget 始终保持 `<iframe sandbox="allow-scripts allow-forms">`（严禁添加 `allow-same-origin`、`allow-top-navigation`、`allow-popups`、`allow-downloads`），CSP 保持 `default-src 'none'`、`form-action 'none'`、`base-uri 'none'`，维持 document-bound `MessageChannel` 与 per-document token；Catalog 所有文本仅作为 React 文本渲染，绝不输出原始 HTML；严禁为让 CI 变绿而削弱安全检查或既有断言。 | `npm run e2e:security`（39/39+ 边界检查全过）、`tests/fuzz-data-dos.test.js`、`tests/widget-containment.client.test.tsx` |
| **红线 4：本地优先与显式用户授权** | 表格排序/搜索/筛选/分页/导出、图表悬停与图例切换、`Plot`/`computed` 滑块、地图平移缩放、Tab/Accordion 切换等浏览器可计算交互必须在本地完成，**0 模型调用**。触发模型续聊（`sendPrompt`）、新开会话（`sessionTarget: "new"`）及受控宿主动作（`action`）必须经由显式且 `event.isTrusted === true` 的原生用户确认。 | `npm run e2e:controlled`、`npm run loop:frontend`（`localFirstExtraRequests === 0`） |
| **红线 5：诚实度量与证据分层** | 严禁伪造、夸大或以启发式估算替代实测指标；当缺少 `DEEPSEEK_API_KEY`、Firefox/WebKit 引擎或本地 `dsh` 二进制时，报告必须如实标注 `status: "skipped"` 及原因。严格区分 **Mock E2E**、**Real-Model API**、**Real-Model Browser** 三层证据，任一层通过不可替代另一层。 | `npm run loop:reflect`、`npm run eval:real`（仅人工按需触发，严禁在 PR CI 自动调用付费模型） |
| **红线 6：跨平台与 CI 门禁完整** | 所有脚本与测试必须在 Windows（PowerShell 5.1 / cmd）、Linux、macOS 与 Node `>= 22.13` 下无 POSIX 专属依赖正常运行；不得破坏 [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) 中的 8 项必需检查（见 [`CONTRIBUTING.md`](../CONTRIBUTING.md) Required checks：5 项跨平台 `test` 与 3 项 `dsh` 兼容检查，对应 `main-required-ci` 规则集）与 [`.github/workflows/release.yml`](../.github/workflows/release.yml) 的 npm Trusted Publishing 流程；保持 [`src/compat.js`](../src/compat.js) 的 `SUPPORTED_DSH_RANGE`、`TESTED_DSH_VERSIONS` 与 `package.json` `peerDependencies` 严格同步。 | `npm test`、`npm run typecheck`、`npm run loop:docs`、`npm run release:check` |

> **跨 Loop 仲裁优先级**（见 [`.stitch/loops.json`](../.stitch/loops.json)）：安全与隐私（Tier 1） > 正确性与向后兼容（Tier 2） > 无障碍与基础可用性（Tier 3） > 性能与稳定性（Tier 4） > 视觉美学与包体优化（Tier 5） > 文档与体验增强（Tier 6）。低优先级 PR 绝不可突破高优先级 Guardrail。

---

## 3. 逐项回应 PR #134 维护者评审意见与后续硬性规范

下表将 `@dreamfarer-space` 在已关闭 PR #134 中指出的全部范围问题与已复现缺陷，逐条转化为本路线图所有后续 PR 的**强制准入规范**。

### 3.1 先立项、小 PR 单一职责与零死代码

- **PR #134 暴露问题**：单次 PR 混入 `+2222 / -113` 两项无关大型改动（1,043 行 DSL 编译器/解析器/反编译器 + 397 行有损自动修复直接接入默认 `lenient: true`），且包含生产代码零调用的 `toExpress` 与未使用的 `CATALOG` 导入。
- **后续硬性规范**：
  1. **先共识、后编码**：凡涉及新协议、跨端架构调整或影响默认校验路径的变更，必须先通过本 RFC 或对应 Issue 对齐范围与预算。
  2. **单 PR 单职责**：严禁在同一 PR 中混入 DSL 编译器、服务端修复与前端运行时改动；每个子 PR 聚焦单一目标、控制 diff 规模并可独立回滚。
  3. **零死代码与零冗余导入**：禁止提交生产路径未接入的函数/导出（如未使用的反编译器）或未使用的模块导入；所有新增导出必须有明确调用方与单测覆盖。

### 3.2 Tool Schema 与参数契约

- **PR #134 暴露问题**：
  - `src/tools/render.js` 移除了 `required: ['root', 'components']` 且未补充 `anyOf`/`oneOf`（实测三者均为 `undefined`），同时未在 Schema/描述中给出 39 个组件的位置参数顺序。
  - `src/tools/render.js` 在传入 `express` 时静默忽略非字符串 `title: 123`、同时传入的 `root`/`components`，以及 DSL 内已有 `$computed` 时同时传入的 `args.computed`。
  - DSL 解析器存在 5 类边界缺陷：缺少输入长度与递归深度上限（5,000 层嵌套 `[...]` 触发 `Maximum call stack size exceeded`）；`unwrapA2ui` 在分词前正则匹配 `<a2ui>`/`</a2ui>` 导致字符串字面量内包含标签时误截断报错；`parseExpressPartial` 每条语句重建解析器重置 `autoRootCounter` 导致流式与终态 ID 不一致（`["root", "node_1", "node_1_2"]` vs `["root", "node_1", "node_2"]`），且嵌套内联写法在末尾 `)` 到达前返回空列表；`uniqueId` 未预扫描后续显式 ID 引发重复 ID 冲突；`toExpress` 在节点 `id === "title"` 或子节点 `id === "root"` 时往返失败。
- **后续硬性规范**：
  1. **严禁弱化现行工具 Schema**：在缺少严格且经目标模型实测验证的 `anyOf`/`oneOf`（并确认 DSH / DeepSeek 工具调用接口原生支持）之前，**严禁删除或放宽 [`src/tools/render.js`](../src/tools/render.js) 中的 `required: ['root', 'components']`**。
  2. **若未来立项推进 Express DSL，设计文档与实现必须完整满足以下契约**：
     - **完整位置参数规范**：明确定义并文档化全部 39 个内置组件（及扩展组件处理规则）的位置参数顺序，或严格限定仅支持具名关键字参数以降低模型记忆负担。
     - **输入规模与递归深度硬上限**：在词法/语法解析入口强制执行最大字符数与最大嵌套深度上限（与 `tests/fuzz-data-dos.test.js` 协同，阻断栈溢出与 ReDoS）。
     - **词法级 `<a2ui>` 边界处理**：绝不在分词前使用全局正则剥离 `<a2ui>`/`</a2ui>`；字符串字面量内部的标签必须作为普通字符安全保留。
     - **流式增量 ID 稳定性与渐进产出**：保证 `parseExpressPartial` 与 `compileExpress` 在任意截断边界产出完全一致的节点 ID（不得重置计数器，并对显式 ID 预扫描去重），且明确嵌套语法的流式渐进产出行为。
     - **冲突与非法参数严格拒绝**：当出现非字符串 `title`、同时传入互斥参数（如 `express` 与 `root`/`components`）、或同时声明 `$computed` 与 `args.computed` 时，必须显式返回 `ok: false` 与清晰错误路径，禁止静默忽略。
     - **不引入未使用的反编译器**：除非存在明确的生产调用场景并补齐 `id === "title"` / 非根 `"root"` 等全部往返边界测试，否则不引入 `toExpress`。

### 3.3 仅允许无损（Lossless-Only）服务端修复

- **PR #134 暴露问题**：
  - 合法 JSON 回归：未对齐 [`src/catalog/catalog.js`](../src/catalog/catalog.js) 中的 `HARMLESS_NOTES` 与 `DECORATIVE_PROPS` 白名单，导致原本合法的 `Chart.series` 带 `note` 字段在修复阶段被整组删除。
  - 有损丢弃破坏交互与安全边界：丢弃非法 `Form.localOnly`（如 `localOnly: 1`）会将本地表单静默变为可提交表单；丢弃非法 `Form.prompt`、`Choice.multiple`/`minSelect` 会篡改交互契约；原型污染与字符串长度上限检查仅覆盖顶层对象，导致 `Plot.props.params` 嵌套 `__proto__` 或 50,000 字符 `label` 时被静默删除并返回 `ok: true`。
  - 回放分歧：[`src/catalog/patch.js`](../src/catalog/patch.js) 的 `collectUis()` 在回放历史消息时对曾被拒绝（正文 `UI not rendered:`、`meta.ok: false`）的调用重新执行修复，复活为可补丁 UI，与 [`src/portable/artifacts.js`](../src/portable/artifacts.js) 的 `projectNativeUiEvents` 产生跨端分歧。
  - 数值字符串解析与无损边界缺陷：正则缺少千分位后的小数分支，导致 JSDoc 宣称支持的 `"$1,200.50"`、`"€1,200.50"` 解析返回 `undefined`；更重要的是，在纯数值字段中剥离货币符号（`$`、`€` 等）会静默丢失币种单位，本身不符合无损原则。
- **后续硬性规范**：
  1. **严格限定“无损（Lossless-Only）”**：服务端自动归一化**绝不允许静默丢弃任何可能影响安全边界或交互语义的属性**（包括但不限于 `Form.localOnly`、`Form.prompt`、`Form.sessionTarget`、`Choice.multiple`、`Choice.minSelect`/`maxSelect`、`Plot.props.params`、`Button.action`/`prompt`、`dataRef` 等）。遇到非法值必须原样拒绝（`ok: false`）。
  2. **单一白名单真相源**：所有校验与无损归一化必须直接复用 [`src/catalog/catalog.js`](../src/catalog/catalog.js) 中的 `HARMLESS_NOTES` 与 `DECORATIVE_PROPS`，禁止另起炉灶的平行白名单；必须以回归测试覆盖 `Chart.series[].note` 等既有合法用例。
  3. **递归深层安全校验优先**：原型污染（`__proto__`、`constructor`、`prototype`）与尺寸/长度/深度上限校验必须递归覆盖所有嵌套数组与对象，且发生在任何归一化之前，命中即直接拒绝。
  4. **回放与投影严格一致**：[`src/catalog/patch.js`](../src/catalog/patch.js) 的 `collectUis()` / `collectUisFromEvents()` 绝不得复活历史被拒（`UI not rendered:` 或 `meta.ok === false`）的调用，必须与 [`src/portable/artifacts.js`](../src/portable/artifacts.js) 的 `projectNativeUiEvents` 及 `tests/legacy-replay.test.js` Golden Session 回放 100% 一致。
  5. **纯数值字符串无损边界清晰**：若纳入严格数值字符串无损转换，**仅允许转换不含单位/币种的纯数字千分位整数与小数**（如 `"1,200"`、`"1,200.50"`、`"-3,450.25"`）；对于携带货币符号或单位的字符串（如 `"$1,200.50"`、`"€1,200.50"`、`"¥1,200"`），在数值字段中剥离符号会导致单位语义丢失，必须明确拒绝（不得静默剥离币种符号），同时拒绝其他歧义或非法格式，确保实现、注释与单测完全一致。

### 3.4 Express DSL 落地前置真实模型评测门禁

- **PR #134 暴露问题**：仅提供了 3 组手工构造样本、字符数启发式估算（`Math.ceil(chars / 4)`）和 `jsdom` 对照，缺少真实模型在 `dev` 评测集上的首试成功率、路由准确率与实测计费 Token 数据。
- **后续硬性规范**：
  1. **严格 `dev` / `heldout` 隔离**：Express DSL 方案设计与提示词迭代**仅允许在 `dev` 评测集**（`npm run eval:real -- --stage api --split dev`）上进行，严禁在 `heldout` 集上调优（遵循 `.stitch/loops.json` `antiOverfitting.heldoutAllowedForTuning: false`）。
  2. **强制提供真实模型（Real-Model API）对照基准**：在提交 Express DSL 代码 PR 之前，必须在同等模型（如 `deepseek-flash`）与同等 `dev` 用例集上，对比现行 JSON 协议与 Express 候选方案的四项实测指标：
     - **首次 UI 工具调用有效率**（`firstAttemptValidRate`，对应 [`scripts/eval/api-stage.mjs`](../scripts/eval/api-stage.mjs) 中首次 UI 工具执行结果 `ui[0].ok`，目标 `>= 97%`，且不得低于现行基线）；
     - **路由准确率**（Group F `no-ui` 误触发率 `<= 3%`、`needs-ui` 漏触发率 `<= 5%`，以及 Group H 多工具干扰不退化）；
     - **真实 API 计费 Token 消耗**（prompt token + completion token 均来自 API 响应 `usage` 字段，禁止以字符数除法冒充真实 Token）；
     - **分阶段延迟指标**（p50 / p95）：API 阶段以 [`scripts/eval/api-stage.mjs`](../scripts/eval/api-stage.mjs) 实测记录的 `apiMs` / `apiCallsMs` / `caseMs` 为准；首屏渲染延迟（Time-to-First-Render）须在浏览器阶段（Real-Model Browser / 真实 DSH Web）单独测量，不与 API 阶段混淆。
  3. **诚实汇报**：若因缺少 `DEEPSEEK_API_KEY` 暂无法实测，报告必须标注 `status: "skipped"`，且 Express DSL 提案不得越过此门禁进入合并流程。

### 3.5 前端独立 PR 体积、证据与视觉/无障碍规范

- **PR #134 暴露问题**：`client/client.js` 从 `584,000 B` 增至 `603,838 B`（`+19,838 B`），突破 `.stitch/loops.json` 的 `600,000 B` 目标；`renderer/renderer.js` 从 `746,386 B` 增至 `751,961 B`（`+5,575 B`）；且 PR 描述未披露这两项体积变化。
- **后续硬性规范**：
  1. **硬性体积预算与显式披露**：所有前端改动必须确保 `client/client.js <= 600,000 B`、`renderer/renderer.js <= 900,000 B`、npm tarball `<= 1,000,000 B`，并在 PR 描述中以表格显式披露修改前、修改后及字节差值（`Δ bytes`）。
  2. **修改前 vs 修改后可视化证据**：凡涉及 UI 呈现或流式交互改动的前端 PR，必须附带修改前 vs 修改后的 UI 对比截图或录制（优先在真实 DSH Web + 本地插件环境下录制，拒绝生硬的伪造页面占位），并覆盖浅色/深色主题与窄屏（`360px`）视口。
  3. **视觉与无障碍基线（对齐历史 PR #115 / #119 / #121 评审共识）**：
     - 保持极简中性色 Linear 风格设计系统（`styles.ts` 与 `theme.ts` token 单一真相源、`0` 死样式、`light-dark(...)` 与深色模式回退、WCAG 2.2 AA 对比度 `>= 4.5:1`）；
     - 全部面向用户的文案通过 `client-src/locales.ts` 提供 `zh` / `en` 双语且键集合严格一致；
     - 粗指针设备（`@media (pointer: coarse)`）交互热区不小于 `44×44px`；
     - 所有动效与流式骨架完整尊重 `prefers-reduced-motion`（无障碍降级为静态呈现）。

---

## 4. 分阶段、小步独立 PR 路线图

每个阶段对应一个**单一职责、范围可控、可独立验证且可独立回滚**的 PR，遵循“先无损稳态、再轻量体验、再架构解耦、最后以真模型证据决定是否引入新协议”的推进顺序。

| 阶段 / PR | 单一目标与改动边界 | 准入门禁（必须满足方可合入） | 必交实测证据 | 独立回滚策略 |
| --- | --- | --- | --- | --- |
| **PR-0（本 PR）**<br>RFC 立项与路线图对齐 | 仅新增 `docs/rfc-a2ui-route-a-roadmap.md`，对齐 Route A 边界、6 条红线、PR #134 整改规范与分阶段路线图；**0 代码改动**。 | 维护者确认采纳路线图顺序并合入 `docs/`（已在 PR #135 获 `@dreamfarer-space` 确认）；`npm run loop:docs -- --strict` 与 `check-pack.mjs` 全过；产物与 tarball 均为 `0 B` 增量。 | `docs-i18n-check` 0 漂移/0 死链；`git diff` 仅含文档；`client.js` / `renderer.js` / tarball 增量均为 `0 B`。 | 直接 `git revert` 文档提交，零运行时影响。 |
| **PR-1**<br>无损服务端小修复 | 仅在 `src/catalog/` 中引入极小、严格无损的归一化（例如：大小写不敏感枚举匹配、纯数字千分位含小数的严格数值字符串转换，如 `"1,200.50"` / `"-3,450.25"`），**绝不新增有损 `drop`、绝不静默剥离 `$`/`€` 等货币符号**、不改 `src/tools/render.js` Schema、不改前端。 | 100% 复用 `HARMLESS_NOTES`/`DECORATIVE_PROPS`；深层原型污染/长度检查优先；`collectUis()` 不复活历史被拒调用；全量单测 + Golden Session 回放 + `fuzz-data-dos` 全过。 | 新增针对 `Chart.series[].note`、`Form.localOnly: 1`、`Plot.props.params` 嵌套 `__proto__`、纯数字 `"1,200.50"` 无损转换、带币种 `"$1,200.50"`/`"€1,200.50"` 拒绝（避免丢失单位），以及 `collectUis()` 不复活被拒调用的回归单测；`client.js` / `renderer.js` 字节增量披露（预期 `0 B` 或极小）。 | 单提交 `git revert`；且受 `lenientValidation` 配置项开关控制。 |
| **PR-2**<br>前端流式占位 `BlueprintFrame` | 仅在 `client-src/`（及同步 `renderer-src/`）引入轻量级 `BlueprintFrame` 流式占位骨架，替代或平滑化流式阶段的布局跳动；不改 Host 协议与 Schema。 | `client/client.js <= 600,000 B`；`streamingCls < 0.05`；`axe-core` Critical/Serious = `0`；完整支持 `zh`/`en`、浅/深双主题、`44×44px` 触控目标与 `prefers-reduced-motion`。 | `client.js` & `renderer.js` 前后精确字节表；`npm run loop:frontend` 与 `npm run loop:perf` 报告；真实 DSH Web 录制/截图（修改前 vs 修改后对比，含浅/深色与 `360px` 视口）。 | 单提交 `git revert` 并重建 `client/client.js`、`renderer/renderer.js`，不影响历史会话数据。 |
| **PR-3**<br>Catalog Schema 与 Renderer 解耦 | 基于 `src/catalog/catalog.js` 已独立于 React 且 `renderer-src/index.tsx` 已直接复用 `client-src/catalog/components.tsx` 的 `renderNode` 这一现状，进一步拆分：`src/catalog/catalog.js` 中的组件 Schema 元信息与校验引擎分层；`client-src/catalog/components.tsx` 的节点分发/渲染器注册表与宿主状态/桥接胶水解耦；抽离 `client-src/` 与 `renderer-src/index.tsx` 重复的树索引（`treeNodes`）与宿主无关 Surface 装配逻辑。**不改变任何对外导出、组件行为或校验语义**。 | 公开导出（`package.json` `exports`）与 `.d.ts` 契约零破坏；Client vs Portable 共享 Fixture 100% 一致；`client/client.js` 体积持平或下降（必须 `<= 600,000 B`）。 | `client.js` & `renderer.js` 前后精确字节对比；`npm test`、`npm run typecheck`、`e2e:security`、`e2e:controlled`、`e2e:extensions`、`loop:frontend` 全过。 | 纯内部重构，单提交 `git revert` 即可无损恢复。 |
| **PR-4（条件触发）**<br>Express DSL 独立立项与实现 | **前置门禁**：仅当基于 `dev` 集的真实模型 API 评测证明 Express DSL 在首试合法率、路由准确率、真实计费 Token 与延迟上具备明确净收益，且另行获批 Schema `anyOf`/`oneOf` 与体积方案后，才开启本阶段。 | 满足第 3.2 节全部 DSL 边界契约与第 3.4 节真实模型 `dev` 门禁；`client/client.js <= 600,000 B`；`ui_patch` / `ui_compose` / `projectNativeUiEvents` 全链路一致；不引入未使用的死代码。 | 真实模型 `dev` 集完整对比报告（API 实测 `usage` Token、首试通过率、路由准确率、p50/p95 延迟）；Fuzz/深度上限/词法 `<a2ui>`/流式 ID 一致性单测；`client.js` & `renderer.js` 字节对比与真实 DSH Web 流式录制。 | 通过独立配置开关默认关闭/灰度启用，或整 PR `git revert` 退回纯 JSON 协议，不影响历史 JSON 会话回放。 |
| **PR-5（按需评估）**<br>Macro / 路由与设计系统预设 | 基于 PR-3 解耦后的目录结构，按需评估轻量化常用版式 Macro（纯声明式展开，无新依赖）、路由提示词微调（基于 `dev` 评测）与极简中性色设计系统预设。 | 路由改动仅在 `dev` 集验证且 `prompt+schema token delta <= +5%`、`no-ui <= 3%`、`needs-ui <= 5%`；设计预设保持 `styles.ts`/`theme.ts` 单一真相源与 `0` 死样式；`client.js <= 600,000 B`。 | `dev` 真实模型路由对比（若触及 `src/guidance.js`）；`loop:frontend` 39 组件全矩阵 0 溢出/0 对比度失败；修改前 vs 修改后双主题对比截图与字节变更表。 | 各子能力可拆为独立微 PR，任一预设或 Macro 均可单独 `git revert`。 |

---

## 5. 决策点与共识记录

以下记录维护者 `@dreamfarer-space` 在 PR #135 中的拍板结论及后续各独立子 PR 的执行口径：

1. **路线图优先级与分阶段顺序（已采纳）**：维护者已确认采纳 `PR-0（本 RFC）→ PR-1（无损小修复）→ PR-2（BlueprintFrame）→ PR-3（Schema/Renderer 解耦）→ PR-4（Express DSL，真模型门禁驱动）→ PR-5（Macro/预设）` 的推进与取舍顺序，并确认此类 RFC 文档合入 `docs/`。
2. **PR-1 无损修复的精确边界**：仅纳入「大小写不敏感枚举匹配」与「纯数字千分位含小数的严格数值字符串转换」（如 `"1,200.50"`、`"-3,450.25"`），明确**不包含**任何必填属性别名映射（如 `content -> text`）、可选属性丢弃（`drop`）或静默剥离货币符号（如 `"$1,200.50"` / `"€1,200.50"`）。
3. **`client/client.js` 预算策略**：当前 `client/client.js` 为 `584,000 B`，距 `.stitch/loops.json` 的 `600,000 B` 目标仅剩 `16,000 B` 余量。后续在 PR-2 / PR-3 阶段严格守住 `<= 600,000 B`，并优先通过 PR-3 的解耦与去重腾出预算余量，再评估 PR-4。
4. **Express DSL（PR-4）的立项门槛**：必须先以独立的真实模型 `dev` 评测实验报告证明净收益（含真实 API 计费 Token、`firstAttemptValidRate`（`ui[0].ok`）、路由准确率、API 阶段 `apiMs`/`caseMs` 与浏览器阶段首屏延迟），并通过 `anyOf`/`oneOf` 工具 Schema 兼容性实测，方可提交实现 PR。
5. **文档索引位置**：为保证本 PR 对 npm tarball 体积增量为严格 `0 B`，本 PR 未修改打包范围内的 `README.md` / `README.zh-CN.md`；如后续需要，可在单独文档索引 PR 中补充至双语 README 的「文档」索引表。
