# Argos on Android: design and architecture plan

Author: João Filipe Dias Leite. Written 2026-12-12. Plan only, no implementation.

First target: Samsung Galaxy S23 (Snapdragon 8 Gen 2, ARM64, 8 GB RAM, 4 KB pages).

Statements marked **[verified]** were checked on 2026-12-12 against the npm registry or
the vendor's own page (sources in §9). Statements marked **[unverified]** are my best
understanding and are each covered by a spike in §5 or a question in §8.

## 0. Findings that shape the plan

These five facts decide most of the design, so they come first.

1. **Claude Code is no longer JavaScript.** The npm package `@anthropic-ai/claude-code`
   (2.1.346) is a 200 KB wrapper whose `bin` is a native executable pulled from a
   per-platform package. The published platforms are linux-arm64 (glibc) and
   linux-arm64-musl, among others; there is no Android build **[verified]**. Community
   reports say it stopped running in Termux at 2.1.113 for this reason. "Ship Node in
   the APK and run the CLI as a script" therefore cannot run Claude Code.
2. **The three CLIs are packaged three different ways [verified].**

   | CLI | Form on npm | Size unpacked | Licence |
   |---|---|---|---|
   | Claude Code 2.1.346 | native binary, linux-arm64 glibc or musl | ~323 MB (musl) | proprietary |
   | Codex 0.177.4 | native binary, linux-arm64 | ~420 MB | Apache-2.0 |
   | Gemini CLI 0.73.0 | JavaScript bundle, needs Node 20+ | ~99 MB | Apache-2.0 |

   One runtime has to run unmodified Linux ARM64 binaries *and* Node scripts. That
   points at a small Linux userland on the device, not at a bionic-only toolchain.
3. **Claude Code may not be patched.** Anthropic's Claude Code legal page says the
   binary "must not be modified" when a product preinstalls or runs it **[verified]**.
   The Termux community workaround rewrites the ELF interpreter with `patchelf`; Argos
   must not. The binary has to run as published, which again means a Linux userland
   where `/lib/ld-musl-aarch64.so.1` really exists.
4. **Argos may not hold Claude credentials.** Same page: developers "may not collect,
   store, or intermediate Claude.ai credentials or session tokens", and sign-in "must
   complete through Anthropic's own flow" **[verified]**. This collides with the
   requirement to keep credentials in the Android Keystore. The plan resolves it by
   leaving each CLI's credential file where the CLI wrote it (app-private storage) and
   using the Keystore only for Argos's own secrets. See §4.1.
5. **The desktop app is already terminal-only.** Since 2.0.0 every chat is the real CLI
   in a terminal (`docs/TERMINAL_ONLY_PLAN.md`). On Android a "chat" is the same thing:
   a PTY session with a phone-friendly composer. No structured chat protocol is needed.

## 1. Architecture

### 1.1 Recommended runtime: Linux userland under proot

The APK contains only Argos's own code plus two small executables packaged as native
libraries (`libproot.so`, `libproot-loader.so`, extracted to `nativeLibraryDir`, the one
place Android 10+ allows `execve`). Everything else is data in app-private storage:

- an Alpine (musl) minirootfs, downloaded on first run with a pinned checksum;
- Node, git, ripgrep and a shell, installed inside it with `apk`;
- the CLIs, installed inside it from their official npm packages.

proot translates paths with `ptrace`, so a process inside sees a normal Linux layout
(`/bin/sh`, `/usr/bin/env`, `/etc/resolv.conf`, CA certificates) and `process.platform`
is `linux`. Rootfs binaries are not `execve`d by the kernel directly: the proot loader
(which is in `nativeLibraryDir`) maps them into memory. That is why this route does not
hit the Android 10 exec block.

**[unverified]** That mapping depends on SELinux still allowing `mmap(PROT_EXEC)` on
app-data files for apps targeting current SDK levels. I believe it does today, and it is
how Play-distributed proot apps work, but I have not tested it on One UI. It is spike 1.
Google's stated direction is that apps should only run code that ships in the APK, so
this is also the long-term platform risk.

Alternatives considered:

