# Product Context: DeepSeek Harness Intelligent UI

> Single source of truth for **Stitch Loop** autonomous quality, security, performance, UX, and GenAI evaluation loops in `deepseek-harness-intelligent-ui`.

## 1. Product Positioning & Supported Surfaces

`deepseek-harness-intelligent-ui` is an MIT-licensed, build-free npm plugin for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) that enables an AI agent to autonomously decide when to respond with plain text, declarative native components (`ui_render`, `ui_patch`), interleaved prose + UI (`ui_compose`), or sandboxed streaming HTML/CSS/JS widgets (`ui_render_widget`).

### Four Target Surfaces
1. **DSH Web** (`dsh --profile web`): Full browser integration via `client/client.js` injected into `tool.call.toolview` and `conversation.chat.turnTail`, consuming `--dsw-*` design tokens and `Session` / `Workspaces` faces.
2. **DSH Desktop (Electron)**: Same web bundle running inside Electron shell with live `volatile` settings forms, native clipboard/links, and desktop zoom/HiDPI considerations.
3. **DSH Remote (LAN / Mobile / Cross-Host)**: Remote web clients connecting over potentially non-HTTPS LAN origins, high-latency / unstable networks, and clock-skewed hosts.
4. **Portable Renderer (`renderer/renderer.js`)**: Host-neutral standalone IIFE bundle (`DshIntelligentUiRenderer.mount/render/setTheme/setLocale/dispose`) embedded in mobile WebViews or external hosts without DSH session globals, consuming projected artifacts from `src/portable/artifacts.js`.

### Two Distribution Modes
- **Online Default Package** (npm tarball, `RESOURCE_MODE = 'online'`): Prebuilt bundles, <= 1,000,000 bytes packed, zero install scripts. Loads KaTeX, Mermaid, Three.js, D3, Chart.js, GSAP, canvas-confetti from `cdnAllowlist`.
- **Optional Offline Resource Pack** (`dist/offline/*-offline.tgz`, `RESOURCE_MODE = 'offline'`): Embeds locked KaTeX (+ WOFF2 fonts), Mermaid, Three.js, D3, Chart.js, canvas-confetti, and full upstream licenses + SHA-256 manifest (`offline-resources/manifest.json`), <= 5 MB packed / <= 16 MB unpacked, zero external network requests.

### Core Inventory (Code-Aligned)
- **Tools (4)**: `ui_render`, `ui_patch`, `ui_render_widget`, `ui_compose` + `/ui` slash command.
- **Native Component Catalog (39 in `src/catalog/catalog.js`)**: `Card`, `Stack`, `Grid`, `Tabs`, `Text`, `Code`, `Alert`, `Badge`, `Divider`, `Stat`, `Progress`, `List`, `Table`, `Chart`, `Scatter`, `Heatmap`, `CodeDiff`, `FileTree`, `JsonView`, `Map`, `Image`, `Gallery`, `Video`, `Button`, `Choice`, `Form`, `Timeline`, `Plot`, `Math`, `Mermaid`, `Accordion`, `Steps`, `KeyValue`, `EmptyState`, `FollowUp`, `Sources`, `Segmented`, `Calendar`, `Audio` — plus declarative `computed` linkage (`src/catalog/computed.js`) and versioned third-party extensions (`src/catalog/extensions.js`).
- **Configuration Keys (15 in `src/config.js`)**: 5 structural (`enableCatalog`, `enableWidget`, `enableCompose`, `injectGuidance`, `lenientValidation`) + 10 `volatile` live-editable (`cdnAllowlist`, `allowNetwork`, `maxWidgetHeight`, `maxWidgetBytes`, `sendPromptMaxChars`, `openLinkAllowedOrigins`, `mapTileUrl`, `mapTileAttribution`, `mapTileMaxZoom`, `mediaAllowedOrigins`).
- **Public Package Exports (6 functional + metadata/assets in `package.json`)**: `.` (`src/plugin.js`), `./client` (`client/client.js` + `.d.ts`), `./renderer/renderer.js`, `./controlled` (`src/controlled/runtime.js`), `./portable` (`src/portable/artifacts.js`), `./catalog` (`src/catalog/extensions.js` + `.d.ts`).

