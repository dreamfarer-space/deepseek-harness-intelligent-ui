# Contributing to deepseek-harness-intelligent-ui

`deepseek-harness-intelligent-ui` is an MIT-licensed plugin for DeepSeek Harness (DSH), published to npm. It renders generative UI inside the chat: a declarative component catalog plus sandboxed streaming HTML widgets.

## Requirements and local setup

- **Local plugin development** (builds, unit/DOM tests, typecheck, standalone browser checks): Node.js `>=22.13.0` (`engines.node` in [`package.json`](package.json); CI tests Node `22.13.0` and `24`).
- **Real DSH integration tests** (`smoke`, `e2e:all`, `e2e:extensions:dsh`) also need a Node.js version accepted by the target DSH runtime:
  - DSH `0.2.2` – `0.2.3-alpha.1`: Node.js `>=24.9.0`.
  - DSH `0.2.3-alpha.2` and `0.3.x`: Node.js `^24.22.3 || >=26.13.1`.
  - Treat [`src/compat.js`](src/compat.js) and [`docs/compatibility.md`](docs/compatibility.md) as the authoritative sources for supported DSH and Node.js ranges.
- npm for this repository's own scripts. DSH installs plugins with pnpm, which CI installs separately.

```bash
npm ci          # exactly the locked dependency tree CI uses
npm run build   # regenerate the committed browser bundles
npm test
npm run typecheck
```

- `npm run build` regenerates `client/client.js` and `renderer/renderer.js` from `client-src/` and `renderer-src/`.
- `npm test` runs the Vitest suite under `tests/`.
- `npm run typecheck` runs `tsc -p tsconfig.json`.

## The bundle rule

`client/client.js` and `renderer/renderer.js` are generated but committed.

- After editing `client-src/`, `renderer-src/`, or a shared `src/` module that the browser entry points import (for example [`src/catalog/catalog.js`](src/catalog/catalog.js)), run `npm run build` and commit both bundles.
- CI fails with `"Client/renderer bundle is stale"` when the committed bundles differ from a fresh build.

## Other checks

You do not need to run the full test matrix for every change. After `npm test` and `npm run typecheck`, pick the targeted checks that match what you edited:

| Change area | Recommended checks | Prerequisites |
|---|---|---|
| Browser UI, styles, accessibility, or portable renderer | `npm run build`, `npm run loop:frontend:quick` | Chrome/Edge (`CHROME_PATH` overrides) |
| Streaming, widgets, or performance-sensitive client code | `npm run build`, `npm run loop:perf:quick`, `npm run e2e:security` | Chrome/Edge |
| Controlled host actions | `npm run build`, `npm run e2e:controlled` | Chrome/Edge |
| Component extensions (`src/catalog/extensions.js`, `examples/component-extension/`) | `npm run build`, `npm run e2e:extensions` (plus `npm run e2e:extensions:dsh` for DSH host integration) | Chrome/Edge (`dsh` + `pnpm` for `:dsh`) |
| Packaging, [`package.json`](package.json) (`files`/`exports`/dependencies), or bundles | `npm run build`, `node scripts/ci/check-pack.mjs` | Node.js |
| Docs, translations, catalog/config/compat metadata, or third-party notices | `npm run loop:docs` | Node.js |
| Offline resource pack (see [`docs/offline-resources.md`](docs/offline-resources.md)) | `npm run build:offline`, `npm run verify:offline`, `npm run e2e:offline` | Chrome/Edge |
| DSH integration, CLI install, or compatibility | `npm run smoke -- --spec <tarball>`, `npm run e2e:all` | `dsh` (`DSH_BIN`), `pnpm` (plus Chrome/Edge for `e2e:all`) |
| Release preparation (maintainers) | `npm run release:check` | Node.js |

Notes:

- [`scripts/ci/check-pack.mjs`](scripts/ci/check-pack.mjs) enforces the packed npm tarball contents and a 1,000,000-byte packed size limit.
- `npm run e2e:all` drives a real DSH Web UI in Chrome with a scripted mock model; `npm run smoke -- --spec <tarball>` installs a packed tarball into a throwaway DSH home and verifies boot without a browser.
- `npm run release:check` validates release consistency (version, changelog section, bundles).

## Tests

- Test files live in `tests/` and match `tests/**/*.test.{js,ts,tsx}` (configured in [`vitest.config.ts`](vitest.config.ts)).
- Run `npx vitest list --filesOnly` to list all currently discovered test files, or `npm test -- tests/<file>` to run a single file.
- React client component tests generally use the `.client.test.tsx` suffix; the portable renderer has its own [`tests/portable.renderer.test.tsx`](tests/portable.renderer.test.tsx).
- The default Vitest environment is Node. A test that needs a DOM opts in with `// @vitest-environment jsdom` at the top of the file.

