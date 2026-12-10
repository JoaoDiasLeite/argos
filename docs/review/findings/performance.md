
# Performance review (role: PERFORMANCE), Argos at 2659e19

All findings are from reading code. Nothing was run or profiled. Sizes are the "years of
transcripts" case from the brief: hundreds of `.jsonl` files, some over 100 MB, several WSL
distros read over `\\wsl.localhost` (9p, slow per-call). Where a number is an estimate it is
labelled as one.

## Coverage

The per-role lists of files read are not published in this version.

## Findings

### Group A: transcripts and sweeps

### PERF-01 · Opening Usage re-reads every transcript on the machine, every time the cache is over a minute old
- Status: Fixed in #156
- Team / role: Performance / performance
- Severity: High
- Type: performance
- Evidence: `src/renderer/src/views/UsageView.tsx:413` (read at 2659e19):
  `if (Date.now() - rep.generatedAt > 60_000) refresh()` and `:389` `window.electronAPI.ccUsage(true)`.
  Main: `src/main/claude-data.ts:1372-1393` `getUsage(force)` skips its 12 h cache when
  `force`, and has no in-flight guard; `collectUsage` (`:1264-1346`) walks every project of
  every source and streams every `.jsonl` with `iterJsonl(path, usageOnly)`.
- Scenario: the main-process cache is `USAGE_CACHE_TTL = 12 * HOUR` (`:1366`), but the view
  treats anything older than 60 s as stale and forces a full recompute. Each visit to Usage
  (after a minute) therefore reads every byte of every Claude transcript, local, per
  account, and each WSL distro over UNC. Estimate: 3 GB of transcripts is 3 GB of
  `readline` splitting and a `raw.includes('"usage"')` per line, plus `JSON.parse` on the
  ~5 % that match, on the main thread, with no per-file stat cache (unlike
  `transcriptMetaCache`). Clicking "Refresh", or leaving and re-entering the view while the
  first sweep runs, starts a second concurrent full sweep (no `inflight`, unlike
  `getAgyStatus`). Windows 9p reads are far slower than local disk.
- Proposed fix: make the 60 s check use main's TTL (let `ccUsage(false)` decide; only the
  button forces). Add an in-flight promise in `getUsage`. Cache per-file aggregates in a
  `StatCache` keyed by path, mtime and size so only changed or appended transcripts are
  re-read (the dedup `seen` set must then be per-file ids plus a merge pass). Effort: M.
  Risk of the fix: the cross-file `seen` dedupe (`claude-data.ts:1296-1301`) makes per-file
  caching need care; a wrong cache would reintroduce the 2.3x inflation fixed in v2.
- Confidence: high on the call chain and absence of dedupe/cache; medium on timings (not
  measured, no real corpus).

### PERF-03 · The 6-second live-sessions poll can start stopped WSL distros and does synchronous UNC I/O on the main thread, even with the window in the tray
- Status: Fixed in #158
- Team / role: Performance / performance
- Severity: High
- Type: performance
- Evidence: `src/renderer/src/App.tsx:1762-1777` (`ccLiveSessions` every 6000 ms); main
  `src/main/live-sessions.ts:213-` `listLiveSessions` calls `getSources()`; `claude-data.ts:146-149`
  (30 s cache) then `getWslClaudeRoots()` / `getWslCodexHomes()` (`wsl.ts:185-257`), whose
  `sourceHome` (`wsl.ts:214-220`) runs `wsl.exe -d <distro> -- printenv HOME` for every
  non-hidden distro, running or not (`wsl.ts:90-96`). Compare `getWslCredentialsPaths(wake)`
  (`wsl.ts:152-175`) which does skip stopped distros for background polls. Then
  `readEntries` uses `readdirSync` and `readJsonFile` (sync) on `<home>\.claude\sessions`
  (`live-sessions.ts:80-99`), `fs.existsSync` on UNC in `getWslClaudeRoots`, and
  `liveWslEntries` does `readdir(\\wsl.localhost\<distro>\proc)` (every pid as a name) plus a
  `readFile` of `/etc/machine-id` and one `/proc/<pid>/stat` per entry, per 6 s.
- Scenario: the comment in `wsl.ts:129-134` says reading a distro boots its VM and that
  background polls must not wake one. `getSources` (reached from this poll every 30 s, and
  from `getAllProjects`, `resolveChatSource`, `getUsage`, tags) does not follow that rule:
  a stopped WSL distro is started by `printenv HOME` roughly once a minute while Argos
  merely sits open. A distro that hangs costs up to 8 s per probe (`timeout: 8000`), and a
  failure is never cached (`sourceHome` caches only an answer), so a broken distro is probed
  at every 30 s source refresh. The sync `existsSync`/`readdirSync`/`readJsonFile` on a
  `\\wsl.localhost` path block the main process while the 9p server answers (typically a few
  ms, seconds when the VM is booting), freezing every terminal's data pump, the tray and the
  ops gate during that time. The renderer timer is throttled by Chromium when the window is
  hidden (not verified here), but main-side timers are not.
