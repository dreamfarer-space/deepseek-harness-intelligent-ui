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
or a protected maintenance branch (`origin/release/*`), runs the CI matrix,
publishes if the version is absent (to `next` for prereleases, `latest` for
`main` releases, or `release-<major>.<minor>` for backport hotfixes when `main`
is already ahead), then verifies registry integrity, every packed file,
`gitHead`, provenance repository/ref/commit and cryptographic signatures. A
registry/network/authentication error is not treated as "version absent". A retry
only reuses identical contents from the same source. The GitHub Release receives
the verified npm tarball; an existing different attachment fails instead of being
overwritten.

The supported DSH prerelease peer ranges include the explicitly supported
0.2.0–0.2.4 and 0.3.0–0.3.2 prerelease lines (and the matching cordis 4.0.6,
4.1.0, 4.2.0, 4.2.1 and 4.3.0 prerelease ranges) so ordinary npm co-installation
and DSH's own compatibility gate agree on those versions. CI checks both semver
behaviors.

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

The publish job needs `id-token: write`, Node 24 and pinned npm 11.9.0 (OIDC
needs Node ≥22.14 / npm ≥11.5.1). npm logs a rejected token exchange only at
verbose level and then fails with a bare `ENEEDAUTH`, so the job publishes
verbosely and prints the debug log's OIDC lines on failure. A mismatch above is
the usual cause; fix it on npm and rerun the failed jobs of the same tag run.

Do not reintroduce a token fallback to get past an OIDC failure.

## Emergency dist-tag rollback and version deprecation

Never unpublish a broken version or overwrite an existing `v*` tag or GitHub
Release tarball. Instead, reassign the npm dist-tag back to a verified good
version and deprecate the faulty version using the `workflow_dispatch` trigger on
[`.github/workflows/release.yml`](../.github/workflows/release.yml).

### 1. Run a dry-run verification first

In GitHub Actions → **Release** → **Run workflow** (on `main`):

- `action`: choose `rollback-and-deprecate` (or `dist-tag-rollback` / `deprecate` individually)
- `target_version`: verified previous good semver (for example `0.2.17`)
- `broken_version`: faulty semver to deprecate (for example `0.2.18`)
- `dist_tag`: `latest` (or the affected maintenance tag such as `release-0.2`)
- `reason`: concise 5–500 character single-line notice explaining the regression and recommended version
- `dry_run`: `true`
- `annotate_github_release`: `true`

Approve the `npm` environment deployment if required. In dry-run mode,
[`scripts/ci/registry-release.mjs`](../scripts/ci/registry-release.mjs):

1. Verifies `NODE_AUTH_TOKEN` is empty (enforcing tokenless OIDC).
2. Validates exact semver versions, dist-tag syntax (rejecting semver strings and unsafe characters), and deprecation reason formatting.
3. Confirms `target_version` exists on npm, is **not deprecated** (when updating `latest`), matches its SHA-512 tarball integrity, and carries valid SLSA v1 provenance from `.github/workflows/release.yml`.
4. Prints the exact planned `npm dist-tag add`, `npm deprecate`, and GitHub Release warning banner without mutating npm or GitHub.

### 2. Execute the live recovery

Re-run **Release** → **Run workflow** with the same inputs and `dry_run: false`:

1. The `recover` job runs in the `npm` deployment environment with `id-token: write`, Node 24, pinned `npm@11.9.0`, `NODE_AUTH_TOKEN: ''`, and `NPM_CONFIG_LOGLEVEL: verbose`.
2. For `rollback-and-deprecate`, it verifies `target_version`, points `dist_tag` back to `target_version`, and deprecates `broken_version`.
3. When `annotate_github_release: true` and a version was deprecated, the `annotate-deprecated-release` job prepends a `[!WARNING]` deprecation banner to the broken tag's GitHub Release notes without modifying or deleting the verified tarball asset.
4. Confirm the active dist-tags and deprecation notice:

