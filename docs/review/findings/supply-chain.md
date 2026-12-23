
# Supply chain and release findings (review 2026-12, commit 2659e19)

Reviewer role: Supply chain and release. Read-only, no network. `git rev-parse HEAD` = `2659e1901245fd2f240c6518bb004573145df4a0` at start and end. `node_modules` is present in the worktree (installed from the lockfile), so I read `electron-updater` and the MCP SDK sources there; line references to them say so.

## Coverage

The per-role lists of files read are not published in this version.

## Findings

### Role: Supply chain and release

### SUP-01 · Windows and Linux updates are trusted on a sha512 that lives in the same GitHub release; there is no code signature anywhere
- Status: Open
- Team / role: Supply chain / Release and auto-update
- Severity: Medium (rated High by the team, lowered in verification)
- Type: security
- Evidence: `package.json:73-79` (the `win` block has only `target` and `icon`: no `certificateFile`, `publisherName`, `signtoolOptions`); `.github/workflows/release.yml` (no `CSC_*`, `WIN_CSC_*` or signing step anywhere; `contents: write` publish at `:109`, `softprops/action-gh-release` with `files: release/*` at `:116-119`); `node_modules/electron-updater/out/NsisUpdater.js:85-90` (`publisherName == null` → `return null`, i.e. verification is skipped); `src/main/updater.ts:19-20` (`autoDownload = true`, `autoInstallOnAppQuit = true` on non-mac); `src/main/updater.ts:171-176` (`quitAndInstall(true, true)`: silent install and relaunch).
- Scenario: an attacker who can write to the GitHub release (stolen maintainer token or an Actions `contents: write` token, a compromised `softprops/action-gh-release` or a malicious dependency executed in the publish job, or simply a release edited by hand) replaces `Argos-Setup-x.y.z.exe` and rewrites `latest.yml` with the new file's sha512 and a higher version. Every installed Windows copy asks `latest.yml` at launch+10 s and then every 4 h (`updater.ts:111-116`), downloads, checks the sha512 it just read from the same attacker-controlled file, and installs silently on the next quit (or on a notification click). The same holds for the AppImage (`latest-linux.yml`). The installer then runs as the user, who on the systems team holds SSH keys, `safeStorage` credentials, Claude and Codex logins and VPN configs. Windows itself shows no SmartScreen or UAC prompt on this path because the updater launches the installer directly. Downgrade protection does not help here: `AppUpdater.js:355-362` only blocks a lower version, and the attacker publishes a higher one. Precondition: control of the release assets (not of the source tree, so branch protection and CODEOWNERS do not stop it).
- Proposed fix: sign the Windows installer (Authenticode) and set `win.publisherName` (or `signtoolOptions.publisherName`) so electron-updater's `verifySignature` (`NsisUpdater.js:99`) compares the signer's CN before running anything; SignPath Foundation (free for open source), Azure Trusted Signing or an EV/OV certificate are the options, maintainer's choice. Independently of signing: enable GitHub "immutable releases" so assets cannot be replaced after publication, and give the publish job a fine-grained environment with required reviewer (`environment: release`) so the token that can edit releases is not the one a stolen laptop session holds. Effort: M (certificate and CI wiring) / S (immutable releases and environment). Risk of the fix: the first signed build changes the publisher identity, so existing installs updating from unsigned to signed must still be accepted (electron-updater verifies only the new installer's signature against the configured name, so the transition works); wrong CN string blocks all updates, so test on a pre-release first.
- Confidence: high on the code path (read in `NsisUpdater.js` and the workflow). Not verified: the GitHub side (who holds a token that can edit releases, whether releases are immutable), and Linux AppImage updater source (not opened; assumed the same sha512-only model).

