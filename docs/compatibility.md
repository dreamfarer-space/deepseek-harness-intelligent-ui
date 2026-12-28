# Compatibility

## Supported versions

| Plugin | DeepSeek Harness (`@deepseek-ai/dsh`) | Node.js | OS |
|---|---|---|---|
| ≥ 0.2.19 | `>=0.1.7-rc.1 <0.5.0-0` (0.1.7 – 0.4.x, prereleases included) | ≥ 22.13 for the plugin; DSH 0.2.2 – 0.2.3-alpha.1 requires `>=24.9.0`; DSH ≥ 0.2.3-alpha.2 / 0.3.0 / 0.4.0 requires `^24.22.3 \|\| >=26.13.1` | Windows, Linux, macOS |
| 0.2.18 | `>=0.1.7-rc.1 <0.4.0-0` (0.1.7 – 0.3.x, prereleases included) | ≥ 22.13 for the plugin; DSH 0.2.2 – 0.2.3-alpha.1 requires `>=24.9.0`; DSH ≥ 0.2.3-alpha.2 / 0.3.0 requires `^24.22.3 \|\| >=26.13.1` | Windows, Linux, macOS |
| 0.2.0 – 0.2.17 | `>=0.1.7-rc.1 <0.3.0-0` (0.1.7 – 0.2.x, prereleases included) | ≥ 22.13 for the plugin; DSH ≥ 0.2.2 requires `>=24.9.0` | Windows, Linux, macOS |
| 0.1.0 | `0.2.0-rc.1` only (installed from a checkout as `dsh-intelligent-ui`) | ≥ 22.13 | Windows |

DSH enforces the range itself. Before it adds a plugin to a profile, its plugin manager checks the plugin's `@deepseek-ai/dsh*` `peerDependencies` against the running DSH (`evaluatePluginCompatibility`, prereleases included). A version outside the range is refused with `… is incompatible with dsh X`, and nothing is installed. `npx deepseek-harness-intelligent-ui doctor` reports the same result before you try.

The peers are marked optional in `peerDependenciesMeta` because DSH itself provides them. The ranges still gate the install, and pnpm no longer prints "missing peer" warnings.

## What is tested

[CI](../.github/workflows/ci.yml) runs the following checks on pull requests and pushes to `main`. Nightly, manual and release runs expand both matrices.

- **Unit and component tests, typecheck, bundle freshness and package contents.** Ubuntu and Windows run Node 22.13.0 and 24. macOS runs Node 24, with Node 22.13.0 added in full runs. `tests/compat.test.js` checks DSH's compatibility gate against `package.json` for every tested version and versions just outside the range. The Node 24 job runs `e2e:controlled`, `e2e:security` and `e2e:extensions` once per OS.
- **DSH compatibility.** PRs and pushes to `main` test `0.1.7-rc.2`, `0.2.0-rc.1` and `latest` on Ubuntu. Full runs test these versions plus `next` and `alpha` on Ubuntu, Windows and macOS. The two pinned versions run on Node 22 and the three tags run on Node 24. Each job runs these steps.
  1. Install or restore the DSH CLI and check its version.
  2. Run `npm pack`.
  3. Run `scripts/ci/smoke.mjs`, which installs the tarball with `dsh plugin add`, checks the version gate, profile manifest, bundle row (`--dump-config`) and shipped client bundle, then boots DSH Web and scans the log.
  4. Run the full browser E2E (`scripts/e2e/run-all.mjs --spec <tgz>`) against real DSH Web with the scripted mock model, plus `e2e:extensions:dsh`.

  CI resolves `latest`, `next` and `alpha` at run time. Failures on `next` and `alpha` are advisory.

  Windows and macOS nightly and manual runs cache the isolated CLI installation by OS, architecture, Node version, resolved DSH version and UTC calendar week. A new week or version triggers a fresh install. Ubuntu and release jobs always install the CLI from scratch.

Each release also installs the **published** package from npm on all three OSes (`.github/workflows/release.yml`).

### Local verification on Windows (2026-10-10, plugin 0.2.0 tarball)

| DSH | Install smoke test (8 checks) | Browser E2E (24 checks) |
|---|---|---|
| 0.1.7-rc.2 | pass | pass |
| 0.2.0-rc.1 | pass | pass |
| 0.2.0-rc.2 (`latest`) | pass | pass |
| 0.2.1-alpha.2 | pass | pass |
| 0.2.1-alpha.4 (re-verified 2026-10-15 with the 0.2.2 tarball) | pass (9 checks) | pass |