| Route | Runs Claude Code | Why not primary |
|---|---|---|
| **A. Linux userland under proot** (chosen) | yes, unmodified | ptrace overhead on syscall-heavy work; relies on mmap-exec staying allowed |
| B. Bionic-only: Node built for Android as `libnode.so`, CLIs as scripts | no | Only Gemini CLI is a script. Every native piece (Codex, ripgrep, node-pty) needs an Android build, and every update is an app release |
| C. Explicit loader, no proot: ship `ld-musl` in the APK and run `ld-musl claude` | unlikely | No `/bin/sh` or standard paths; single-file runtimes read `/proc/self/exe`, which would point at the loader **[unverified]** |
| D. Android's Linux Terminal (AVF virtual machine) | n/a | Not available on the S23 as far as I know **[unverified]**; and it is a separate system app |

Route B stays as the fallback for Gemini CLI alone if spike 1 fails.

### 1.2 How updates work

With route A the CLIs are data, so they can be updated without an app release. Argos
manages this itself and turns the CLIs' self-updaters off:

- Each CLI is installed **once**, outside any account, at
  `/opt/argos/cli/<cli>/<version>/` in the rootfs. Accounts hold only config, so three
  Claude accounts do not cost three times 323 MB.
- Argos downloads the npm tarball, checks the registry's integrity hash, unpacks to a new
  version directory, runs `<cli> --version` as a health check, then switches a `current`
  symlink. The previous version stays for one-tap rollback.
- Self-update is disabled per CLI (for Claude Code I believe `DISABLE_AUTOUPDATER=1`
  **[unverified]**), so a version never changes under a running session.
- Only proot, the loader and the PTY helper are frozen in the APK and need an app
  release to change. The rootfs base packages update with `apk upgrade`, run by Argos.

Expect about 1 GB of storage with all three CLIs installed.

### 1.3 Component diagram

```mermaid
flowchart TB
  subgraph UI["UI layer  (module :ui, Compose)"]
    Chats["Chats list / session screen"]
    Accounts["Accounts screen"]
    TermView["Terminal view + composer"]
    VM["ViewModels"]
  end

  API{{"ExecutionBackend interface  (module :backend-api, pure Kotlin)"}}

  subgraph Device["On-device backend  (module :backend-ondevice)"]
    Svc["Foreground service + wake-lock policy"]
    SessMgr["Session manager + output ring buffers"]
    AcctStore["Account registry (ids, labels, dirs)"]
    CliMgr["CLI version manager (install, verify, rollback)"]
    Runtime["Runtime provisioner (rootfs, apk)"]
    Pty["PTY helper (JNI, own code)"]
    Proot["libproot.so + loader (GPLv2, separate executables)"]
  end

  subgraph Data["App-private storage"]
    Rootfs["rootfs/ (Alpine, Node, git, CLIs)"]
    Homes["accounts/&lt;cli&gt;/&lt;id&gt;/ (one HOME each)"]
    Work["workspaces/"]
  end

  Remote["Future remote backend (WebSocket client, not built)"]
  Vendors[("Anthropic / OpenAI / Google APIs")]

  Chats --> VM
  Accounts --> VM
  TermView --> VM
  VM --> API
  API --> Svc
  API -.-> Remote
  Svc --> SessMgr
  SessMgr --> Pty --> Proot --> Rootfs
  SessMgr --> AcctStore --> Homes
  CliMgr --> Rootfs
  Runtime --> Rootfs
  Proot --> Work
  Proot --> Vendors
```

The boundary is the hexagon. `:ui` depends on `:backend-api` only; a Gradle dependency
rule fails the build if `:ui` imports anything from `:backend-ondevice` or `android.os`
process APIs. The terminal emulator sits in the UI layer: the backend ships bytes, and
the UI decides how to draw them.

### 1.4 Backend interface (sketch)