## 2. Repository Architecture & Directory Map

| Path | Role | Build / Packaging Rule |
|---|---|---|
| `src/` | Host-side ESM JavaScript: plugin entry, config, compat, guidance, tools, catalog validation, patch, expr, computed, compose, controlled runtime, portable projection, redaction | Packaged in npm; zero build step; pure ESM |
| `client-src/` | Browser-side TypeScript/React source for DSH Web/Desktop (`index.ts`, `styles.ts`, `theme.ts`, `state.ts`, `TurnTail.tsx`, `catalog/`, `compose/`, `widget/`, `stream/`) | Built to `client/client.js`; NOT packaged |
| `client/` | Committed prebuilt DSH client bundle (`client.js`) and TypeScript declarations (`client.d.ts`) | Committed & packaged; MUST match `npm run build` |
| `renderer-src/` | Host-neutral portable renderer TypeScript/React source (`index.tsx`) | Built to `renderer/renderer.js`; NOT packaged |
| `renderer/` | Committed prebuilt standalone IIFE bundle (`renderer.js`) | Committed & packaged; MUST match `npm run build` |
| `bin/cli.mjs` | Build-free CLI (`install`, `uninstall`, `doctor`, `diagnose`) | Packaged in npm; must only import Node built-ins, `semver`, and `src/` |
| `locale/` | Plugin metadata i18n (`en.json`, `zh.json`) | Packaged in npm |
| `examples/component-extension/` | Reference third-party extension (`GitDiffViewer`) | Packaged in npm |
| `docs/` | Architecture, compatibility, CSP audit, offline pack, portable renderer, eval reports, Stitch Loop docs | Only `docs/component-extensions.md` is packaged |
| `scripts/harness/` | Zero-API local frontend visual/geometry/a11y/streaming/perf/long-session audit harness | Dev/CI only; NOT packaged |
| `scripts/security/` | Real-Chrome widget sandbox & CSP boundary audit (`audit.mjs`, `containment.mjs`) | Dev/CI only; NOT packaged |
| `scripts/eval/` | Real-model evaluation runner (API Groups A–I, dev/heldout split, browser stage, scoring, reporting) | Dev/CI only; NOT packaged |
| `scripts/ci/` | Pack checker, release checker, smoke test, chaos network audit, docs/i18n checker, unified metrics snapshot & reflect comparator | Dev/CI only; NOT packaged |
| `tests/` | Vitest unit, jsdom component, fuzz/DoS, legacy replay, SDK contract, and eval unit suites | Dev/CI only; NOT packaged |
| `.stitch/` | Machine-readable Stitch Loop configuration (`loops.json`) and sanitized baseline (`baseline.json`) | Dev/CI only; NOT packaged |

## 3. Repository Six Red Lines (Non-Negotiable Iron Laws)

