# Stitch Loop 工程底座与闭环治理指南

本文档面向人类维护者与 Stitch Loop 自动化执行体，说明 `deepseek-harness-intelligent-ui` 的 **9+1 Loop** 体系、量化信号来源、跨 Loop 仲裁优先级与 `Reflect` 对比机制。

- 全局产品上下文与 6 条仓库红线见根目录 [`product.md`](../product.md)。
- 机器可读 Loop 配置与指标阈值见 [`.stitch/loops.json`](../.stitch/loops.json)。
- 首份脱敏指标基线见 [`.stitch/baseline.json`](../.stitch/baseline.json)。

## 1. 架构总览：Signal → Diagnose → Act → Reflect

```
┌─────────────────────────────────────────────────────────────────────────┐
│                    L0 Meta-Loop Governance                              │
│  WIP Cap <= 1 PR/Loop · 采纳率 <50% 或连续 2 轮无改善自动降级 Suggestions │
│  Dev/Held-out 隔离 · 人工抽检假阳性率 <3% · CI 时长与真模型费用熔断上限  │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ 调度与仲裁
     ┌──────────────────────────┼──────────────────────────┐
     ▼                          ▼                          ▼
┌──────────────┐      ┌───────────────────┐      ┌──────────────────┐
│ 3 Built-in   │      │ 6 Custom Loops    │      │ Unified Signal   │
│ Security     │      │ GenAI Routing     │      │ metrics-snapshot │
│ Perf/Stream  │ ───► │ Visual/Design     │ ───► │ .json + .md      │
│ A11y/SysUX   │      │ Protocol/Replay   │      │ --compare        │
└──────────────┘      │ Compat/Chaos      │      │ baseline.json    │
                      │ SDK/Release       │      └──────────────────┘
                      │ Docs/i18n/Field   │
                      └───────────────────┘
```

### 跨 Loop 仲裁优先级
当多个 Loop 的优化目标冲突时，按以下不可逆顺序仲裁（任何低优先级 PR 都不得突破高优先级 Guardrail）：

1. **安全与隐私**（`security-privacy`）
2. **正确性与向后兼容**（`protocol-data-state-replay`、`genai-quality-routing`、`compat-multisurface-chaos`、`onboarding-sdk-release-rollback`）
3. **无障碍与基础可用性**（`accessibility-system-ux`）
4. **性能与稳定性**（`performance-streaming-resources`）
5. **视觉美学与包体优化**（`frontend-visual-design-system`）
6. **文档与体验增强**（`docs-i18n-field-discovery`）

## 2. 9+1 Loop 职责与本地验证命令

### L0：Meta-Loop 治理
- **WIP 上限**：每个 Loop 同时最多 1 个 Open PR，避免并发改动冲突与维护者评审过载。
- **自动降级**：任意 Loop 的 PR 人工采纳率 < 50%（滑窗 >= 4 个已关闭 PR）或连续 2 轮 `Reflect` 无指标改善时，自动降级为 `suggestions_only`（只提优化建议与证据，不开自动 PR）。
- **防过拟合**：`scripts/eval/` 严格区分 `split: "dev"` 与 `split: "heldout"`；提示词迭代仅看 `dev`，`heldout` 留出集只用于发布前与周期性回归验证。自动化断言须定期人工抽检，假阳性率上限 **3%**。
- **成本与时长熔断**：PR 轻量信号 <= 10 min（¥0 API）；Nightly 全量零 API 层 <= 35 min（¥0 API）；按需真模型评测单次 <= ¥5、月度 <= ¥30，且绝不在 PR 上自动触发。

### 3 个内置 Loop
| Loop ID | 核心指标与护栏 | 执行命令 |
|---|---|---|
| `security-privacy` | 39/39 沙箱边界、延迟 `load` 零泄露、`expr.js` DoS <20ms、XSS/原型污染/CSV 注入防护、0 Referer 隐私、瓦片署名可见、依赖 CVE=0 | `npm run e2e:security` · `npm run loop:chaos` · `npm test -- tests/fuzz-data-dos.test.js` |
| `performance-streaming-resources` | 流式 CLS <0.05、iframe 0 重建、高度 0 回缩抖动、FPS >=55、`browserExecMs` p95 <1s、本地 INP p95 <50ms、npm 包 <=1MB、20 轮内存/WebGL/storage 降级 | `npm run loop:perf` · `node scripts/ci/check-pack.mjs` |
| `accessibility-system-ux` | `axe-core` Critical=0 / Serious=0、双主题 WCAG AA 对比度、键盘焦点闭环、触屏热区 >=44px、IME `isComposing`、非 HTTPS 剪贴板降级、200% 缩放、`forced-colors`、`prefers-reduced-motion`、`@media print` | `npm run loop:frontend` |