```kotlin
interface ExecutionBackend {
    val info: BackendInfo                    // id, kind, capabilities
    val health: StateFlow<BackendHealth>     // Ready | Provisioning(progress) | Degraded(reason) | Unreachable

    // CLIs
    suspend fun listClis(): List<CliStatus>              // cli, installed, latest, state
    fun installCli(cli: CliId, version: String? = null): Flow<Progress>
    suspend fun rollbackCli(cli: CliId)

    // Accounts
    suspend fun listAccounts(): List<Account>            // id, cli, label, authState
    suspend fun createAccount(cli: CliId, label: String): Account
    suspend fun removeAccount(id: AccountId)             // deletes its HOME
    suspend fun startSignIn(id: AccountId): SessionId    // the CLI's own login, as a session

    // Workspaces
    suspend fun listWorkspaces(): List<Workspace>
    suspend fun createWorkspace(spec: WorkspaceSpec): Workspace   // Empty | GitClone(url)

    // Sessions
    suspend fun listSessions(): List<SessionSummary>     // running and resumable
    suspend fun startSession(spec: SessionSpec): SessionId
    fun attach(id: SessionId, afterSeq: Long? = null): Flow<SessionEvent>
    suspend fun send(id: SessionId, input: SessionInput)
    suspend fun stop(id: SessionId, how: StopMode)       // Interrupt | Terminate | Kill
}

data class SessionSpec(account: AccountId, workspace: WorkspaceId,
                       resume: ResumeRef?, cols: Int, rows: Int)

sealed interface SessionInput  { Bytes(data) ; Paste(text) ; Resize(cols, rows) }

sealed interface SessionEvent {
    Output(seq: Long, data: ByteArray)       // raw PTY bytes
    State(Starting | Working | AwaitingInput | Exited(code, signal))
    OpenUrl(url)                             // CLI asked for a browser (login, docs)
    Gap(fromSeq, toSeq)                      // buffer overran; UI should reset the screen
}
```

Rules that keep a remote backend possible without touching the UI:

- **Opaque ids only.** No file paths, PIDs, file descriptors or Android types cross the
  interface. A workspace is an id and a label, not a directory.
- **Everything is data.** Every argument and event is serialisable, so the same calls
  can travel over a WebSocket later.
- **Attach is resumable.** Output carries a monotonic `seq`, and the backend keeps a ring
  buffer per session. This is needed on-device anyway (the activity is recreated while
  the service keeps running) and is exactly what a reconnecting network client needs.
- **Every call can fail or be slow.** All methods suspend and return typed errors
  (`Unreachable`, `AuthRequired`, `NotInstalled`), even though the on-device backend
  rarely fails that way.
- **The UI opens URLs, not the backend.** `OpenUrl` is an event. On-device, the CLI's
  localhost login callback works because loopback is shared across the phone. A remote
  backend would set `capabilities.loopbackAuth = false` and the UI would use the CLI's
  paste-a-code flow instead.
- **`State` is advisory.** It drives notifications and the wake lock. It is inferred
  from output activity and known prompt patterns, so the UI must never depend on it for
  correctness.

## 2. Technology choices

### 2.1 UI

| Option | For | Against |
|---|---|---|
| **Kotlin + Jetpack Compose** (chosen) | Best control of the soft keyboard and IME, which is where a phone terminal succeeds or fails. Same language as the service, Keystore and JNI code. `:backend-api` can be a Kotlin Multiplatform module, so an iOS client could share it | Nothing from the desktop React renderer is reused. An iOS UI is Compose Multiplatform or a separate SwiftUI app |
| Flutter | One UI codebase for Android and iOS | Platform channels for everything that matters here (service, PTY, Keystore). `xterm.dart` is less proven than the alternatives **[unverified]**. Nothing reused from desktop either |
| React Native | TypeScript types and i18n strings from `src/shared` could be reused | Desktop components are DOM and CSS, so they do not carry over. The terminal would be a WebView anyway. Same native bridge cost as Flutter |

The desktop layout (columns, split panes, sheets) does not fit a phone, so renderer reuse
would be small under any option. That removes the main argument for React Native.

### 2.2 Terminal emulation

| Option | Licence | Notes |
|---|---|---|
| ConnectBot `termlib` (libvterm, Compose) | Apache-2.0 **[unverified]** | First choice if spike 5 shows it is mature enough |
| xterm.js in a WebView | MIT | Same emulator as the desktop, so rendering matches. Soft-keyboard and IME handling inside a WebView is the known weak point |
| Termux `terminal-emulator` + `terminal-view` | see §2.4 | The most battle-tested on Android, including the extra-keys row |
| Write our own | n/a | No |