### SUP-02 · `git` and other bare-name spawns on Windows resolve in the current directory first; a repository carrying `git.exe` runs it when Argos shows its status
- Status: Fixed in #146
- Team / role: Supply chain / Binaries run at runtime
- Severity: High
- Type: security
- Evidence: `src/main/git.ts:22-27` (`execFile('git', [...GIT_PREFIX, ...args], { cwd, ... })`) and `src/main/git.ts:248-252` (`execFile('git', [...], { cwd, ... })`); `src/main/index.ts:4558-4560` (`git:status`, `git:file-diff`, `git:repo-name` take `cwd` straight from the renderer); no `NoDefaultCurrentDirectoryInExePath` anywhere (`grep -rn NoDefaultCurrentDirectory src` finds nothing). Same pattern with bare names: `spawn('wsl.exe', ...)` (`wsl.ts:437`), `spawn('taskkill', ...)` (`cli-updates.ts:50`), `spawn('ssh-keygen', ...)` (`ssh-keys.ts:139`), `execFile('reg.exe', ...)` (`shell-integration.ts:72`).
- Scenario (reduced): Bare program names on Windows could resolve inside the current directory, so an untrusted folder could supply the executable.
- Proposed fix: resolve absolute paths once (`where git` result checked to sit outside the project, or `process.env.SystemRoot\System32\wsl.exe` for system tools) and pass those to `execFile`; set `process.env.NoDefaultCurrentDirectoryInExePath = '1'` at startup (honoured by `cmd.exe` and by libuv's search where supported); add a small `resolveWindowsExe`-style helper (it already exists for pty spawns: `terminal.ts:876`) and use it in `git.ts`. Effort: S. Risk of the fix: a git installed only in a user-local path not on PATH would stop being found; fall back to the existing `where` lookup.
- Confidence: medium. The libuv "cwd first" lookup is from my knowledge of Node on Windows, not something I could read in this tree (Electron ships it compiled), so a phase-2 verifier should reproduce it with a planted `git.exe` in a scratch folder. Not verified: whether `getStatus` is really called for every added project without a click (read only the `execFile` sites and the IPC registration).

### SUP-03 · The release workflow does not check that the tagged commit is on `main`, that CI passed there, or that the release is reviewed before clients can fetch it
- Status: Fixed in #137
- Team / role: Supply chain / Release process
- Severity: Medium
- Type: security
- Evidence: `.github/workflows/release.yml:24-25` (`on: push: tags: 'v*'`); `:46-52` (`check-version` compares only `$GITHUB_REF_NAME` with `package.json`); `:116-119` (`action-gh-release` with no `draft: true`, no `prerelease`, no `fail_on_unmatched_files`); `CLAUDE.md` "Cutting the release" step 3 says the tag is created "on the merged `main`", and that "only the repository admin can push `v*` tags (tag ruleset)".
- Scenario (reduced): A pushed tag could publish a release without checks on the commit and without a draft stage.
- Proposed fix: in `check-version`, add `git merge-base --is-ancestor "$GITHUB_SHA" origin/main` (after `fetch-depth: 0`) and fail otherwise; optionally require the CI workflow run for that SHA to be green via `gh api`; create the release as a draft (`draft: true`) and have a final manual "publish" click (or a second job behind an `environment` with a reviewer), so assets are inspected before clients see them. Effort: S. Risk of the fix: a draft step adds one manual click per release; hotfix tags on a release branch would need the ancestor check to accept `release/*` too.
- Confidence: high on the workflow text; the tag ruleset and branch protection are not verified (GitHub settings).

### SUP-04 · The shipped binaries are built with a floating `npm@11` and without provenance, and nothing ties the published files to the build that made them
- Status: Partly fixed in #192
- Remaining: npm is still not pinned and the builds carry no provenance attestation; checksums are now published.
- Team / role: Supply chain / CI
- Severity: Medium
- Type: security
- Evidence: `.github/workflows/release.yml:91` (`npm install -g npm@11`, also `ci.yml` three times); `:93` (`npm ci`); `:96` (`npm run package -- --publish never`); `:98-103` (`upload-artifact`) and `:112-119` (`download-artifact` then `action-gh-release`); `permissions` at `:32` and per job; no `id-token`, no `actions/attest-build-provenance`, no checksum file.
- Scenario: the build job runs the latest npm 11.x from the registry on each release, then `npm ci`, which executes install scripts of `node-pty`, `ssh2`, `koffi` and their dependencies, then packages with no secrets but with `contents: read`. A compromised npm release, or a compromised dependency version already in the lockfile, ends up in an installer that is then published and auto-installed. Without an attestation, a user or a reviewer cannot later tell whether `Argos-Setup-x.y.z.exe` on the release is what the workflow produced (relevant to SUP-01: a hand-replaced asset is indistinguishable). The artifacts travel between jobs unchanged (GitHub's artifact store), which is fine, but the integrity chain stops at "trust Actions".
- Proposed fix: pin npm (`npm install -g npm@11.x.y`, bump with the Actions pins) or use the npm bundled with a pinned Node 22 patch; add `actions/attest-build-provenance` to the build job (needs `id-token: write` and `attestations: write` on that job only) and publish a `SHA256SUMS` from the publish job; verify an attestation with `gh attestation verify` in the release notes. Effort: S-M. Risk of the fix: low; `id-token: write` widens the build job's token slightly, scoped to that job.
- Confidence: high on the workflow text. Not verified: whether the repository settings restrict Actions to selected actions.

### SUP-05 · Trust in the opt-in CLI updater
- Severity: Medium
- Status: Partly fixed in #216
- Summary: The opt-in CLI updater installs an exact npm version that has been public for at least three days, never downgrades and fails closed; the vendors' own update commands, install scripts and the login shell in WSL distros remain.

### SUP-06 · The Whisper archive is unpacked before any hash is checked on it; models already on disk are loaded without re-verification
- Status: Fixed in #192
- Team / role: Supply chain / Models and binaries fetched at runtime
- Severity: Low
- Type: security
- Evidence: `src/main/companion-voice-pure.ts:36-44` (archive checked by size only: `bytes: 563_790_207`), `:46-62` (`MODEL_SHA256` per extracted file); `src/main/companion-voice.ts:236-241` (`download` of the archive, then `extract`, then `verifyHashes(staging, [...])` at `:246`); `:210-214` (`spawn(systemTar(), tarExtractArgs(archive, dest, members))`, no `-P`, only three named members, destination a fresh `.staging`); `src/main/companion-voice-pure.ts:101-111` (`resolveModelRoot` accepts any non-empty file set from `%LOCALAPPDATA%\meeting-notes\models` before Argos's own copy, `companion-voice.ts:41-43`).
- Scenario (reduced): A downloaded model archive was unpacked before its hash was checked, and models already on disk were loaded without re-verification; both need a prior compromise of the vendor or of the same user.
- Proposed fix: hash `meeting-notes` models once (cache the verdict in the companion store) or ignore that directory unless it matches `MODEL_SHA256`; leave the rest as is. Effort: S. Risk of the fix: the 675 MB encoder takes a few seconds to hash on first use.
- Confidence: high on the code. Not verified: bsdtar's and GNU tar's default symlink handling for the named members (from knowledge, not read here).

### SUP-07 · `cross-spawn` 7.0.6 ships in the packaged app but its vulnerable path is not reachable; the audit stays red until the lockfile moves
- Status: Fixed in #127
- Team / role: Supply chain / Dependencies
- Severity: Low
- Type: maintenance
- Evidence: the `npm audit` output (not published) (cross-spawn 7.0.0 - 7.0.6, critical); `npm ls cross-spawn`: `@modelcontextprotocol/sdk@1.32.2 -> cross-spawn@7.0.6` (production) and `electron-builder -> app-builder-lib -> @electron/rebuild -> @malept/cross-spawn-promise` and `builder-util` (build time only); `node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js` is the only file in the SDK that mentions `cross-spawn`; Argos imports only `server/mcp.js` and `server/stdio.js` (`src/main/ops-relay.ts:47-48`, dynamic import) and nothing from `client/`.
- Scenario (reduced): The audit flagged a dependency whose vulnerable code path Argos never reaches.
- Proposed fix: `npm update cross-spawn` (a patched 7.0.7+ if the advisory's "fix available" is real) or an `overrides` entry in `package.json`, then commit the lockfile; add `npm audit --omit=dev --audit-level=high` to CI as a non-blocking job. Effort: S. Risk of the fix: none expected (same semver range as the SDK's `^7.0.5`).
- Confidence: high that it is unreachable from Argos code; I did not open the Agent SDK's native binary, only its JavaScript package.

### SUP-09 · Electron hardening switches
- Severity: Low
- Status: Partly fixed in #182
- Summary: Several Electron fuses are now set; the remaining ones are open for a stated reason.

### SUP-10 · GitHub Actions pins cannot be confirmed offline, and no Dependabot version-update file exists though the CI comment says Dependabot is in use
- Status: Fixed in #192
- Team / role: Supply chain / CI
- Severity: Low
- Type: maintenance
- Evidence: every `uses:` line is a 40-hex SHA with a version comment (`ci.yml`, `release.yml`: `actions/checkout@11d5960a...  # v4.4.0`, `actions/setup-node@49933ea5... # v4.4.0`, `actions/upload-artifact@ea165f8d... # v4.6.2`, `actions/download-artifact@d3f86a10... # v4.3.0`, `softprops/action-gh-release@3bb12739... # v2.6.2`); `.github/` contains `CODEOWNERS`, `PULL_REQUEST_TEMPLATE.md` and `workflows/` only (no `dependabot.yml`); `ci.yml:7-9` comment ("match the maintainer's machine and Dependabot").
- Scenario (reduced): Pins of GitHub Actions could not be confirmed offline, and nothing moved them automatically.
- Proposed fix: verify each pin once with `gh api repos/actions/checkout/git/ref/tags/<tag>` (or `git ls-remote`) and fix wrong comments; add `.github/dependabot.yml` for `github-actions` and `npm` (weekly, grouped) so the pins update with review. Effort: S. Risk of the fix: Dependabot PRs also run CI on the lockfile, which is already the case for fork PRs.
- Confidence: low-medium that any pin is wrong (it is a comment mismatch I cannot resolve); high that there is no `dependabot.yml`. Not verified: repository-level Dependabot settings.

### SUP-12 · The Windows installer's missing signature is not disclosed to users, unlike the macOS one
- Status: Fixed in #137
- Team / role: Supply chain / Signing
- Severity: Low
- Type: UX
- Evidence: `README.md:78-85` (Install section: macOS ad-hoc signing and "Open Anyway" explained; Windows says only "Windows and Linux builds update themselves"); `SECURITY.md:30-31` ("Installed builds update themselves.").
- Scenario: a first-time Windows user gets SmartScreen's "unknown publisher" warning (the installer is unsigned, `package.json:73-79`) with no hint in the README that this is expected, and learns nothing about how updates are authenticated (SUP-01). The systems team installs this on workstations that hold server credentials, so the trust model deserves a sentence.
- Proposed fix: add two lines to the README Install section and to `SECURITY.md`: Windows build is not Authenticode-signed (until SUP-01 is done), expect SmartScreen, update integrity is sha512 from the release. Effort: S. Risk of the fix: none.
- Confidence: high.

## Checked and found sound

- Every GitHub Actions `uses:` is pinned to a full SHA with a version comment: `.github/workflows/ci.yml:25,26,40,41,57,58,73`, `release.yml:44,67-72,98,113,117` (whether each SHA matches its comment: not verified, see SUP-10).
- Workflow token is `contents: read` at top level and per job; only the `publish` job has `contents: write`: `ci.yml:17-18`, `release.yml:30-31,46,68-69,109`.
- CI uses `pull_request`, never `pull_request_target`: `ci.yml:12`; no secrets are referenced anywhere in either workflow (grep for `secrets.` found none), so a fork PR gets a read-only token and nothing to steal; the only event-field use is in `env:` not interpolated into the script: `ci.yml:75-77`.
- The `check-version` job blocks a tag that disagrees with `package.json`: `release.yml:45-57`; the `publish` job needs all builds and runs only on tag push: `:105-108`.
- Lockfile v3, 641 packages, every entry has an `integrity` and a `resolved` on `registry.npmjs.org`, no git or tarball URLs (script over `package-lock.json`); `npm ci` is used everywhere (`release.yml:93`, `ci.yml`).
- `sherpa-onnx-node` is pinned exact (`package.json:145`), the other native packages are held by the lockfile; the Claude SDK's eight platform binaries and sherpa's six are optional dependencies, one installed per runner.
- Downgrade protection: `AppUpdater.js:355-362` returns an update only for a higher semver (`allowDowngrade` is false because `updater.ts` sets no channel and no `allowPrerelease`).
- Partial download: electron-updater deletes a package that fails its sha512 (`NsisUpdater.js:60-72`, `unlink` on error), re-hashes a cached package before reuse (`DownloadedUpdateHelper.js:113-125`), and Argos swallows and logs errors without a dialog (`updater.ts:99-103,119-128`).
- Updates are not user-blockable or forceable by a local unprivileged process through Argos: `updater:*` IPC only reads state, checks or installs what is already downloaded (`index.ts:2032-2034`); the feed is GitHub Releases over HTTPS (`package.json:35-41`); the updater log is under `userData` and bounded to 1 MB x 2 (`updater-log.ts:10-27`).
- macOS never auto-installs; it only announces and opens the release page: `updater.ts:12-19,171-175` (accepted state, nothing new).
- Dev builds never update: `updater.ts:56-59`.
- The CLI updater passes only constants to the shell (no user text, no paths): `cli-updates-pure.ts:6-8`, `:45-50`; the setting defaults to off: `config.ts:243`; SSH hosts are excluded on purpose: `cli-updates.ts:1-8`; live CLIs are not replaced under a running terminal: `cli-updates.ts:89-93`; 5 min and 30 s timeouts with `taskkill /T` for the tree: `cli-updates.ts:38-58`, `cli-updates-pure.ts:68-69`.
- Whisper download: URL fixed in code over HTTPS (`companion-voice-pure.ts:36-44`), size check per file (`companion-voice.ts:174-178`), SHA-256 of every installed file checked in staging before it is moved into place, mismatch deletes (`:151-158,246-249`), archive and staging removed in `finally` (`:251-255`), `tar.exe` taken from `System32` on Windows so Git's GNU tar is not used (`:196-199`), only three named members extracted (`companion-voice-pure.ts:46`, `tarExtractArgs`).
- `cross-spawn` is not reachable from Argos code: see SUP-07 (only `client/stdio.js` of the MCP SDK uses it; Argos imports the server side only).
- Packaged contents are narrow: `build.files` lists `out/**/*`, three icons and `package.json` only (`package.json:42-49`); runbooks go out as `extraResources` (`:50-54`); tests and docs are not shipped; the unpacked set is exactly the native and binary packages that cannot run from an asar (`:60-72`).
- NSIS: per-user, one-click, no elevation, so no service, no machine-wide writable path and no local privilege escalation through the installer (`package.json:73-84`); the custom uninstaller removes only HKCU keys Argos wrote and skips them during an update (`build/installer.nsh:8-12`).
- macOS ad-hoc identity and no hardened runtime are the documented accepted state (`package.json:102-103`); `after-pack.cjs` fails loudly if the prebuild folder is missing (`:18`).
- `scripts/gen-icon.mjs` has no dependencies and no network; `scripts/pin-intervention.mjs` only fetches with the explicit `--fetch` flag (`:26`).
- No private keys, tokens or credentials in tracked files (`git grep` for key headers, `ghp_`, `sk-ant-`, `AKIA`: one UI placeholder only).
- The ops relay is a separate bundle with no Electron import and loads the MCP SDK dynamically, so the server stack is not part of the main bundle: `electron.vite.config.ts:28-35`, `ops-relay.ts:38-51`.

## Area score

_Scores are as given at the reviewed commit; the weaknesses named here have since been fixed unless the findings above say otherwise._

- Supply chain and release: 2/5. The CI and lockfile hygiene is good (pins, least-privilege tokens, `npm ci`, no secrets in CI), but the delivered product has no code signature on Windows or Linux, so the whole fleet trusts one GitHub release and one sha512 inside it (SUP-01), with a Windows cwd lookup (SUP-02) and an ungated tag-to-live pipeline (SUP-03) on top.

## Opportunities

1. Sign the Windows installer through SignPath Foundation (free for open source) or Azure Trusted Signing and set `publisherName`: closes SUP-01 for the systems team's workstations; effort M; depends on an application for the certificate or an Azure subscription and a CI secret held in a protected environment.
2. A release gate in `release.yml`: ancestor-of-`main` check, green CI for the SHA, draft release plus `actions/attest-build-provenance`, publish by one manual click: about half a day, depends on nothing; makes a bad release recoverable and a replaced asset detectable.
3. `electronFuses` block (`onlyLoadAppFromAsar`, `enableEmbeddedAsarIntegrityValidation`, no node inspect arguments): small, applies on next build, depends on testing the packaged asar once on Windows and Linux; pairs with item 1.
4. A "trust" paragraph for the Settings CLI-updates row and for the README (what is installed, from which registry, by whom, what runs in WSL): effort S, helps the team decide to enable it knowingly; depends on SUP-05's decision.

## Questions for the maintainer

Answered on 2026-12-04; the decisions are in section 6 of `docs/REVIEW_2026-12.md`.