- Proposed fix: give `getSources` a `wake=false` mode for background callers (use
  `listDistros().running` as `getWslCredentialsPaths` does) and use it from live-sessions,
  chat transcript resolution and tags; use `fs.promises` for the registry and share-root
  probes. Poll live sessions only while the main window is visible (send a visibility flag,
  or stop the interval on `visibilitychange`). Effort: M. Risk of the fix: a sleeping distro
  then shows no sources until it is awake (same behaviour already accepted for plan usage).
- Confidence: high on the call path and on the unconditional `printenv`; medium on how
  often the VM actually boots (WSL's idle shutdown timer and `wsl.exe` behaviour are not
  verifiable from code).

### PERF-04 · Cost of search
- Severity: Medium
- Status: Open
- Summary: Search re-reads transcripts for every query, without a persistent cache or cancellation.

### PERF-05 · Cost of opening a project
- Severity: Medium
- Status: Open
- Summary: Opening a project parses uncached transcripts; this is CPU and I/O cost, not a safety issue.

### PERF-06 · Cost of the label manager
- Severity: Medium
- Status: Open
- Summary: The label manager repeats corpus-wide reads; this is CPU and I/O cost, not a safety issue.

### PERF-07 · Memory use of profile export
- Severity: Medium
- Status: Open
- Summary: Exporting a very large transcript can use a lot of memory.

### PERF-08 · Cost of session previews
- Severity: Low
- Status: Open
- Summary: Session previews read more of a file than they need; CPU and I/O cost only.

### Group B: startup

### PERF-09 · Saved chats appear after startup checks
- Severity: Medium
- Status: Open
- Summary: Saved chats appear only after the CLI status checks of startup return.

### Group C: polling, timers and leaks

### PERF-11 · Re-render cost of the main view
- Severity: Medium
- Status: Partly fixed in #181
- Summary: The heaviest components are now memoised; some avoidable re-renders remain.

### PERF-12 · Ops event buffers grow without bound, with an O(n) duplicate check and an O(n) copy per event
- Status: Fixed in #165
- Team / role: Performance / performance
- Severity: Medium
- Type: performance
- Evidence: `src/renderer/src/hooks/useOpsEvents.ts:6-13` module-level `buffers` and
  `historyState`, never deleted (no cleanup anywhere in the file); `:42-48`:
  `if (list.some((e) => eventKey(e) === key)) return; buffers.set(id, [...list, data])`
  where `eventKey` builds a template string per element (`:12-13`);
  `listeners.forEach` then `setEvents(buffers.get(...))` in every mounted hook.
- Scenario: a long intervention with 5,000 ledger lines costs about 5,000 string builds and
  a 5,000-element array copy per event, so about 12 M string builds for the run (quadratic);
  `OpsWorkspace.tsx:305-309` then re-folds all events (`foldOpsEvents`, memoised on
  `events`, but `events` changes on every line) and `ActivityColumn` re-renders all rows
  (no virtualisation, `groupCallsBySteps` unmemoised, `ActivityColumn.tsx:831`). The buffers
  of closed or finished sessions stay for the whole renderer lifetime, together with
  `output` previews carried by events.
- Proposed fix: keep a `Set` of keys per session next to the array, push instead of copy
  (use an immutable append only when listeners exist), and drop a session's buffer when its
  workspace tab is closed (`markOpsEnded`). Effort: S. Risk of the fix: low.
- Confidence: high on the O(n) per event; the run sizes are an assumption.

### PERF-15 · Freshness of usage windows
- Severity: Low
- Status: Partly fixed in #156
- Summary: The Usage view now shows when its report was generated; the time windows may still be served from a long-lived cache.

## Checked and found sound

- Every `ipcRenderer.on` in the preload has a matching `removeListener` returned as the
  unsubscribe (55 and 55, `src/preload/index.ts`, pattern at `:30-52`, `:739-762`); renderer
  callers use the return value in effects (`App.tsx:2621`, `:2873`, `UsageView.tsx:422`,
  `ChatTerminal.tsx:855-985`, `RemoteTerminal.tsx:387-449`). The only unreturned subscription
  is the deliberate singleton in `useOpsEvents.ts:42` and `lib/assistant-talk.ts:63-68`.