### 2.3 PTY and how a chat maps onto the CLI

- **PTY.** A small JNI helper (own code, about 150 lines of C) opens `/dev/ptmx`, forks,
  makes the slave the controlling terminal and execs `libproot.so` with the session's
  binds, environment and working directory. No Termux code is needed for this.
- **Session.** One chat is one PTY running one CLI under one account in one workspace.
  The session manager reads the master end into a ring buffer (about 2 MB per session)
  and fans it out to attached UIs.
- **Rendering.** The terminal view renders the raw stream: 256 and true colour, alternate
  screen, bracketed paste, mouse reporting, resize on rotation and keyboard show/hide.
- **Chat mode.** A composer above the keyboard: a multi-line text field whose Send writes
  the text as a bracketed paste followed by Enter. A key row supplies Esc, Tab, Ctrl,
  arrows and Shift+Tab. Permission prompts, `/model`, `/login` and so on are the CLI's
  own UI, tapped or typed in the terminal.
- **Terminal mode.** The same session with the composer hidden and keys going straight
  to the PTY. Switching modes never restarts the CLI.
- **Resume.** When a CLI exits, the session stays in the list with a Resume action that
  starts a new PTY using the CLI's own resume flag, as on desktop.

### 2.4 Licensing

Argos is MIT today. What each reuse choice does to that:

| Piece | Licence | In the APK? | Effect on Argos |
|---|---|---|---|
| proot and its loader | GPL-2.0-or-later | yes, as separate executables | Run with `exec`, not linked, so Argos stays MIT. Argos must ship the GPL text and the exact source and patches for those binaries |
| Alpine base, busybox, Node, git | mixed (MIT, GPL-2.0, others) | no, downloaded from Alpine's mirrors | Argos does not redistribute them. If the rootfs were bundled in the APK instead, the GPL source duty would extend to busybox and apk-tools |
| Termux terminal libraries | The repository says GPLv3-only, with an exception noting that the Apache-2.0 "Terminal Emulator for Android" code lives in these two libraries. I could not read the per-directory licence files, so I cannot say whether Termux's own changes to them are Apache-2.0 or GPLv3 **[unverified]** | would be linked in | If GPLv3: the Android app as distributed becomes GPLv3. Argos's own files can stay MIT (MIT is GPLv3-compatible), but anyone shipping the APK must follow GPLv3, and nothing proprietary may be bundled with it |
| ConnectBot termlib, libvterm, xterm.js | Apache-2.0, MIT, MIT | linked in | None beyond notices |
| Codex, Gemini CLI | Apache-2.0 | no (downloaded) | Could legally be bundled; not needed |
| Claude Code | proprietary | **never** | Not redistributable. Always downloaded on the device from Anthropic's npm package |

Recommendation: avoid the Termux libraries unless their directory licences turn out to be
Apache-2.0, and keep the Android app MIT.

### 2.5 Distribution

Google Play's policy forbids apps from downloading executable code from outside Play,
and route A does exactly that. Plan for **GitHub Releases only** (signed APK), as with
the desktop installer. F-Droid is possible in principle but would flag the download of
proprietary Claude Code **[unverified]**.

## 3. Background execution and battery

- **Foreground service** owns every running session, with one ongoing notification
  listing sessions and a Stop action. Use type `specialUse`: `dataSync` is capped at six
  hours a day from Android 15 on. `specialUse` needs a Play justification, which does
  not matter outside Play.
- **Wake lock by state, not by session.** Hold a partial wake lock only while at least
  one session is `Working`. Release it when all sessions are `AwaitingInput` or exited,
  and post a "needs you" notification instead. Add a hard cap (default two hours of
  continuous `Working` with the screen off) that pauses and notifies.
- **Stop the service** when the last session exits. Nothing polls while idle.
- **Samsung specifics.** Onboarding asks for the battery-optimisation exemption and
  tells the user to keep Argos out of "Sleeping apps".
- **Phantom process killer.** Since Android 12 the system kills native child processes
  when more than 32 exist device-wide, or when they burn CPU in the background. Agent
  CLIs fork freely (shells, git, ripgrep, MCP servers). Android 14+ has a developer
  option, "Disable child process restrictions". **[unverified]** whether a foreground
  service exempts our children on current One UI; spike 4 measures it. If it does not,
  the developer option becomes a documented setup step.