1. **Committed Browser Bundle Parity**: Any edit to `client-src/`, `renderer-src/`, or browser-imported `src/` MUST run `npm run build` and keep `client/client.js` and `renderer/renderer.js` clean under `git diff --exit-code -- client/client.js renderer/renderer.js`.
2. **Build-Free Install & Strict Package Budget**: NEVER add `prepare`, `postinstall`, or install-time build hooks to `package.json`. Test/audit packages (e.g., `axe-core`) live strictly in `devDependencies`. Production `dependencies` remain minimal (`@deepseek-ai/schemastery`, `semver`). The default npm tarball MUST stay <= 1,000,000 bytes and pass `scripts/ci/check-pack.mjs`.
3. **Zero Sandbox / CSP / Assertion Relaxation**: Widget frames stay `<iframe sandbox="allow-scripts allow-forms">` (NEVER `allow-same-origin`, `allow-top-navigation`, `allow-popups`, `allow-downloads`) with `default-src 'none'`, `form-action 'none'`, `base-uri 'none'`, and document-bound `MessageChannel` + per-document token. Catalog text renders as React text, never raw HTML. NEVER weaken security checks or test assertions to get green CI.
4. **Local-First & Explicit User Authority**: Browser-computable interactions (sorting, searching, filtering, paging, exporting, chart hover/toggle, plot/computed sliders, map pan/zoom, tab switching) MUST execute locally with 0 model calls. Model follow-ups (`sendPrompt`), new sessions (`sessionTarget: "new"`), and controlled host actions require explicit, trusted user confirmation (`isTrusted`).
5. **Measurement Honesty & Evidence Separation**: NEVER fabricate passing metrics. Missing prerequisites (`DEEPSEEK_API_KEY`, Firefox/WebKit engines, local `dsh` binary) MUST be reported as `status: "skipped"` with an explicit reason. Mock E2E, Real-Model API, and Real-Model Browser layers remain strictly separate.
6. **Cross-Platform & CI Gate Integrity**: All scripts and tests MUST work on Windows (PowerShell 5.1 / cmd), Linux, and macOS on Node >= 22.13 without POSIX-only dependencies. Never break the 12 required merge checks in `.github/workflows/ci.yml` or the npm Trusted Publishing pipeline in `.github/workflows/release.yml`. Keep `SUPPORTED_DSH_RANGE`, `TESTED_DSH_VERSIONS`, and `package.json` `peerDependencies` aligned.

## 4. Cross-Loop Arbitration Priority

When two Loops propose conflicting changes (e.g., visual polish vs. bundle budget, or UX convenience vs. security containment), resolve strictly in this order:

1. **Tier 1 — 安全与隐私 (Security & Privacy)**: `security-privacy`
2. **Tier 2 — 正确性与向后兼容 (Correctness & Backward Compatibility)**: `protocol-data-state-replay`, `genai-quality-routing`, `compat-multisurface-chaos`, `onboarding-sdk-release-rollback`
3. **Tier 3 — 无障碍与基础可用性 (Accessibility & Core Usability)**: `accessibility-system-ux`
4. **Tier 4 — 性能与稳定性 (Performance & Stability)**: `performance-streaming-resources`
5. **Tier 5 — 视觉美学与包体优化 (Visual Craft & Bundle Optimization)**: `frontend-visual-design-system`
6. **Tier 6 — 文档与体验增强 (Docs, i18n & Field Discovery)**: `docs-i18n-field-discovery`

No lower-tier PR may breach any higher-tier guardrail. Any `guardrail_breached` verdict in `Reflect` blocks merge regardless of improvements in lower-priority metrics.

## 5. Meta-Loop Governance (L0)

- **WIP Cap**: At most **1 open PR per Loop** at any moment (maximum 9 concurrent autonomous PRs across the repository, prioritized by tier).
- **Automatic Downgrade to `suggestions_only`**: A Loop automatically downgrades from PR-proposing to suggestion-only mode when:
  - Human PR acceptance/merge rate drops below **50%** (evaluated over the last >= 4 closed PRs for that Loop), OR
  - **2 consecutive `Reflect` cycles** fail to improve the Loop's primary metrics (`unchanged` or `regressed`).
- **Anti-Overfitting & Assertion Calibration**:
  - `genai-quality-routing` enforces strict `dev` vs. `heldout` split separation. Prompt/guidance edits may only iterate against `dev`; `heldout` is evaluated solely as a release/nightly gate.
  - Automated assertions (visual, a11y, routing) undergo periodic human sampling; false positive rate MUST stay **< 3%** (`manualCalibration.falsePositiveRate < 0.03`). If exceeded, pause automated PRs for that Loop and calibrate assertions first.