### Local verification on Windows (2026-10-17, plugin 0.2.4 + controlled/offline changes)

| DSH (cordis) | Install smoke test (9 checks) | Browser E2E (30 checks) |
|---|---|---|
| 0.2.1-alpha.5 (`alpha`, cordis 4.0.5) | pass | pass |
| 0.2.1-rc.2 (`next`, cordis 4.0.5) | pass | pass |

### Local verification on Windows (2026-10-27, plugin 0.2.10 tarball)

| DSH (cordis) | Install smoke test (9 checks) | Browser E2E (43 checks) | DSH extension E2E |
|---|---|---|---|
| 0.2.1-rc.3 (cordis 4.0.5) | pass | pass | — |
| 0.2.1-rc.4 (`next`, cordis 4.0.5) | pass | pass | pass |
| 0.2.2-alpha.2 (`alpha`, cordis 4.0.6-alpha.1) | pass | pass | pass |

### Local verification on Windows (2026-11-06, plugin 0.2.13 tarball + PTC/SessionProjection support)

| DSH (cordis) | Install smoke test (9 checks) | Browser E2E (52 checks) | DSH extension E2E | Offline & Security E2E |
|---|---|---|---|---|
| 0.2.2-rc.1 (`latest`, cordis 4.1.0) | pass | pass (52/52) | pass | pass |
| `master` source (`fcc0ad4621`, cordis 4.1.0) | pass | pass (51/51) | pass | pass |

### Local & CI verification (2026-11-19, Node 24.22.2 on Windows + GitHub Actions 3-OS CI)

| DSH (cordis) | Install smoke test (9 checks) | Browser E2E (incl. PTC `17a`/`17b`) | DSH extension E2E |
|---|---|---|---|
| 0.2.2-rc.2 (cordis 4.1.0) | pass (local Windows) | — | — |
| 0.2.2-rc.3 (cordis 4.1.0) | pass (local Windows) | — | — |
| 0.2.2-rc.4 (cordis 4.1.0) | pass (local Windows) | pass (51/51 local Windows) | pass (local Windows) |
| 0.2.2-rc.5 (`latest`/`next`, cordis 4.1.0) | pass (local Windows + 3-OS CI) | pass (51/51 local Windows; 52/52 Ubuntu/macOS/Windows CI) | pass (local Windows + 3-OS CI) |

### Local verification on Windows (2026-12-12, Node 24.22.2, plugin 0.2.17 + 0.3.x compat tarball)