- **Doze.** **[unverified]** whether network access survives deep Doze for a foreground
  service without the battery exemption. Spike 4 covers it.

## 4. Threat model

Assets: the CLIs' login tokens, any API keys the user stores, source code in workspaces.
Adversaries: a prompt-injected or misbehaving agent, a malicious package or MCP server
the agent runs, other apps on the phone, someone holding the unlocked phone, and a
compromised download.

### 4.1 Credentials

- **The CLI owns its login.** Each account is a directory
  `accounts/<cli>/<uuid>/`, used as `HOME` and as the CLI's config directory
  (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, and the Gemini equivalent), the same mechanism the
  desktop uses. Argos never reads, parses, copies or exports credential files.
- **At rest** they are protected by the app sandbox (per-app UID) and Android's
  file-based encryption. Backups are off (`allowBackup=false` plus data-extraction rules)
  so tokens never reach cloud backup or device transfer.
- **Keystore** holds only Argos's own secrets: the app-lock key, and API keys if the user
  chooses API-key auth for an account. API keys are wrapped with a key that requires
  biometric or device-credential unlock and are injected as environment variables when a
  session starts.
- **Why not seal the token files with the Keystore?** It would mean Argos handling
  Claude session tokens, which Anthropic's page forbids (§0.4), and the file must be
  plaintext while the CLI runs anyway. Question 3 in §8 asks whether you want it for the
  other CLIs.

### 4.2 Isolation between accounts

- A session's proot view binds **only its own** account directory and its workspace.
  Other accounts' directories are not mapped into its filesystem at all.
- The environment is built from an allowlist, never inherited from the app process.
- **Limit, stated plainly:** all sessions run under the same Android UID. proot is a
  compatibility layer, not a security boundary, and a determined malicious process could
  get around it. Android gives one app one UID, so real isolation between accounts is
  not available. The design stops accidents and casual cross-reads, not a targeted
  attack from code the agent chose to run.

### 4.3 What the agent may run

- Anything inside the rootfs, as the app's UID. It can reach the network, its workspace
  and its own account directory. It cannot reach other apps' data, the camera,
  contacts or location: Argos requests none of those permissions.
- No shared-storage permission. Projects live in `workspaces/` and arrive by `git clone`
  or the system file picker.
- The CLIs' own permission prompts stay at their defaults. Argos adds no switch for
  skip-permissions modes in the MVP.
- Loopback is shared across the phone: any other app can connect to a dev server or MCP
  port the agent opens, and to a CLI's login callback port. The login flows carry their
  own state checks, but dev servers do not.

### 4.4 Bundled and downloaded binaries

| Surface | Risk | Control |
|---|---|---|
| proot, loader, PTY helper (in the APK) | A flaw is fixed only by an app release | Built from pinned source in CI, hashes recorded in the release notes, hardening flags on |
| Rootfs base | Tampered download | Pinned SHA-256 for the minirootfs; `apk` verifies signed indexes afterwards |
| CLI packages | Tampered or wrong package | Fixed package names, registry integrity hash checked before unpack, health check before switch, rollback kept |
| Things the agent installs (`npx`, MCP servers) | Arbitrary code under the app UID | Same trust as on desktop; contained by the app sandbox, not by Argos |
| App components | Another app driving sessions | No exported activities beyond the launcher, service not exported, no intents that carry prompts |
| Unlocked phone | Someone opens Argos | Optional biometric app lock; `FLAG_SECURE` on account screens |

## 5. Feasibility risks, ranked, each with a spike