## Code style

- No formatter or linter is configured. Match the file you are editing.
- Two-space indentation, single quotes, ESM only. Host `src/` JavaScript terminates statements with semicolons; ordinary TypeScript and TSX in `client-src/` and `renderer-src/` generally omits them.
- `client-src/` and `renderer-src/` are TypeScript and React. `src/` (tools, catalog, plugin) is plain ESM JavaScript.
- Code must work on Linux, macOS and Windows: no POSIX-only assumptions in scripts, and mind CRLF.
- Do not add `prepare` or `postinstall` scripts. DSH installs plugins with build scripts blocked, so installation has to stay build-free.
- Treat widget and component content as untrusted: render it as text or inside the existing sandbox, never execute it in the host, and never send it to a model implicitly.

## Commits and pull requests

- Conventional Commits are the house style: `type(scope): summary` in the imperative mood, one logical change per commit. Types in use: `feat`, `fix`, `docs`, `refactor`, `test`, `ci`, `chore`, `perf`. Nothing enforces this automatically.
- Keep a PR focused. Describe the problem and the resulting behaviour, list what you ran to verify it, and disclose anything you did not verify.
- Link an issue with `Closes #123` when the PR resolves one.
- Do not force-push a branch someone is reviewing, and never move or delete a release tag.
- `main` is protected: repository rules reject direct pushes, require a pull request, and require the branch to be up to date with the eight status checks listed under [Required checks](#required-checks) passing before merge.

## Required checks

Not every CI job that runs automatically on a pull request is a required merge check. On pull requests and pushes to `main`, GitHub requires **eight** status checks from [`.github/workflows/ci.yml`](.github/workflows/ci.yml):

- **Five `test · <os> · node <version>` jobs**: Ubuntu and Windows on Node `22.13.0` and `24`, and macOS on Node `24`. Each verifies the committed bundles, `typecheck`, `npm test` and `scripts/ci/check-pack.mjs`; the Node `24` jobs also run the standalone browser suites (`e2e:controlled`, `e2e:security`, `e2e:extensions`) once per OS.
- **Three `dsh <version> · ubuntu-latest` compatibility jobs**: install the packed plugin on Ubuntu with `0.1.7-rc.2`, `0.2.0-rc.1` and `latest`, then run install smoke tests, real DSH Web browser E2E (`e2e:all`) and `e2e:extensions:dsh`.

Additional jobs that run automatically on pull requests are **not** required merge checks:

- **`offline resources`** ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)): builds, verifies, browser-tests and smoke-installs the optional offline resource pack.
- **`stitch · pr lightweight`** ([`.github/workflows/stitch-signals.yml`](.github/workflows/stitch-signals.yml)): runs quick Stitch Loop signal collection and compares metrics against [`.stitch/baseline.json`](.stitch/baseline.json).

Nightly, manual (`workflow_dispatch`) and release runs expand the **CI** workflow to add macOS on Node `22.13.0` and test all five DSH targets (`0.1.7-rc.2`, `0.2.0-rc.1`, `latest`, `next`, `alpha`) on Ubuntu, Windows and macOS. Failures on `next` and `alpha` are advisory (`continue-on-error`). For platform-specific changes, run the **CI** workflow manually on your branch to check the full matrix before merging.

When adding DSH support, keep `SUPPORTED_DSH_RANGE` in [`src/compat.js`](src/compat.js) and the [`package.json`](package.json) peer ranges aligned, and update `TESTED_DSH_VERSIONS` together with the CI matrix — see [`docs/compatibility.md`](docs/compatibility.md).

## Stitch Loop signals

Structured quality metrics and baseline comparisons are configured in [`.stitch/loops.json`](.stitch/loops.json), documented in [`docs/stitch-loop.md`](docs/stitch-loop.md) and orchestrated by [`.github/workflows/stitch-signals.yml`](.github/workflows/stitch-signals.yml).

- **PR lightweight (`stitch · pr lightweight`)**: runs automatically on pull requests with zero model API calls (not a required merge check). It verifies bundles, typecheck and pack budget, then runs quick signal collection and baseline comparison.
- **Nightly full (`stitch · nightly zero-api full`)**: runs nightly (or manually via `workflow_dispatch` with `mode: nightly-full`) with zero model API calls, adding offline pack verification and the full visual/a11y/performance/chaos/security sweep.
- **On-demand real-model evaluation (`stitch · real-model eval (on-demand)`)**: manual `workflow_dispatch` only, explicitly opted in with a `DEEPSEEK_API_KEY` secret (see also [`.github/workflows/real-model-eval.yml`](.github/workflows/real-model-eval.yml) and `npm run eval:real`). Because it calls a paid model API, it never runs automatically on PRs and is **not** part of the default verification flow for regular contributors.

