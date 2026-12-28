# Release integrity and npm authentication

Release changes through a reviewed PR first. Keep the current package version
while preparing fixes; after merge, move the entries under `## [Unreleased]` in
[`CHANGELOG.md`](../CHANGELOG.md) into a new `## [<version>]` section (published
verbatim as bilingual English + Chinese GitHub Release notes — use `### English`
with `#### Added` / `#### Changed` / `#### Fixed` and `### 中文` with
`#### 新增` / `#### 变更` / `#### 修复`, never `##` inside a version section;
write concrete change descriptions rather than PR titles, and tag each change
with `(#<pr>)`), then use `npm version patch` (or the intended release version)
to rebuild, commit and tag. Never move an existing release tag or overwrite a
published npm version.

The release workflow checks that the tagged commit is reachable from `origin/main`
(with opt-in support in `scripts/ci/release-check.mjs` for protected
`release/<major>.<minor>` maintenance branches once a `refs/heads/release/*`
protection ruleset is configured), runs the CI matrix,
publishes if the version is absent (to `next` for prereleases, `latest` for
`main` releases, or `release-<major>.<minor>` for backport hotfixes when `main`
is already ahead), then verifies registry integrity, every packed file,
`gitHead`, provenance repository/ref/commit and cryptographic signatures. A
registry/network/authentication error is not treated as "version absent". A retry
only reuses identical contents from the same source. The GitHub Release receives
the verified npm tarball (passing `--latest=false` for non-prerelease backport
tags so maintenance hotfixes never hijack GitHub's Latest release); an existing
different attachment fails instead of being overwritten.

The supported DSH prerelease peer ranges include the explicitly supported
0.2.0–0.2.4, 0.3.0–0.3.2 and 0.4.0–0.4.2 prerelease lines (and the matching
cordis 4.0.6, 4.1.0, 4.2.0, 4.2.1, 4.2.2, 4.3.0, 4.3.1 and 4.4.0 prerelease
ranges) so ordinary npm co-installation and DSH's own compatibility gate agree
on those versions. CI checks both semver behaviors.

## npm Trusted Publishing

Releases publish only through npm Trusted Publishing (OIDC); no npm token is
stored in GitHub. 0.2.2 was the first OIDC release, after which the old
granular token was revoked and the `NPM_TOKEN` secret removed.

The npm package's Settings → Trusted Publisher must keep matching exactly:

- provider: GitHub Actions
- owner: `dreamfarer-space`
- repository: `deepseek-harness-intelligent-ui`
- workflow filename: `release.yml`
- environment: `npm`
- **Allow npm dist-tag**: must be manually enabled (disabled by default on npmjs.com) so OIDC `dist-tag-rollback` runs can execute `npm dist-tag add` without tokens

The `publish` and live `recover` jobs need `id-token: write`, Node 24, and pinned
`npm@11.21.3` (OIDC publish needs Node ≥22.14 / npm ≥11.5.1; OIDC `npm dist-tag`
requires npm ≥11.21.0 or ≥12.2.0). npm logs a rejected token exchange only at
verbose level and then fails with a bare `ENEEDAUTH`, so the jobs run
verbosely and print the debug log's OIDC lines on failure. A mismatch above (or
forgetting to enable **Allow npm dist-tag**) is the usual cause; fix it on npm
and rerun the failed jobs.

Do not reintroduce a token fallback to get past an OIDC failure.

## Emergency dist-tag rollback and version deprecation

Never unpublish a broken version or overwrite an existing `v*` tag or GitHub
Release tarball. Instead:

1. Reassign the npm dist-tag back to a verified good version via the OIDC
   `dist-tag-rollback` action on [`.github/workflows/release.yml`](../.github/workflows/release.yml)
   (restricted to `refs/heads/main`).
2. Deprecate the faulty version locally with interactive 2FA (`npm deprecate`
   does not support OIDC token exchange in any current npm CLI version).
3. Annotate the broken version's GitHub Release with a `[!WARNING]` banner via
   the `annotate-release` action on `release.yml` without modifying or deleting
   the verified tarball asset.

### 1. Dry-run dist-tag rollback first (read-only, no `npm` environment)

In GitHub Actions → **Release** → **Run workflow** (must be run on `main`):

- `action`: `dist-tag-rollback`
- `target_version`: verified previous good semver (for example `0.2.17`)
- `dist_tag`: `latest` (or the affected maintenance tag such as `release-0.2`)
- `dry_run`: `true`

The `recover-dry-run` job runs with `contents: read` only (it does **not** bind
`environment: npm` and does **not** request `id-token: write`). In dry-run mode,
[`scripts/ci/registry-release.mjs`](../scripts/ci/registry-release.mjs):

1. Verifies `NODE_AUTH_TOKEN` is empty (enforcing tokenless OIDC).
2. Validates exact semver versions and dist-tag syntax (rejecting semver strings and unsafe characters).
3. Confirms `target_version` exists on npm, is **not deprecated** (when updating `latest`), matches its SHA-512 tarball integrity, and carries valid SLSA v1 provenance from `.github/workflows/release.yml`.
4. Prints the exact planned `npm dist-tag add --registry https://registry.npmjs.org -- <spec> <dist_tag>` command without mutating npm.

### 2. Execute the live OIDC dist-tag rollback

Re-run **Release** → **Run workflow** on `main` with the same inputs and `dry_run: false`:

