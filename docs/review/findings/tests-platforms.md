
# Findings: Tests, Windows/WSL, macOS/Linux

Team: Tests and Platforms (roles: Tests = TEST-nn; Windows/WSL and macOS/Linux = PLAT-nn).
Pinned commit `2659e1901245fd2f240c6518bb004573145df4a0`, verified with `git rev-parse HEAD` at start and end.
Nothing was run: no suite, no app, no network. Every claim is from code read in this session; where a line was not opened it says "not verified".

## Coverage

The per-role lists of files read are not published in this version.

## Findings

### Role 1: Tests

### TEST-01 · The ledger chain is only tested against edits it can detect; last-line edit, tail truncation and a full re-hash are undetected and untested
- Status: Fixed in #149
- Team / role: Tests and Platforms / Tests (cross-check for AppSec: this is also a security design limit)
- Severity: High (by the brief's rubric "ledger forgeable", behind the precondition "a local process of the same user"); as a test gap alone it would be Medium
- Type: security
- Evidence: `src/main/ops-audit-pure.ts:45-49` (read at 2659e19): `prev: prevRaw === null ? GENESIS : sha256Hex(prevRaw)`; `ops-audit-pure.ts:141-152` `verifyChain` compares only each line's `prev` to the hash of the line before it. `src/main/ops-audit-pure.test.ts:158-161`: `it('a truncated last line leaves the chain ok up to it' … toEqual({ ok: true, lines: 2 })`. `src/main/ops-audit.test.ts:128-137` tampers a byte in line 2 and expects `brokenAt: 3`.
- Scenario (reduced): The ledger verification did not detect a cut tail, an edited last line or a re-hashed day, and no test said so.
- Proposed fix: first the test: add to `ops-audit-pure.test.ts` the three cases (edit last line, drop last two lines, re-hash a forged file) and make their expectations explicit, so the limit is documented rather than discovered. Then, design-level (AppSec's call): write the head hash of each day to a second place (HMAC keyed with a `safeStorage` secret, or the head hash inside `config.json`/the OS credential store) and have `verify` compare. Effort: S for the tests, M for the anchor. Risk of the fix: low for tests; the anchor must survive a crash between the append and the anchor write.
- Confidence: high on the mechanism (code read); I did not check whether the ledger folder has any OS-level protection (not verified).

### TEST-02 · The SSH host-key decision (key changed, first trust, race) has no test
- Status: Fixed in #143
- Team / role: Tests and Platforms / Tests
- Severity: Medium
- Type: security
- Evidence: `src/main/ssh-trust.ts:56-82` (`verifyHostKey`): `if (known.fp === fingerprint) { … return true }` else `await dialog.showMessageBox({ type: 'error', … 'main.sshTrust.changed.title' … }); return false`. Only `ssh-trust-pure.ts` has a test file (`ssh-trust-pure.test.ts`: key type, known_hosts line, `trustKey` scoping). There is no `ssh-trust.test.ts`; `grep hostVerifier *.test.ts` finds nothing.
- Scenario: a refactor that flips the comparison, upgrades a legacy entry with a different key (`latest[endpoint] = fresh` at the upgrade branch guards on `fp === fingerprint` only), or lets the pending-prompt map answer one fingerprint for another (`pendingKey = endpoint/fingerprint`) → a changed key would connect to a server with the user's credentials. Nothing in 4082 tests would fail. This is the single decision that stands between a MITM and the password or key.
- Proposed fix: `src/main/ssh-trust.test.ts` with `vi.mock('electron')` (`dialog.showMessageBox`) and a temp `userData`: (1) unknown key, user clicks Cancel → false and store untouched; (2) unknown key, Trust → stored; (3) stored key, same fp → true with no dialog; (4) stored key, different fp → false, dialog 'changed', store untouched; (5) legacy fp-only entry + same fp → upgraded; (6) store unreadable → throws, nothing written; (7) two concurrent verifies for the same key show one dialog. Effort: M. Risk of the fix: none (test only).
- Confidence: high that the file is untested (sibling lookup plus grep); medium that nothing elsewhere covers it indirectly (only grepped test names).

### TEST-03 · `encrypted-list-store.ts` (hosts and shared credentials) has no test, and its fail-closed contract is documented but unchecked
- Status: Fixed in #144
- Team / role: Tests and Platforms / Tests
- Severity: Medium
- Type: resilience
- Evidence: `src/main/encrypted-list-store.ts:7-14` (the contract in the doc comment: "a write path never replaces a file it could not read"); `:53-55` `const tmp = \`${file}.tmp\`; fs.writeFileSync(tmp, data); fs.renameSync(tmp, file)`; `:70-72` `update` returns the error when `read()` fails. No `encrypted-list-store.test.ts` exists (`ls` shows none); `decodeHostsFile` is tested in `ssh-host-pure.test.ts:82-135`, the wrapper is not.
- Scenario: safeStorage throws on decrypt (new OS user profile, keychain reset, macOS Keychain denied) → `read()` is `{ ok: false }` → `update` must refuse and leave the file byte-identical. A change to `update` that treats the failure as `[]` would erase every saved server and its password on the next "save host". The temp name `${file}.tmp` is fixed (no pid or uuid like `ssh-trust.ts:writeAtomic` and `json-file.ts`), so two overlapping saves would write one temp file.
- Proposed fix: `encrypted-list-store.test.ts` with `vi.mock('electron', …safeStorage)`: missing file = empty list; unreadable file → `update` returns `{ ok: false }` and the file is unchanged; decrypt throws → same; successful update leaves no `.tmp`; plaintext fallback when `isEncryptionAvailable()` is false. Effort: S. Risk of the fix: none.
- Confidence: high.

### TEST-04 · Test coverage of the impure layer
- Severity: Medium
- Status: Partly fixed in #178 and #224
- Summary: A contract test ties handlers, preload and types together, and an IPC harness with the real window guard covers three modules; a smoke test of the launched app and the handlers of the large ops module remain.

### TEST-05 · Timezone and clock are not pinned: the DST tests only mean something on the maintainer's machine
- Status: Fixed in #154
- Team / role: Tests and Platforms / Tests
- Severity: Low
- Type: maintenance
- Evidence: `src/main/companion-repeat-pure.test.ts:117-118` "Lisbon (the machine TZ these run under) springs forward on 2027-03-28 … In a zone without that change these still hold: the wall time simply never moves." There is no vitest config (`ls vitest*` finds only `vitest.eval.config.ts`) and no `TZ` set (grep `TZ|timezone` in tests: only comments). Many tests build dates with the local constructor (`new Date(2026, 10, 25, 15, 0)` in `assistant-planner-pure.test.ts:5`, `assistant-presence-pure.test.ts:51`, `assistant-proposals-pure.test.ts:45`).
- Scenario: CI runs on `windows-latest` (TZ UTC) while the maintainer runs in the Europe/Lisbon time zone. The two DST cases (`:123-130`, "skips a day whose wall time the spring-forward removes") take the trivial path on CI, so a regression in the DST branch of `nextOccurrence` passes CI and only fails on the maintainer's laptop, if the date range happens to be in the window. Conversely a test that depends on being in a +00:00/+01:00 zone would pass in Lisbon and fail elsewhere.
- Proposed fix: a vitest `globalSetup` (or `test.env.TZ`) that runs the suite twice-by-design: default `Europe/Lisbon` for the whole suite, plus one `describe` that sets `process.env.TZ = 'America/Sao_Paulo'`/`'Pacific/Auckland'` in a subprocess for the companion/assistant date files. Simplest: `test: { env: { TZ: 'Europe/Lisbon' } }` in a new `vitest.config.ts`, so CI and the maintainer agree. Effort: S. Risk of the fix: tests that quietly assumed UTC on CI will fail once and get fixed.
- Confidence: medium (I did not read every date test; CI's TZ default is from knowledge of GitHub runners, not from the repo).

### TEST-07 · A hostile `.argos` file can exhaust memory: `gunzipLines` has no line or total-size bound, and no test sends one
- Status: Fixed in #147 and #201
- Team / role: Tests and Platforms / Tests (cross-check for AppSec)
- Severity: Medium
- Type: resilience
- Evidence: `src/main/profile-transfer-pure.ts:284-312`: `parts.push(text.slice(start, nl))` / `const line = parts.join('')` with a comment "A line can be tens of MB (one transcript)"; no limit on `parts`, on a line without a newline (`if (start < text.length) parts.push(text.slice(start))`), or on total decompressed bytes. `profile-transfer-pure.test.ts:403-408` tests a damaged line and a truncated file only; "a line larger than a chunk" (`:366`) is the largest case.
- Scenario (reduced): A crafted `.argos` file could exhaust memory on import.
- Proposed fix: cap a single line (say 256 MB) and the total decompressed size (say 8 GB) in `gunzipLines`, throwing `BundleError('corrupt')`; test with a gzip of 300 MB of `a` with no newline using `zlib.gzipSync` on a repeated buffer (compresses to about 300 KB). Effort: S. Risk of the fix: a real profile above the cap would refuse to import; pick the cap from the largest real transcript.
- Confidence: high on the code; medium that the main process has no other limit (I did not read `profile-transfer.ts` import in full).

### TEST-08 · Assistant eval scoring and coverage
- Severity: Medium
- Status: Partly fixed in #180 and #221
- Summary: The scoring gap was closed, failed cases are listed and five injection classes were added; the eval still runs outside CI, since it needs a real model.

### TEST-09 · CI never runs the suite or a build of the app on macOS or Linux, and the mac release leg is allowed to fail
- Status: Fixed in #154 and #192
- Team / role: Tests and Platforms / Tests
- Severity: Medium
- Type: maintenance
- Evidence: `.github/workflows/ci.yml:36-48` "Windows is the primary platform and some tests assert Windows path semantics (project-move-pure.test.ts), so the suite runs there": `test` on `windows-latest` only; typecheck and build on `ubuntu-latest`. `.github/workflows/release.yml:76-82` mac leg `optional: true` and `continue-on-error: ${{ matrix.optional }}`; `:107` publish runs `if: !failure() && !cancelled()`. `grep skipIf|runIf|it.skip` in tests: no hits except `it.todo` at `ops-despiste-runbook.test.ts:302` and `describe`-level `process.platform` checks in `json-load-pure.test.ts:49` and `ops-bridge.test.ts:148`.
- Scenario (reduced): The suite and a build did not run on macOS or Linux in CI, and a failing mac release leg did not block a release.
- Proposed fix: add an `ubuntu-latest` job (or a matrix on `test`) running `npm test` and let the Windows-only assertions use `describe.skipIf(process.platform !== 'win32')` explicitly; run the mac `npm run package -- --publish never` leg on pull requests that touch `package.json`, `scripts/`, `build/`, `src/main/companion-darwin*`, `shell-env*` (as `workflow_dispatch` already allows by hand). Effort: S for the matrix, M to fix whatever the first Linux run finds. Risk of the fix: first run will probably be red.
- Confidence: high on the CI files; I did not run the suite on Linux, so the claim that Windows-only assertions would fail there is based on the CI comment.

### TEST-10 · The wsl.ts distro-list parser is inline in an `execFile` callback, so none of its cases can be tested
- Status: Fixed in #158
- Team / role: Tests and Platforms / Tests
- Severity: Low
- Type: maintenance
- Evidence: `src/main/wsl.ts:21-57` (`listDistros`): the UTF-16LE decode and row parser live inside the callback; there is no `wsl.test.ts` and no `wsl-list-pure.ts` (only `wsl-oneshot-pure.ts`). Related behaviour in `wsl.ts:46-51` (`cols.length !== 3`, `/^[12]$/`, `state === 'Running'`) is the subject of PLAT-01.
- Scenario: the parser was changed after a real incident (the comment at `:30-34` about "Usage:" rendering as a distro). That fix has no regression test; the next change (a localized STATE, `WSL_UTF8=1`, a name with extra columns) has nothing to check against.
- Proposed fix: move the parse into `wsl-list-pure.ts` (`parseDistroList(stdout: Buffer): WslDistro[]`) and test: header only, usage text, default marker, Stopped/Running, localized states (see PLAT-01), distro `Ubuntu-24.04`, a UTF-8 buffer. Effort: S. Risk of the fix: none.
- Confidence: high.

### Role 2: Windows / WSL

### PLAT-01 · A localized STATE column makes every distro look "not running", so the background poll never reads WSL plan credentials
- Status: Fixed in #158
- Team / role: Tests and Platforms / Windows-WSL
- Severity: Medium
- Type: bug
- Evidence: `src/main/wsl.ts:46-51`: the comment says "Column labels and the STATE word are localized, the shape is not" and then `distros.push({ name, isDefault, running: state === 'Running' })`; `wsl.ts:163-166` `if (!wake && !d.running) { sleeping.push(d.name); continue }`; `plan-usage.ts:235` `getWslCredentialsPaths(wake)`.
- Scenario: on a Windows with a non-English display language (the maintainer works in pt-PT; whether the maintainer's Windows UI is pt-PT is **not verified**), `wsl -l -v` prints a translated STATE ("Em execução" or similar; the exact string is from knowledge of WSL's localized resources, not from this repo). `running` is then false for every distro: the Remote & WSL status dots show "stopped" for running distros, and every background usage poll (`wake=false`) lists every distro as `sleeping` and never reads its `.credentials.json`, so a WSL-only Claude login shows no plan usage until the user triggers a manual refresh (`wake=true`). Nothing is logged.
- Proposed fix: decide `running` from the VM state without text: the row's third column is the version, the second is the state; call `wsl.exe --list --running -q` (names only, also localized in header but not in names) and mark names found there as running; keep the shape parse for names and default. Effort: S. Risk of the fix: `--running` is supported from WSL 0.67 on; fall back to the current behaviour when it fails.
- Confidence: medium (localization depends on the machine; code path fully read).

### PLAT-02 · `listDistros` and the one-shot `execFile` calls without a timeout can hang a feature behind a wedged WSL service
- Status: Fixed in #158
- Team / role: Tests and Platforms / Windows-WSL
- Severity: Low
- Type: resilience
- Evidence: `src/main/wsl.ts:22-26` `execFile('wsl.exe', ['--list','--verbose'], { encoding: 'buffer', windowsHide: true }` (no `timeout`); by contrast `wslHome` has `timeout: 8000` (`:93`) and the probes `timeout: 20000`. `wslShareRoot` (`:117-132`) calls `fs.existsSync` on a `\\wsl.localhost\...` UNC path synchronously on the main thread; the cache is 60 s and a probe error "keeps the modern name".
- Scenario: `wsl.exe --list` blocks when the LxssManager service is stopped or a distro is mid-shutdown; `getSources(true)` (Projects view refresh) awaits `listDistros()` first (`getWslClaudeRoots`, `getWslCodexHomes`, `getWslCredentialsPaths` all do), so the whole Projects/Usage sources call never resolves. A synchronous `existsSync` on an unresponsive UNC share blocks the main process (all terminals freeze) for as long as Windows takes to time out the share, once a minute per distro.
- Proposed fix: add `timeout: 10_000` to the list call (an empty list on timeout is the existing failure path); in `wslShareRoot` stat asynchronously or cache a failure for longer. Effort: S. Risk of the fix: a slow cold WSL gets an empty list once.
- Confidence: medium (blocking behaviour of `existsSync` on a UNC share is from knowledge, not tested).

### PLAT-04 · `quotePwsh` does not treat typographic single quotes as quotes, and `quoteCmd` escapes nothing
- Status: Fixed in #200
- Team / role: Tests and Platforms / Windows-WSL
- Severity: Low
- Type: bug
- Evidence: `src/main/terminal-ops-pure.ts:88-90` `quotePwsh`: `'${token.replace(/'/g, "''")}'`; `terminal-ops-pure.test.ts:51-54` tests only the ASCII `'`. The quoted tokens include `claudeOpsFlags` paths under `userData` (`terminal-ops-pure.ts:50-67`) and the resolved CLI paths. `quoteCmd` (`:93-95`) is `"${token}"` with no escaping of `"` or `%`; `pickShell` only returns `pwsh`/`powershell` on Windows (`terminal.ts:627-630`), so `cmd` is reached only through the fallback at `terminal.ts:885-886`.
- Scenario (reduced): A Windows path with a typographic apostrophe could end a quoted string early in a launch command.
- Proposed fix: in `quotePwsh`, double every one of the four characters (`/['‘’‚‛]/g`) and add the test; do the same for `%` and `"` in `quoteCmd` or refuse such tokens. Effort: S. Risk of the fix: none.
- Confidence: medium (the PowerShell rule is from knowledge; code read).

### PLAT-05 · Jump List "Recent projects" is fed by a folder nothing writes any more
- Status: Discarded in verification (false positive)
- Team / role: Tests and Platforms / Windows-WSL
- Severity: Low
- Type: bug
- Evidence: `src/main/jumplist.ts:11,24-37` reads `userData/sessions/*.json` for `projectPath`; the only writer is `session:save` (`index.ts:4702-4714`), whose preload member `saveSession` (`preload/index.ts:717`) has no caller in `renderer/src` (grep `sessionSave|saveSession|session:save` in renderer and main: only the preload and the handler). `index.ts:576-579` calls those files "pre-2.0 … SDK chat" records and the migration moves them to `sessions-pre-2.0`.
- Scenario: on any install that started after 2.0.0 the "Recent projects" category is empty (or frozen on pre-2.0 projects) while the "New terminal" task works, so the feature looks present and is dead. No error anywhere.
- Proposed fix: feed it from the Claude Code / Codex project list (`getAllProjects`, sorted by last activity) or remove the category. Effort: S. Risk of the fix: the list scan is async and costs a disk walk; reuse the cached sources.
- Confidence: medium-high (grep shows no renderer caller; I did not check `refreshJumpList` callers beyond `index.ts:1001,3388,4712`).

### PLAT-06 · `--folder "%V"` from Explorer breaks on a drive root, and `wslHookCommand` hard-codes `/mnt/<drive>`
- Status: Fixed in #200
- Team / role: Tests and Platforms / Windows-WSL
- Severity: Low
- Type: bug
- Evidence: `src/main/shell-integration.ts:21-25` `launchCommand('--folder "%V"')` (used at `:50`); `explorer-menu-reg.ts:43-48` writes it as the `command` value; `extractLaunchAction` takes `argv[folderIdx + 1]` (`shell-integration.ts:36-41`). `notify-hook-pure.ts:270-275` `wslHookCommand` builds `"/mnt/${drive}/${rest}"` while `wsl.ts:529` (`wslToLinuxPaths`) exists precisely because "where drives are mounted is the distro's choice".
- Scenario (reduced): Right-clicking empty space on a drive root passed a mangled folder, and the WSL hook assumed one mount root.
- Proposed fix: in `extractLaunchAction`, strip a trailing `"` from the path; in `wslHookCommand`, take the path from `wslpath` for the distro (the call exists) with the `/mnt` form as fallback. Effort: S. Risk of the fix: none.
- Confidence: medium (the argv parsing rule is from knowledge; the code is read).

### Role 3: macOS / Linux

### PLAT-08 · AppImage on distributions that restrict user namespaces
- Severity: Medium
- Status: Partly fixed in #192
- Summary: The behaviour is now documented in the README; nothing handles it in the app yet.

### PLAT-09 · Linux: non-login `-c` launch and no login-shell PATH read, so nvm/fnm/volta/asdf-installed CLIs are not found
- Status: Fixed in #153
- Team / role: Tests and Platforms / macOS-Linux
- Severity: Medium
- Type: bug
- Evidence: `src/main/terminal.ts:855-863` on Linux the CLI is started with `shellArgs = ['-c', cliCmd]` (macOS gets `['-l','-c']`, `:855-858`); `src/main/linux-desktop.ts:51-59` `extendLinuxPath` adds only `~/.local/bin`, mise shims and `~/.npm-global/bin` (`linux-desktop-pure.ts:69-76`); the macOS-only `extendDarwinEnv` (`shell-env.ts:93-106`) reads the login shell's PATH and `SSH_AUTH_SOCK`, and has no Linux twin (`index.ts:372` calls only `extendLinuxPath()`).
- Scenario: a Linux user whose `claude`, `codex` or `agy` came in through nvm, fnm, Volta, asdf or a Homebrew-on-Linux prefix: Argos is launched from the desktop launcher and inherits the session's PATH, which has none of those → the chat opens and the shell prints "command not found" (`hasCommand` at `terminal.ts:533-542` is used for a diagnostic only). Two Linux details follow: `~/.config/autostart` entries and the AppImage inherit an even smaller PATH.
- Proposed fix: reuse `readLoginShellOutput` for Linux when `SHELL` is a known shell (it is already generic), keeping the 4 s cap; document that on Linux the PATH is the desktop session's. Effort: S. Risk of the fix: an rc file that is slow or prompts (the cap and `stdio: 'ignore'` already cover it).
- Confidence: medium-high (code read; no Linux machine).

### PLAT-10 · Secret files are written with the default mode (0644 on POSIX) and the API-key "plain:" fallback has no warning
- Status: Fixed in #144
- Team / role: Tests and Platforms / macOS-Linux
- Severity: Medium
- Type: security
- Evidence: `src/main/encrypted-list-store.ts:53-55` (`fs.writeFileSync(tmp, data)` with no `mode`), used for `ssh-hosts.bin` and `ssh-credentials.bin`; `src/main/auth.ts:42-48` `setApiKey`: `fs.writeFileSync(apiKeyPath, encrypted)` or `Buffer.from('plain:' + key)`, no mode; `src/main/json-file.ts:27` `writeFileSync(tmp, JSON.stringify(...))` for `config.json`, `accounts.json`, etc.; `src/main/ops-audit.ts:206` `appendFile` (ledger) with no mode. Files that do set a mode: `ssh-trust.ts:126` (0600), `ops-mcp-config.ts:22` (0600), `ops-bridge.ts:83` (0600), `mac-terminal.ts:14,41` (0700). `secretStorageState` (`ssh.ts:140-151`) reports `basic_text` on Linux, and the host form and Settings → Connection show a warning (`RemoteView.tsx:312`, `SettingsView.tsx:1032-1040`: verified), but `auth.ts` has no equivalent and `isEncryptionAvailable()` is the only test it uses.
- Scenario: on macOS and Linux the files are created with the process umask (typically 0644) inside `~/Library/Application Support/Argos` or `~/.config/Argos`, whose own mode is usually 0755 on Linux (0700 only on some macOS versions; not verified). The `.bin` files are encrypted (safeStorage), so on macOS this is defence in depth. On Linux with `basic_text` (no keyring) they are decryptable by anyone who can read the file with the hard-coded key, and the `plain:` API key is readable as is; another local user (not a different process of the same user) can then read the host list with its saved passwords and the Anthropic API key. The Settings warning covers hosts and credentials but the API key path never says it is stored in plain text. Windows ACLs give a per-user profile, so this is Linux/mac only.
- Proposed fix: write secret files with `{ mode: 0o600 }` (and `fs.chmodSync` after the rename, as `ssh-trust.ts:127` does), create `userData` with 0700 on POSIX, and surface `secretStorageState()` in the API-key row too. Effort: S. Risk of the fix: none for new files; existing files keep their old mode until rewritten, so also chmod on startup.
- Confidence: medium-high (modes read in code; the actual umask and parent-directory mode are not verified).

### PLAT-11 · Explorer context-menu sync runs on Linux on every launch and on every toggle
- Status: Fixed in #192
- Team / role: Tests and Platforms / macOS-Linux
- Severity: Nit
- Type: bug
- Evidence: `src/main/index.ts:994-998` `if (!is.dev && process.platform !== 'darwin') { void syncExplorerContextMenu(…) }` and `:3479`; `shell-integration.ts:56-76` writes a `.reg` file into `tmpdir()` and runs `reg.exe`, no platform check inside; the comment at `index.ts:993` says "Windows only (reg.exe)". Jump List calls are guarded the same way (`!== 'darwin'`), where `app.setJumpList` is a documented no-op elsewhere (from knowledge).
- Scenario (reduced): Linux ran the Explorer context-menu sync at every start and every toggle, and it failed harmlessly.
- Proposed fix: guard with `process.platform === 'win32'` at both call sites (or inside `syncExplorerContextMenu`). Effort: S. Risk of the fix: none.
- Confidence: high.

### PLAT-12 · macOS behaviour verified from code only
- Severity: Medium
- Status: Open
- Summary: Several likely macOS issues were identified from code and still need a check on a real Mac.

### PLAT-13 · Platform parity
- Severity: Low
- Status: Open
- Summary: A few Windows-only features behave silently on other platforms.

## Checked and found sound

- Ops gate rejects every composition operator, control character, bidi override, quoted env prefix, wrapper by name and absolute path, sudo with a wrapper/`-i`/`-s`/`-E`, `..` segments, with one test per case: `src/main/ops-gate-pure.test.ts:49-133`, wrappers list in `ops-gate-pure.ts:62-71`.
- `shellJoin`/`canonicalCommand` round-trip through the parser: `ops-gate-pure.test.ts:165-195`; quoted and unquoted spellings of one argv match the same rule: `:656-680`.
- The gate classification covers host check before denylist, script pin/args/path/sha, read/write paths with traversal and control chars, `read.deny` incl. option values: `ops-gate-pure.test.ts:386-798`.
- The ops session tests cover approval binding and the late-approval cases the brief asks for: stop with an open prompt (`ops-session.test.ts:613-624`), allow after stop (`:625-636`), allow after the CLI withdraws the call (`:685-695`), abort of a running command (`:709`), calls refused after stop (`:415-428`), no-operator channel (`:598-611`), plan first (`:439-591`), sudo password never logged (`:734-833`), scope lock (`:835-1007`).
- Ledger: append continues the chain after restart, new file at midnight, interrupted line not fused, imported days kept apart and verified as "imported": `ops-audit.test.ts:91-152,348-422`; an append failure returns `{ ok:false }` and resets state: `ops-audit.ts:208-214` (although no test forces it).
- `ssh-trust.ts` logic read: refuses on changed fingerprint (`:56-82`), writes the store atomically with `wx` and mode 0600 (`:36-39,126-127`), fails closed on an unreadable store (`:28-35`).
- `ssh-host-pure` secret handling: public/secret field lists disjoint (`ssh-host-pure.test.ts:218`), renderer gets no secret (`:226`), `decodeHostsFile` errors on truncation (`:117-131`).
- ProxyCommand builder refuses `%`, `"`, `$`, backquote and trailing backslash in paths and tests a Windows profile with an accent and a space (for example `C:\Users\<user>\...`): `ssh-jump-pure.ts:120-175`, `ssh-jump-pure.test.ts:98-118,199`.
- Profile import safety: `encodedDir` must be one directory name, joins stay strictly inside the root, relative paths stay inside, archived names only `.md`: `profile-transfer-pure.test.ts:447-488`; wrong passphrase or tampered envelope returns null: `:341-348`; truncated and not-gzip files report `corrupt`/`not-argos`: `:390-408`.
- JSON state files: `loadJsonFileGuarded` copies a corrupt file aside (3 kept) and refuses to overwrite an unreadable one; `config.ts:227-262`, `store.ts:21-29`, `accounts.ts:68-93`, `provider-accounts.ts:114-130`, `ssh.ts:108-115` all use it; `json-file.ts:42-62`.
- Explorer menu `.reg` is written UTF-16LE with a BOM so a non-ASCII install path survives (`shell-integration.ts:62-71`); the builder escapes backslashes and quotes (`explorer-menu-reg.ts:34-37`); the test file never touches the real registry (only imports the builder: `explorer-menu-reg.test.ts:1-2`). The NSIS uninstaller removes the Explorer keys, the Run value and the `argos` protocol key only if it still points at this install, and keeps everything on an update (`build/installer.nsh`).
- Login `.bat` files are pure ASCII with paths passed through the environment, so `C:\Users\<user with accent>` does not hit the OEM code page: `accounts.ts:284-300`, `provider-accounts.ts:282-293`, `terminal-ops-pure.ts:243-255`.
- `resolveWindowsExe` resolves `ssh`, `wsl`, `cmd` against System32 then PATH, trying `.exe`, avoiding node-pty's cwd bug and the non-ASCII cwd failure: `terminal.ts:554-577`; pty spawn falls back to powershell.exe when `pwsh` is a Store alias stub: `terminal.ts:876-887`.
- `wslToLinuxPaths` asks the distro's own `wslpath` (one spawn, `-e`, argv-passed paths, no shell string): `wsl.ts:529-545`; `terminalPathFor` refuses SSH, another distro's share and unreachable UNC shares: `renderer/src/lib/terminal-file-paths.ts:36-58`.
- `wslHome` avoids a login shell (`printenv HOME`, 8 s timeout) after a real incident; `\\wsl.localhost` falls back to `\\wsl$` per distro: `wsl.ts:62-132`; `listDistros` decodes UTF-16LE and ignores non-zero exits: `wsl.ts:21-57`.
- ConPTY: `resizeTerminal` validates integers > 0 and swallows a resize on a dead pty (`terminal.ts:999-1013`); a replaced pty cannot clean up the live one (`:915-925`).
- Clipboard files: PowerShell run with `-STA`, UTF-8 output encoding set inside the script, BOM trimmed by `trim()`, 5 s timeout: `clipboard-files.ts:23-39`.
- Shortcuts: both `metaKey` and `ctrlKey` handled in the global handler (`App.tsx:2995-3014`), `MOD` label from the preload platform (`shortcuts.ts:19-27`), accelerators formatted per platform (`accelerator.ts:66-89`).
- Updater: mac never auto-downloads or installs, announces each version once (`updater.ts:14-17,81-91,171-181`); Windows `quitAndInstall(true, true)` documented around the close-to-tray handler.
- macOS PATH: static fallback dirs plus a 4 s-capped login-shell read, memoised, never rejects (`shell-env.ts:34-106`); node-pty `spawn-helper` execute bit fixed in `afterPack` (`scripts/after-pack.cjs`).
- `claude-keychain.ts` never logs the secret, caches, de-duplicates in-flight reads, and cools down after a refusal (`:17-22,98-130`).
- Windows-only code is guarded by `process.platform` before spawning PowerShell/`wsl.exe`/`taskkill` in `clipboard-files.ts:19`, `cli-updates.ts:49,70,83`, `session-adoption.ts:30`.

## Area score

_Scores are as given at the reviewed commit; the weaknesses named here have since been fixed unless the findings above say otherwise._

- Tests: **3.5/5**. The pure core (gate, policy, ledger, profile transfer, quoting, scheduling) is exhaustively tested including hostile inputs and 4082 tests pass in 30 s, but the OS-facing layer, the IPC contract, the renderer and the trust decisions have no tests, CI runs only on Windows, and the eval has soft spots.
- Windows / WSL: **3.5/5**. Encoding, quoting and path decisions show repeated incident-driven care (UTF-16LE, `printenv`, share fallback, ASCII `.bat`, UTF-16 `.reg`, `wslpath`); the open points are timeouts and localized parsing in `wsl.ts`.
- macOS / Linux: **2.5/5**. The mac-specific work (PATH, Keychain, mic, updater, panels) is thoughtful but never run on a Mac, Linux has no login-shell PATH, file modes on secrets are default, the Explorer sync runs where it should not, and no CI leg exercises either platform.

## Top ten tests by value per effort

Not published in this version.

## Opportunities

1. **Ledger head anchor** (value: the audit ledger becomes tamper-evident against deletion and re-hashing, which is what the team shows a client; effort: M; depends on a key in `safeStorage` or the OS credential store, and AppSec agreeing on the model). See TEST-01.
2. **IPC contract test plus one `_electron` smoke test** (value: catches the preload/main/types drift that a 340-member bridge produces, and "the app no longer starts" before a tag; effort: S for the contract test, M for the smoke test; depends on a CI step after `build` on Windows).
3. **Linux and macOS test legs in CI** (value: the macOS build is untested on a real Mac, an ubuntu `npm test` catches path-separator assumptions for free; effort: S for ubuntu, M for a mac `package` check on PRs touching build files; depends on fixing what the first Linux run finds).
4. **A "doctor" panel for platform probes** (value: one screen that reports WSL reachable per distro with timings, `safeStorage` backend, Keychain access state, login-shell PATH result and the resolved `claude`/`codex`/`agy`/`ssh` paths: the first thing the maintainer needs when a teammate says "it does not start the CLI"; effort: M; depends on exposing existing probes: `testDistro`, `secretStorageState`, `hasCommand`, `resolveWindowsExe`).

## Questions for the maintainer

Answered on 2026-12-04; the decisions are in section 6 of `docs/REVIEW_2026-12.md`.