To inspect metrics and baseline comparisons:

- **In GitHub Actions**: open the workflow run's **Step Summary** (rendered from `metrics-summary.md`, showing per-loop `Reflect` verdicts against [`.stitch/baseline.json`](.stitch/baseline.json)) or download the uploaded artifact (`stitch-signals-pr`, `stitch-signals-nightly`, or `stitch-signals-real-model-<split>`), which contains `metrics-snapshot.json`, `metrics-summary.md` and harness reports/screenshots.
- **Locally**: run `npm run loop:snapshot` (or `node scripts/ci/metrics-snapshot.mjs --collect --quick --compare .stitch/baseline.json` for the quick PR profile) to generate `metrics-snapshot.json` and `metrics-summary.md`, and `npm run loop:reflect` to compare an existing snapshot against [`.stitch/baseline.json`](.stitch/baseline.json).

## Documentation and translations

- Plugin metadata translations live in [`locale/en.json`](locale/en.json) and [`locale/zh.json`](locale/zh.json).
- Browser UI translations live in the `zh` and `en` dictionaries in [`client-src/locales.ts`](client-src/locales.ts). The Chinese dictionary defines the key type; TypeScript checks the English one against it, so add keys to both.
- Keep [`README.md`](README.md) and [`README.zh-CN.md`](README.zh-CN.md) in sync, and record user-visible changes directly as concrete bullet points under `## [Unreleased]` in [`CHANGELOG.md`](CHANGELOG.md) (describe the actual change rather than copying PR titles or adding category subheadings, and tag the PR with `(#<pr>)`).
- Run `npm run loop:docs` to check bilingual docs/i18n parity, internal Markdown links, screenshot assets and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
- Deeper documentation lives in [`docs/`](docs/), including [`docs/compatibility.md`](docs/compatibility.md), [`docs/offline-resources.md`](docs/offline-resources.md), [`docs/component-extensions.md`](docs/component-extensions.md), [`docs/portable-renderer.md`](docs/portable-renderer.md), [`docs/stitch-loop.md`](docs/stitch-loop.md) and [`docs/releasing.md`](docs/releasing.md).

## Automation on your PR

- **CodeRabbit** handles automatic PR code review. The earlier custom Chinese AI PR review workflow has been removed.
- **AI Issue Labeler** ([`.github/workflows/ai-issue.yml`](.github/workflows/ai-issue.yml), documented in [`.github/automation/README.md`](.github/automation/README.md)) runs on the default branch for opened, edited and reopened issues. It adds up to three existing classification labels without removing human labels, leaves status, priority and assignment to maintainers, and never installs or executes PR code.
- Treat automated review comments as advisory: a maintainer's review and the eight required checks decide the merge.

## Reporting bugs

Use the [bug diagnostics issue template](.github/ISSUE_TEMPLATE/bug-diagnostics.yml) and include:

- The affected surface and environment details (OS, Node.js, DSH and plugin versions).
- Minimal reproduction steps (including the prompt or minimal component JSON if applicable), expected behaviour and actual behaviour.
- A privacy-redacted diagnostic bundle exported with:

```bash
npx deepseek-harness-intelligent-ui diagnose --out diagnostics.json
```

`diagnose` automatically strips API keys, Bearer tokens, URL credentials and local home paths, and runs a built-in zero-leak self-check (`"zeroSecretLeaks": true`). Always review `diagnostics.json` and any reproduction snippets manually before posting to make sure no secrets, private tokens or confidential data are exposed.

Do not report security or sandbox-escape vulnerabilities in public issues — see [Security](#security).

## Security

- Do not publish reproduction details in a public issue.
- This repository has GitHub private vulnerability reporting enabled: use **Security → Report a vulnerability** to reach the maintainer privately.

## Releases

- Maintainers only. [`docs/releasing.md`](docs/releasing.md) is the authority on release integrity and npm Trusted Publishing, implemented in [`.github/workflows/release.yml`](.github/workflows/release.yml).
- A release is a `v<version>` tag matching [`package.json`](package.json), on a commit reachable from `main`. The tag run executes CI, publishes through npm Trusted Publishing, verifies the registry contents, provenance and signatures, smoke-tests the published package on all three operating systems, and creates the GitHub Release with the verified tarball.
- Never reuse or overwrite a published version.

## Licence

Contributions are accepted under the MIT licence (see [`LICENSE`](LICENSE)).