| # | Risk | Spike | Pass means |
|---|---|---|---|
| 1 | **Downloaded Linux binaries will not run** under proot on One UI at the current target SDK | Bare APK with proot and loader in `jniLibs`. Download the Alpine minirootfs, run `busybox uname -a`, `apk add nodejs git`, `node -e`. About 2 days | Commands run on the S23 with no root and no developer options |
| 2 | **Claude Code's binary fails in that userland** (musl loader, `/proc/self/exe`, JIT memory, io_uring blocked by Android's seccomp filter) | In the spike-1 rootfs, install the official linux-arm64-musl package unmodified. Run `--version`, log in, send one prompt that uses a shell tool and a search. Record start time and memory. If musl fails, repeat with a Debian (glibc) rootfs | A full turn completes; start under about 5 s |
| 3 | **Terms of service** block a provider (§6) | Not code: send the vendor questions in §8 to the vendors and re-read the current terms | Written answers, or a decision to ship that provider with a warning or not at all |
| 4 | **Android kills long sessions** (phantom process killer, Doze, Samsung battery manager) | Scripted two-hour session, screen off, 40 child processes, on battery. Run with and without the battery exemption and the developer option. Read kills from logcat | No kills with documented settings; drain under about 5 % per hour while working |
| 5 | **Phone terminal input is poor** (IME composition, Ctrl and Esc, paste, resize when the keyboard opens) | Drive the real Claude Code TUI through each candidate emulator on the S23 with Samsung Keyboard and Gboard | One candidate handles prompts, menus and paste without glitches |
| 6 | **Speed and memory** under ptrace; Android's low-memory killer with two or three sessions | Time `git status`, `rg` and `npm install` on a mid-size repo inside and outside proot. Run three sessions and watch memory | Tool calls feel acceptable; three idle sessions survive |
| 7 | **Sign-in round trip** breaks when the browser takes the foreground | Complete each CLI's login from the spike app through a Custom Tab, with the callback landing on the CLI's localhost port | Each login completes without copying anything by hand, or the paste-code flow works |
| 8 | **Size**: roughly 1 GB installed, 300 MB+ per CLI update | Measure real sizes and update times on mobile data | Acceptable to you, or updates restricted to Wi-Fi |

Spikes 1 and 2 are go/no-go. If 1 fails, only Gemini CLI on route B is left, and the
project as specified (on-device, three CLIs) is not achievable.

## 6. Terms of service

I am not a lawyer; these are the clauses I found and what they imply.

**Anthropic** (Claude Code legal page, read 2026-12-12 **[verified]**)

- An end user signing in to the *unmodified* Claude Code binary with their own
  subscription is explicitly not restricted.
- "Preinstalling or running Claude Code in your products or services" requires agreeing
  to the Commercial Terms, an unmodified binary, no authentication method removed, and
  each user paying for their own usage. Whether a free personal open-source app counts
  as such a product is not something I can settle (question 1 in §8).
- Developers may not offer Claude.ai login inside their own app, route requests through
  subscription credentials, or collect, store or intermediate those credentials.
- The name: you may say Argos "runs Claude Code" in plain text, with no logo and no
  suggestion of endorsement.

Consequences already built into this plan: no binary patching, login only through the
CLI's own flow, no token handling, no bundling of the binary, and no use of the Agent
SDK with subscription logins on Android.