- `ChatTerminal` disposal: `webgl?.dispose()` before `term.dispose()`, `onContextLoss`
  falls back to the DOM renderer, observers and listeners removed (`ChatTerminal.tsx:342-358`,
  `:667-686`). WebGL is used by chat terminals only; at most four panes are visible
  (`PaneGrid.tsx:221`, `capacity(layout)`), well under Chromium's context cap.
- Secret-prompt scanning is bounded: `appendTail` strips ANSI from at most `TAIL_MAX*4`
  characters and keeps 300 (`secret-prompt-pure.ts:24`, `:47-52`), `matchSecretPrompt` looks
  at one line (`:96-110`) and only ssh terminals run it (`terminal.ts:911`). OSC scanning
  carries at most `MAX_CARRY` between chunks and consumes the buffer as it goes
  (`terminal-osc-pure.ts:62-105`). `BusyTracker` is O(1) per chunk (one timer reset).
- Terminal scrollback cap: `MAX_BUFFER_CHARS = 200_000` per terminal (`terminal.ts:473`),
  cleared on exit and kill (`:931`, `:1026`); xterm scrollback 5,000 lines for chats and
  shells, 50,000 for logs (`RemoteTerminal.tsx:70-71`).
- Transcript reads: no `readFileSync` of a `.jsonl` exists in `src/main` (grep); every reader
  streams through `jsonl.ts` (`claude-data.ts`, `codex-data.ts`, `tags.ts`, `notify-title.ts`
  with `tailJsonlEntries`, `agy-threads.ts` with tail plus first line). `sniffCwd` stops at
  the first hit (`jsonl.ts:119-127`), the notification title uses a 256 KB tail
  (`notify-title.ts:29`).
- `StatCache` is bounded (3000) and validated by mtime plus size (`transcript-cache-pure.ts`),
  so a rewritten file misses and a deleted one ages out.
- Plan usage poll: first fetch at 30 s, then every 10 min (`plan-usage.ts:622-627`), with
  `wake=false` so stopped distros are not woken (`wsl.ts:152-175`), serialised by one
  `setInterval` per process; the usage watcher is started once (`watcherStarted`).
- `getAgyStatus` has an in-flight promise and positive and negative TTLs
  (`agy-usage.ts:35-65`), the model for what `getUsage` lacks.
- Companion: the cursor poll (50 ms) stops when the pet window is hidden (`companion-window.ts:571-575`)
  and "stay on screen" is off by default (`config.ts:163`); the Whisper worker is created on
  demand and terminated after five idle minutes (`companion-voice-engine.ts:17`, `:187-194`).
- SSH/SFTP pool: sessions evict themselves on `close`/`error` of the sftp channel, the
  connection and a gateway (`sftp.ts:300-317`); keepalive 15 s x 4 (`ssh.ts:638-639`).
- Packaging: `build.files` is `out/**`, the icons and `package.json`; `extraResources` is
  only `resources/runbooks` (216 KB). `resources/companion` (35 MB of source stills) is not
  in `files` or `extraResources`, so it is not shipped; the sprites the app uses are in
  `src/renderer/src/companion/sprites` (about 1 MB). `asarUnpack` lists the native modules
  and the worker script; `sherpa-onnx-*` platform packages install per host.
- Updater: one check 10 s after launch then every 4 h, errors swallowed (`updater.ts:130-138`).
- Companion scheduler uses a single re-armed `setTimeout` to the next due time, not a poll
  (`companion-scheduler.ts:5-45`).

## Area score

_Scores are as given at the reviewed commit; the weaknesses named here have since been fixed unless the findings above say otherwise._

- **Performance: 2.5 / 5.** The streaming discipline in `jsonl.ts` is real and consistently
  applied, and the terminal scanners are bounded, but the app repeats whole-corpus and
  whole-transcript reads on timers and on view open (PERF-01), wakes WSL from a
  background poll (PERF-03), and has no caching, virtualisation or memoisation layer in the
  renderer, so a workstation with years of transcripts and several distros will feel it.

## Opportunities

1. **A transcript index in userData** (per file: size, mtime, title, preview, message count,
   last timestamp, last text, usage by day, tags), updated by a single main-side watcher on
   appended files only. It makes PERF-01, 05, 06 and 08 one cache instead of five, and is
   the natural base for the optional semantic search in Lot 8. Effort L; depends on the
   `StatCache` already in place and on a decision about where to keep it.

2. **Background-aware polling**: one `isMainWindowVisible` flag in main that the live
   sessions, plan usage and codex/agy refreshers consult, so a tray-resident Argos does no
   WSL or transcript work. Effort S; depends on PERF-03's `wake=false` mode.

## Questions for the maintainer

Answered on 2026-12-04; the decisions are in section 6 of `docs/REVIEW_2026-12.md`.