1. Only when `dry_run: false` does the workflow enter the protected `recover` job (`environment: npm`, `id-token: write`, Node 24, pinned `npm@11.21.3`, `NODE_AUTH_TOKEN: ''`, `NPM_CONFIG_LOGLEVEL: verbose`).
2. Approve the `npm` environment deployment if required reviewers are configured.
3. Confirm the active dist-tags:

```bash
npm dist-tag ls deepseek-harness-intelligent-ui
```

### 3. Deprecate the faulty version locally with interactive 2FA

Because `npm deprecate` does not support OIDC token exchange, an authorized npm
maintainer must run deprecation locally with interactive 2FA (**never** add a
static `NPM_TOKEN` secret to GitHub Actions):

```bash
# 1. Authenticate interactively with hardware key / TOTP 2FA (short-lived session)
npm login --registry https://registry.npmjs.org

# 2. Deprecate the faulty version (place -- before positional arguments)
npm deprecate --registry https://registry.npmjs.org -- deepseek-harness-intelligent-ui@<broken_version> "<reason>"

# 3. Verify deprecation notice and log out immediately
npm view deepseek-harness-intelligent-ui@<broken_version> deprecated
npm logout --registry https://registry.npmjs.org
```

If npm also rejects an OIDC `dist-tag add` call (for example if **Allow npm dist-tag**
is not yet enabled), run the local verification drill first and execute
`npm dist-tag add` in the same short-lived 2FA session:

```bash
node scripts/ci/registry-release.mjs dist-tag --version <target_version> --dist-tag latest --dry-run
npm dist-tag add --registry https://registry.npmjs.org -- deepseek-harness-intelligent-ui@<target_version> latest
```

### 4. Annotate the broken GitHub Release (`annotate-release`)

After deprecating on npm, run **Release** → **Run workflow** on `main` with:

- `action`: `annotate-release`
- `broken_version`: faulty semver (for example `0.2.18`)
- `target_version`: optional recommended good semver (for example `0.2.17`)
- `reason`: concise 5–500 character single-line notice (must not start with `-` or contain release banner markers)
- `dry_run`: `true` first (runs in read-only `annotate-release-dry-run` with `contents: read`), then `false` (runs `annotate-deprecated-release` with `contents: write`)

This prepends an idempotent `[!WARNING]` deprecation banner to the `v<broken_version>`
GitHub Release notes without modifying or deleting its verified tarball asset.

## Maintenance-branch (`release/<major>.<minor>`) hotfix releases

`scripts/ci/release-check.mjs` supports `--allowed-refs` with strict naming
validation for maintenance branches (only `release/<major>.<minor>`, such as
`release/0.2`; arbitrary names like `release/temp` are rejected).

**Prerequisite before enabling in CI:** By default,
[`.github/workflows/release.yml`](../.github/workflows/release.yml) keeps
`--allowed-refs origin/main` so unreviewed `release/*` branches cannot bypass
commit ancestry checks before branch protection exists. Before cutting the first
maintenance branch:

1. Create an active branch protection ruleset for `refs/heads/release/*` requiring PR reviews and required CI checks (matching `main-required-ci`).
2. Update `release.yml` `preflight` to fetch `origin/release/*` and pass `--allowed-refs origin/main,origin/release/*`.

Once enabled, when `main` already contains unreleased changes and an earlier
stable line needs a patch:

1. Create a protected maintenance branch from the target release tag (for example `release/0.2` from `v0.2.17`).
2. Open a PR targeting `release/0.2` with the minimal fix and required CI checks.
3. After merge, update [`CHANGELOG.md`](../CHANGELOG.md) with the new `## [<version>]` section, run `npm version patch` (which rebuilds `client/client.js` and `renderer/renderer.js`, commits, and tags `v0.2.18`), and push both the branch and tag.
4. Dist-tag selection during `preflight`:
   - Prerelease versions (`X.Y.Z-*`) publish to `next` (GitHub Release uses `--prerelease`).
   - Stable versions reachable from `origin/main` publish to `latest`.
   - Backport hotfixes on `origin/release/<major>.<minor>` publish to `release-<major>.<minor>` when `origin/main` is already on a higher version (and GitHub Release passes `--latest=false` so it does not hijack Latest), or `latest` if `origin/main` is not ahead.
5. `publish` runs in the `npm` environment via OIDC with `--dist-tag "$DIST_TAG"`, followed by the 3-OS smoke test and GitHub Release creation.

## Repository settings (not stored in workflow YAML)

- Protect `main` (and `refs/heads/release/*` before enabling maintenance-branch releases in `release.yml`) with required PR checks.
- Create an active tag ruleset for `v*` to restrict tag creation and prevent
  tag updates/deletion. Limit bypass permissions to the intended maintainer.
- Configure the `npm` environment deployment branch and tag policy to allow
  **only** `v*` tags and the `main` branch (**never** select "All branches"),
  and configure **Required reviewers** on the `npm` environment so live OIDC
  publishes and dist-tag rollbacks require explicit maintainer approval.
- Enable **Allow npm dist-tag** in npmjs.com Settings → Trusted Publisher for
  OIDC dist-tag rollbacks.
- Consider immutable GitHub Releases once the release assets/notes are correct.

A workflow can enforce source ancestry, but it cannot substitute for these
repository and account settings. Password-change/login OTP emails also do not
identify their operator or prove which token is stored in GitHub.

References:

- https://docs.npmjs.com/trusted-publishers/
- https://docs.npmjs.com/generating-provenance-statements/
- https://docs.github.com/en/actions/reference/security/secure-use