- **Compute & Paid API Circuit Breakers**:
  - PR lightweight signal workflow budget: **<= 10 minutes** wall-clock, **¥0** model API spend.
  - Nightly zero-API full signal workflow budget: **<= 35 minutes** wall-clock, **¥0** model API spend.
  - On-demand real-model evaluation budget: **<= ¥5 per run**, **<= ¥30 per month**; never auto-triggered on pull requests.

## 6. The 9+1 Loop Architecture Summary

| Loop ID | Kind | Priority Tier | Core Scope | Primary Signal Command(s) |
|---|---|---|---|---|
| `meta-governance` (L0) | Meta | Governance | WIP Cap, PR acceptance rate, Reflect stagnation, Dev/Heldout separation, false positive rate, cost caps | `npm run loop:reflect` |
| `security-privacy` | Built-in | 1 (Security) | 39/39 sandbox/CSP boundary, delayed-load containment, XSS/proto/CSV/prompt injection, DoS, CVE=0, 0 Referer & tile attribution | `npm run e2e:security`, `npm test`, `npm run loop:chaos` |
| `performance-streaming-resources` | Built-in | 4 (Perf) | Streaming CLS <0.05, 0 iframe rebuilds, 0 height jitter, FPS >=55, INP p95 <50ms, bundle budgets, 20-turn heap/WebGL/storage | `npm run loop:perf`, `node scripts/ci/check-pack.mjs` |
| `accessibility-system-ux` | Built-in | 3 (A11y) | axe-core Critical/Serious=0, WCAG AA dual-theme contrast, keyboard/focus restore, >=44px coarse targets, IME `isComposing`, HTTP clipboard, 200% zoom, `forced-colors`, reduced-motion, `@media print` | `npm run loop:frontend` |
| `genai-quality-routing` | Custom | 2 (Correctness) | >=97% first-attempt schema valid, Group F `no-ui` <=3% & `needs-ui` <=5%, Group G/H/I (new components, 10–30 distractor tools, anti-hallucination), multi-model drift <=8%, token delta <=+5% | `npm test`, `npm run eval:real` (manual) |
| `frontend-visual-design-system` | Custom | 5 (Visual) | 39 components + compose + widget × 2 themes × 3 widths × edge states, 0 overflow, 0 SVG label overlap, 0 tooltip clip, token SSOT (`styles.ts` vs `theme.ts`), 0 dead CSS, cross-engine | `npm run loop:frontend` |
| `protocol-data-state-replay` | Custom | 2 (Correctness) | 1,000+ payload fuzzing, `expr`/`computed` precision & `null!==0`, timezone/antimeridian/CSV BOM, patch 0 phantom fields, multi-tab/cross-session isolation, Golden Session replay, Client vs Portable parity | `npm test` (`fuzz-data-dos`, `legacy-replay`) |
| `compat-multisurface-chaos` | Custom | 2 (Correctness) | 3 OS × DSH stable/next/alpha (<48h MTTR), Desktop/Remote latency/clock-skew/reconnect, Cordis 10× hot reload 0 leaks, CDN hang/tile 429/media failure <5s degrade, offline pack 100% | `npm run loop:chaos`, `npm test`, `ci.yml` |
| `onboarding-sdk-release-rollback` | Custom | 2 (Correctness) | 3 OS CLI `install`/`doctor`/`uninstall` + legacy migration, 15 configs + 10 volatile live updates + `/ui`, 6 public exports & `.d.ts` snapshot, extension template, OIDC/SHA256 & emergency kill-switch rollback | `npm test` (`sdk-config-lifecycle`, `cli`), `npm run release:check` |
| `docs-i18n-field-discovery` | Custom | 6 (Docs/Field) | Bilingual README + `docs/*` vs code constants 0 drift, 0 dead links, 4 i18n surfaces 0 missing keys, `screenshots.json` assets, `diagnose` 0 leaks, >=80% bug->regression conversion, roadmap clustering | `npm run loop:docs`, `npx ... diagnose` |