> Note: this local Windows machine ran Node `24.22.2` (one patch below upstream DSH `>=0.2.3-alpha.2`'s `^24.22.3 || >=26.13.1` engine floor; `npm` emits `EBADENGINE` and `doctor` flags it as expected). Compliant Node `24.22.3+` verification runs in GitHub Actions CI (`workflow_dispatch` / nightly `next` & `alpha` jobs).

| DSH (cordis) | Install smoke test (9 checks) | Browser E2E (incl. PTC `17a`/`17b` & Plugin Manager `18`) | DSH extension E2E |
|---|---|---|---|
| 0.2.2-rc.1 (cordis 4.1.0) | pass | — | — |
| 0.2.3-alpha.4 (cordis 4.2.0) | pass | pass (51/51) | — |
| 0.3.0-alpha.1 (`alpha`, cordis 4.2.0) | pass | pass (51/51) | — |
| 0.3.0-rc.1 (`next`, cordis 4.2.0) | pass | pass (52/52) | pass |

### Local verification on Linux (2026-12-24, Node 24.24.0, plugin 0.2.18 + 0.4.x compat tarball)

| DSH (cordis) | Install smoke test (9 checks) | Browser E2E (incl. PTC `17a`/`17b` & Plugin Manager `18`) | DSH extension E2E |
|---|---|---|---|
| 0.4.0-alpha.1 (`alpha`, cordis 4.2.2-alpha.3) | pass | pass (56/56) | pass |

### Local & CI verification (2026-12-28, Node 24.22.2 on Windows + GitHub Actions CI)

| DSH (cordis) | Install smoke test (9 checks) | Browser E2E (incl. PTC `17a`/`17b` & Plugin Manager `18`) | DSH extension E2E |
|---|---|---|---|
| 0.3.0-rc.5 (cordis 4.2.1) | pass (local Windows) | — | — |
| 0.4.0-alpha.2 (cordis 4.2.2-alpha.4) | pass (local Windows) | — | — |
| 0.4.0-alpha.3 (`alpha`, cordis 4.2.2-alpha.4) | pass (local Windows + Ubuntu/Windows CI) | pass (56/56 Ubuntu/Windows CI) | pass (Ubuntu/Windows CI) |
| 0.4.0-rc.1 (`latest`/`next`, cordis 4.3.0) | pass (local Windows + 3-OS CI) | pass (56/56 local Windows + 3-OS CI) | pass (local Windows + 3-OS CI) |

**Known API differences between DSH versions:**

- **0.1.x:** shows a first-run notice whose Continue button is enabled only after a delay. The E2E driver waits for it.
- **0.2.1-alpha:** dropped the `useToolCallArgumentsPartial` hook for tool views. Streaming previews now read the call's growing `block.args` view instead (`client-src/stream/args.ts`).
- **0.2.2+:** ships with `@deepseek-ai/cordis@4.1.0` and the **PTC (`Programmatic Tool Calling`)** agent preset (`run_code`), which dispatches nested tool calls as `tool/ptc-dispatch` events omitted from `session.deriveMessages()`. `client-src/turn.ts` routes `tool/ptc-dispatch` to its owning Turn via `rootCallId` so PTC UIs render in `TurnTail`, and `src/plugin.js` registers a host-only `SessionProjection` (`intelligent-ui.catalog-uis`) so `ui_patch` works across PTC sub-calls and `/compact` compaction.
- **0.2.3+ / 0.3.0+:** raises DSH's `engines.node` to `^24.22.3 || >=26.13.1` from `0.2.3-alpha.2` onward (`nodeRangeForDsh()` in `src/compat.js` and `doctor` in `bin/cli.mjs` enforce this range), upgrades `@deepseek-ai/cordis` to `4.2.0`, `@deepseek-ai/schemastery` to `3.20.x` and the web client to React 19, and emits structured cancellation codes `ABORTED` and `ABORTED_BEFORE_DISPATCH` on cancelled tool calls alongside the synthetic `interrupted` code (`interrupted()` in `client-src/types/dsh.ts` accepts all three). Dynamic `immediately: true` UI packages (`ui-slots`, `ui-primitives`, `ui-dockkit`) stay out of `dsh.client.inject` so the manifest stays backward-compatible with DSH `0.1.7`–`0.4.x`.
- **0.4.0+:** upgrades `@deepseek-ai/cordis` to `4.3.0` and `@deepseek-ai/schemastery` to `3.21.x`, standardizes PTC on `scoped-repl`, removes `@deepseek-ai/dsh-agent-tool-presentation` and the legacy workflow/Ralph tools, changes Cordis associated service separators (`.` → `:`) and `ctx.on()`/`ctx.once()` options, and introduces checkpoint-based compaction. This plugin remains compatible without version branching because it uses root Cordis service names, `SessionProjection` (`intelligent-ui.catalog-uis`, `stateVersion: 2`), and lazy slot injection.

Linux and macOS results come from the GitHub Actions matrix.

## Adding a DSH version

1. Install it locally. To leave your global `dsh` alone, use a scratch prefix: `npm i -g --prefix /tmp/dsh-x @deepseek-ai/dsh@<v>`.
2. Run `DSH_BIN=/tmp/dsh-x/bin/dsh npm run smoke` and `DSH_BIN=… npm run e2e:all`.
3. If the version falls outside the range (for example 0.5.x), widen `SUPPORTED_DSH_RANGE` in `src/compat.js` and the matching `peerDependencies` in `package.json`. `tests/compat.test.js` fails until they agree.
4. Add the version to `TESTED_DSH_VERSIONS` in `src/compat.js` (and, if it should be pinned directly in CI, to the `compat` matrix in `.github/workflows/ci.yml`).
5. If a DSH API changed, fix it with feature detection at the call site, not with version checks. Client slots are injected lazily (`ctx.slots.inject`), and the system-prompt section is optional.
6. Release a minor version.