### 6 个自定义 Loop
| Loop ID | 核心指标与护栏 | 执行命令 |
|---|---|---|
| `genai-quality-routing` | 首次参数合法率 >=97%、Group F `no-ui` <=3% & `needs-ui` <=5%、Group G 新组件、Group H 多工具干扰路由、Group I 抗幻觉诚实度、Dev/Held-out 隔离 | `npm test -- tests/real-model-eval.test.js` · `npm run eval:real`（手动） |
| `frontend-visual-design-system` | 39 个原生组件 + `ui_compose` + `computed` + `Widget` × 浅/深 × 720/480/360px × 异常/压测态、0 水平溢出、0 SVG 标签重叠、0 Tooltip 裁切、`styles.ts` vs `theme.ts` token 一致、0 死样式、Local-First 0 额外请求 | `npm run loop:frontend` |
| `protocol-data-state-replay` | 1,000+ 畸形 payload Fuzzing 0 崩、`null≠0`/浮点/时区/日期变更线/CSV BOM 往返、多轮 `ui_patch` 0 幽灵字段、多标签并发与跨会话隔离、Golden Session 兼容回放、Client vs Portable 100% 一致 | `npm test -- tests/fuzz-data-dos.test.js tests/legacy-replay.test.js` |
| `compat-multisurface-chaos` | 3 OS × DSH 稳定/`next`/`alpha` (<48h MTTR)、Electron/Remote 高延迟与时钟偏差、Cordis 10× 热重载 0 泄漏、单点 CDN 挂起/瓦片 429/媒体失效 <5s 降级、离线包 100% | `npm run loop:chaos` · `npm test -- tests/compat.test.js tests/sdk-config-lifecycle.test.js` |
| `onboarding-sdk-release-rollback` | 3 OS CLI `install`/`doctor`/`uninstall`/`diagnose` + 旧包迁移、15 配置与 10 `volatile` 热更新及 `/ui`、6 公开导出与 `.d.ts` 契约、扩展模板、OIDC/SHA256 与紧急关 `enableWidget` 回滚演练 | `npm test -- tests/cli.test.js tests/sdk-config-lifecycle.test.js` · `npm run release:check` |
| `docs-i18n-field-discovery` | 双 README + `docs/*` vs 代码常量 0 漂移、0 死链、4 处 i18n 0 缺键、`screenshots.json` 资产存在、许可证与 `THIRD_PARTY_NOTICES.md` 对齐、`diagnose` 0 泄露、Bug 转回归 >=80% | `npm run loop:docs` · `node bin/cli.mjs diagnose --json` |

## 3. 统一指标快照与 Reflect 对比

```bash
# 生成全量结构化快照（metrics-snapshot.json 与 metrics-summary.md）
npm run loop:snapshot

# 将当前快照与 .stitch/baseline.json 对比，输出每个 Loop 的 Reflect 判定
npm run loop:reflect

# 刷新脱敏基线（仅在基线经人工确认后提交）
node scripts/ci/metrics-snapshot.mjs --write-baseline .stitch/baseline.json
```

`Reflect` 判定枚举：
- `improved`：主指标向目标推进且无任何 Guardrail 突破或回归；
- `unchanged`：指标与基线持平（连续 2 轮触发 L0 降级提醒）；
- `regressed`：非护栏指标出现回退；
- `guardrail_breached`：护栏（`guardrail: true`）突破目标阈值，按仲裁优先级直接阻断合并；
- `skipped`：前置依赖缺失（如无 `DEEPSEEK_API_KEY`、无 Firefox/WebKit 或本机未安装 `dsh`），如实标注原因，绝不伪造通过。

## 4. Field-to-Lab 问题回流闭环

1. 用户在遇到问题时运行 `npx deepseek-harness-intelligent-ui diagnose --out diagnostics.json` 导出已脱敏的诊断 JSON（内置 `redact()` 剔除 API Key、Bearer Token、URL 凭证与家目录路径，并通过零泄露自检）。
2. 通过 GitHub Issue 模板 [`.github/ISSUE_TEMPLATE/bug-diagnostics.yml`](../.github/ISSUE_TEMPLATE/bug-diagnostics.yml) 提交复现信息与诊断包。
3. `docs-i18n-field-discovery` 与对应业务 Loop 将真实 Bug 沉淀为 `tests/legacy-replay.test.js` / `tests/fuzz-data-dos.test.js` / `scripts/harness/fixtures.mjs` 的永久回归用例（目标转化率 >= 80%），并定期将高频组件痛点聚类更新至 [`docs/component-roadmap.md`](./component-roadmap.md)。

## 5. GitHub Actions 信号编排（`.github/workflows/stitch-signals.yml`）

- **PR 轻量层**：执行单测、Fuzz/回放/SDK、包体检查、文档/i18n 巡检、前端 Harness 核心视口检查，产出 `metrics-snapshot.json` 与相对于 `.stitch/baseline.json` 的 Reflect 摘要。
- **Nightly 全量零 API 层**：执行全量 2 主题 × 3 宽度视觉/A11y/系统细节审计、流式与长会话性能压测、混沌网络与隐私检查、39/39 安全审计、离线包体积检查，上传 `metrics-snapshot.json`、`metrics-summary.md` 与失败截图 Artifact。
- **按需/低频真模型层**：仅在 `workflow_dispatch` 手动触发且显式开启时运行，支持 `split=dev|heldout` 与 `model` 参数，结果自动合入统一指标快照。