```bash
npm dist-tag ls deepseek-harness-intelligent-ui
npm view deepseek-harness-intelligent-ui@<broken_version> deprecated
```

## Maintenance-branch (`release/*`) hotfix releases

When `main` already contains unreleased changes and an earlier stable line needs
a patch:

1. Create a protected maintenance branch from the target release tag (for example `release/0.2` from `v0.2.17`).
2. Open a PR targeting `release/0.2` with the minimal fix and required CI checks.
3. After merge, update [`CHANGELOG.md`](../CHANGELOG.md) with the new `## [<version>]` section, run `npm version patch` (which rebuilds `client/client.js` and `renderer/renderer.js`, commits, and tags `v0.2.18`), and push both the branch and tag.
4. `release.yml` preflight fetches `origin/main` and `origin/release/*` and runs `scripts/ci/release-check.mjs --allowed-refs origin/main,origin/release/*`, allowing commits reachable from `origin/main` or `origin/release/*` while failing closed on unreviewed branches.
5. Dist-tag selection during `preflight`:
   - Prerelease versions (`X.Y.Z-*`) publish to `next`.
   - Stable versions reachable from `origin/main` publish to `latest`.
   - Backport hotfixes on `origin/release/*` publish to `release-<major>.<minor>` when `origin/main` is already on a higher version, or `latest` if `origin/main` is not ahead.
6. `publish` runs in the `npm` environment via OIDC with `--dist-tag "$DIST_TAG"`, followed by the 3-OS smoke test and GitHub Release creation.

## Interactive local 2FA fallback (if npm rejects an OIDC recovery call)

If npm rejects an OIDC token exchange for `npm dist-tag add` or `npm deprecate`
(for example due to a temporary registry-side OIDC restriction), check the
`Show npm OIDC diagnostics` step output first. **Never** create or store a
static `NPM_TOKEN` secret in GitHub Actions to bypass the failure. Instead, an
authorized npm maintainer can perform the recovery interactively with local 2FA:

```bash
# 1. Verify target version integrity & provenance locally before touching dist-tags
node scripts/ci/registry-release.mjs dist-tag \
  --version <target_version> \
  --dist-tag latest \
  --dry-run

# 2. Authenticate interactively with hardware key / TOTP 2FA (short-lived session)
npm login --registry https://registry.npmjs.org

# 3. Point dist-tag back to the verified good version and deprecate the broken version
npm dist-tag add deepseek-harness-intelligent-ui@<target_version> latest --registry https://registry.npmjs.org
npm deprecate deepseek-harness-intelligent-ui@<broken_version> "<reason>" --registry https://registry.npmjs.org

# 4. Verify registry state and log out immediately
npm dist-tag ls deepseek-harness-intelligent-ui
npm view deepseek-harness-intelligent-ui@<broken_version> deprecated
npm logout --registry https://registry.npmjs.org
```

Afterward, optionally run `node scripts/ci/registry-release.mjs annotate-release`
(or `gh release edit v<broken_version>`) to prepend the deprecation warning
banner to the GitHub Release without touching its tarball assets.

## Repository settings (not stored in workflow YAML)

- Protect `main` and `release/*` maintenance branches with required PR checks.
- Create an active tag ruleset for `v*` to restrict tag creation and prevent
  tag updates/deletion. Limit bypass permissions to the intended maintainer.
- Configure the `npm` environment's deployment rules and reviewers as needed.
- Consider immutable GitHub Releases once the release assets/notes are correct.

A workflow can enforce source ancestry, but it cannot substitute for these
repository and account settings. Password-change/login OTP emails also do not
identify their operator or prove which token is stored in GitHub.

References:

- https://docs.npmjs.com/trusted-publishers/
- https://docs.npmjs.com/generating-provenance-statements/
- https://docs.github.com/en/actions/reference/security/secure-use