**Google** (Gemini CLI terms page and Google's developer forum)

- The Gemini CLI terms call "directly accessing the services powering Gemini CLI using
  third-party software" a violation, with reusing its OAuth login as the example.
  Running the genuine CLI is not that.
- However, replies on Google's forum about the Antigravity CLI say a third-party tool
  that invokes the official CLI as its backend can breach that product's terms, and
  accounts were suspended automatically during 2026. Forum replies are not policy, and I
  have not read the Antigravity terms themselves **[unverified]**.
- This is the highest account risk of the three. Ship Google last, behind an explicit
  warning, or with API-key auth only.

**OpenAI** (Sign in with ChatGPT terms, dated 2026-09-29; I read a summary, not the full
text **[unverified]**)

- Tokens must come through the supported sign-in flow; no asking for passwords or
  cookies; no pooling or sharing one user's plan with another; no impersonating OpenAI.
- Codex itself is Apache-2.0. Running the real CLI with the user's own login looks like
  the lowest risk of the three.

## 7. Roadmap

**Phase 0: spikes (go/no-go).** Spikes 1, 2, 4 and 5, and the vendor questions sent.
Outcome: a one-page result per spike and a decision on runtime route and emulator.

**Phase 1: MVP, one CLI, one account.** Claude Code if spike 2 passes, otherwise Codex.

- Module skeleton with the `:ui` / `:backend-api` / `:backend-ondevice` boundary enforced
- First-run provisioning with progress and retry (rootfs, packages, CLI)
- PTY helper, session manager with ring buffer, attach and re-attach
- Terminal view, composer, key row
- Foreground service, state-based wake lock, "needs you" notification
- Sign-in through the CLI's own flow
- One workspace created by `git clone` over HTTPS; resume after exit

**Phase 2: several accounts and CLIs.**

- Account registry, create and remove, account picker when starting a chat
- Per-account proot binds and environment, with a test that one account cannot list
  another's directory
- Second CLI (Codex), then the third if the Google question is settled
- CLI version manager: update on request, Wi-Fi-only option, rollback
- Several sessions at once, app lock, API-key accounts through the Keystore

**Phase 3: polish.**

- Workspace file browser and diff view through backend calls
- File-picker import and export, SSH keys for git
- Usage per account, English and European Portuguese
- Tablet and DeX layout with split sessions
- Battery tuning from real use, crash and kill reporting kept on the device

**Not built, kept possible:** a remote backend implementing `ExecutionBackend` over a
WebSocket for an iOS client.

## 8. Open questions for you

1. **Anthropic and "products".** Will you ask Anthropic whether a free open-source app
   that downloads and runs the unmodified CLI needs the Commercial Terms? The same
   question applies to the desktop app.
2. **Google.** Gemini CLI, Antigravity (`agy`), or neither on Android? The desktop README
   now centres on Antigravity, your brief says Gemini CLI, and I have not checked how
   `agy` is packaged for ARM64 Linux.
3. **Credential files.** Is "CLI-owned files in app-private storage, Keystore for Argos's
   own secrets only" acceptable in place of your Keystore requirement? If not, for which
   CLIs do you want at-rest sealing despite the handling it implies?
4. **Distribution.** Is GitHub Releases only (no Google Play) acceptable?
5. **Developer option.** If spike 4 shows the phantom process killer needs "Disable child
   process restrictions", is that an acceptable setup step?
6. **Repository.** Same repo under `android/`, or a separate `argos-android`? I lean to
   a separate repo: different toolchain, CI and release cadence, and it keeps the GPL
   source obligations for proot in one place.
7. **Scope of the first version.** Chats and accounts only, or do Projects, Planner and
   Usage need to appear on the phone early? This plan assumes chats and accounts only.
8. **Where code comes from.** HTTPS clone with a token, SSH keys, or files picked from
   the phone? It decides how much git credential handling the MVP needs.
9. **Minimum Android version.** The brief says Android 10+. The S23 is far newer, and
   every older version adds test surface. Would Android 13+ do?
10. **Agent SDK on desktop.** The desktop still depends on `@anthropic-ai/claude-agent-sdk`
    for headless runs. I did not check which credentials those runs use; it is worth
    checking against the clause in §0.4.

## 9. Sources

- npm registry metadata for `@anthropic-ai/claude-code`, `@openai/codex`,
  `@google/gemini-cli` and their platform packages (queried 2026-12-12)
- Claude Code, Legal and compliance: https://code.claude.com/docs/en/legal-and-compliance
- The Register on third-party harnesses: https://www.theregister.com/2026/02/20/anthropic_clarifies_ban_third_party_claude_access
- Gemini CLI terms and privacy: https://www.geminicli.com/docs/resources/tos-privacy
- Google developer forum thread on running the official Antigravity CLI from a third-party app: https://discuss.ai.google.dev/t/can-a-third-party-desktop-app-run-the-official-antigravity-cli-with-the-user-s-own-google-ai-pro-ultra-subscription/190447
- OpenAI, Sign in with ChatGPT terms: https://openai.com/policies/sign-in-with-chatgpt-terms/
- Termux licence summary: https://github.com/termux/termux-app/blob/master/LICENSE.md
- Termux and Android 10 (exec restriction): https://www.github.com/termux/termux-packages/wiki/Termux-and-Android-10
- Phantom, cached and empty processes: https://github.com/agnostic-apollo/Android-Docs/blob/master/en/docs/apps/processes/phantom-cached-and-empty-processes.md
- Claude Code on Termux after 2.1.113: https://claudeissues.com/issue/50270-v2-1-113-broken-on-termux-android-native-binary-requires-glibc-no-js-fallback
