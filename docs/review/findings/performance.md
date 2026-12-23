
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

### PERF-02 · Every terminal chat re-parses its whole transcript twice, every 12 seconds, and ships all of it over IPC
- Status: Fixed in #161 and #201
- Team / role: Performance / performance
- Severity: Medium (raised as High)
- Type: performance
- Evidence: `src/renderer/src/App.tsx:1696-1700` (`setInterval(syncTerminalChats, 12000)`),
  `:1454` `await window.electronAPI.ccChatTranscript(...)`; main
  `src/main/claude-data.ts:1078-1129` `readChatTranscript` does `for await (const obj of
  iterJsonl(full))` (no `match`) for the title and preview, then `readTranscriptFile(full)`
  (`:1176-1230`), another full `iterJsonl`, building every message with tool inputs and
  tool results (up to 4000 chars each, `:1195`). The result returns to the renderer, which
  keeps only `messages.length`, the last message's timestamp and text, `title`, `preview`
  (`App.tsx:1469-1481`).
- Scenario (reduced): Every terminal chat re-parsed its whole transcript every 12 seconds and sent all of it over IPC.
- Proposed fix: add a lightweight main-side call that returns only
  `{ title, preview, messageCount, lastTimestamp, lastText, complete }`, computed with
  `tailJsonlEntries` (already exists, 256 KB) plus a `StatCache` check on mtime and size so an
  unchanged file costs one stat. Skip chats whose terminal is not live and whose file mtime
  did not move. Add a re-entrancy guard. Effort: M. Risk of the fix: `messageCount`-based
  "grew" semantics (`transcriptGrowth`) need a count that does not require a full read, for
  example a cached running count keyed by size.
- Confidence: high that it re-reads fully (code is explicit); the tick overlap needs a
  slow read to occur, not measured.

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
- Status: Partly fixed in #201
- Summary: Search is cheaper and can be cancelled; it still has no persistent cache.

### PERF-05 · Cost of opening a project
- Severity: Medium
- Status: Partly fixed in #201
- Summary: Opening a project is cheaper; transcripts are still parsed without a persistent cache.

### PERF-06 · The label manager triggers one full corpus sweep per label, concurrently
- Status: Fixed in #201
- Team / role: Performance / performance
- Severity: Medium
- Type: performance
- Evidence: `src/renderer/src/components/LabelManager.tsx:36-40`
  (`Promise.all(Object.keys(r.labels).map(n => ccLabelUsage(n)))`); main
  `tags-sweep.ts:79-100` `scanSessionsWithTag` calls `readEffectiveTags` (full stream of the
  file with a `"custom-tags"` prefilter, `tags.ts:23-30`) for every transcript of every source;
  `index.ts:3781` `cc:label-usage` has no cache.
- Scenario (reduced): The label manager started one full sweep per label, all at once.
- Proposed fix: one sweep that returns a count per tag (`Map<tag, n>`), cached on mtime and
  size per file; keep `scanSessionsWithTag` only for the destructive verbs. Effort: S-M.
  Risk of the fix: low.
- Confidence: high.

### PERF-07 · Profile export holds each transcript in memory three to four times
- Status: Fixed in #201
- Team / role: Performance / performance
- Severity: Medium
- Type: performance
- Evidence: `src/main/profile-transfer.ts:496-503` `buf = await fs.promises.readFile(f.abs)`
  then `fileEntry(f.rel, buf)` (`profile-transfer-pure.ts:377-381`): `buf.toString('utf8')`,
  `Buffer.from(text).equals(buf)` (a second copy), then `writer.write` stringifies the whole
  entry into one NDJSON line (a third string) before gzip.
- Scenario (reduced): Exporting a very large transcript held it in memory several times and could fail.
- Proposed fix: chunk transcripts into several `file` lines (`part: n`) at line boundaries,
  or stream them through the gzip writer. Effort: M. Risk of the fix: bundle format change
  (version bump; old files must still import).
- Confidence: medium (the exact heap peak depends on V8; the copies are visible in code).

### PERF-08 · `readSessionPeek` parses the full file for a 700-character answer
- Status: Fixed in #201
- Team / role: Performance / performance
- Severity: Low
- Type: performance
- Evidence: `claude-data.ts:345-377`: `for await (const obj of iterJsonl(full))` over the
  whole transcript, no `match`, to compute `costUsd` (dedupe set grows with every message id),
  `first` and `last`.
- Scenario (reduced): Peeking a large session parsed the whole file for a short preview.
- Proposed fix: cache the cost per mtime and size (the same aggregate as PERF-01's per-file
  result), and read `first` from the head and `last` with `tailJsonlEntries`. Effort: S.
  Risk of the fix: low.
- Confidence: high.

### Group B: startup

### PERF-09 · Saved chats appear only after three CLI status checks return
- Status: Fixed in #202
- Team / role: Performance / performance
- Severity: Medium
- Type: performance
- Evidence: `src/renderer/src/App.tsx:718-754`: after `Promise.all([listSessions, getModels,
  getConfig])` the init does `await refreshAuth(); await refreshAccounts(); await
  refreshProviderAccounts()` (`:729`) and only then `setSessions(saved)` (`:754`).
  `refreshProviderAccounts` (`:682`) calls `provider-accounts:list` for codex and gemini;
  main `provider-accounts.ts:325-365` runs `checkCodexStatus` per Codex account
  (`agent-clis.ts:108-124`: `codex login status` with an 8 s timeout, then an
  `account/read` app-server spawn with a 5 s timeout) and, for Antigravity, `getAgyStatus`
  (15 s timeout, `agy-usage.ts:18`, but only when the provider is enabled; it is off by default,
  `shared/providers.ts:18`).
- Scenario (reduced): Saved chats appeared only after the CLI login checks returned.
- Proposed fix: set sessions, models, config and panes right after the first `Promise.all`;
  run the three refreshes afterwards without `await` ordering, then fill accounts in as they
  return. Effort: S. Risk of the fix: code that assumes accounts are known when panes
  restore (`markDefaultKnown`, the account-switch layout effect at `:707`) already handles
  "not known yet".
- Confidence: high on the ordering; the CLI timings are typical estimates.

### Group C: polling, timers and leaks

### PERF-11 · The App re-renders its whole tree on every 6 s live-sessions tick, and nothing is memoised
- Status: Fixed in #181 and #202
- Team / role: Performance / performance
- Severity: Medium
- Type: performance
- Evidence: `App.tsx:1764` `setLiveSessions(live)` stores a fresh array from IPC every 6 s
  with no equality check (the `liveBusyIds` set right below does have one, with a comment
  explaining the re-render cost, `:1765-1770`). `grep` finds no `React.memo` in
  `src/renderer` (only a comment at `App.tsx:3192`). `paneApi` is rebuilt each render
  (`:3192-3206`), `Sidebar`/`PaneGrid` take it. `App.tsx` has about 128 hooks and the
  entire shell is one component.
- Scenario (reduced): The whole tree re-rendered on every poll tick and busy change.
- Proposed fix: compare the new list to the previous (`pid`, `status`, `updatedAt`) before
  `setLiveSessions`; `React.memo` the `Sidebar` row component and `ChatPane` once `paneApi`
  is stabilised with `useCallback`s. Effort: M. Risk of the fix: stale-closure bugs (the
  comment at `:3189` already warns); do it incrementally starting with the equality check (S).
- Confidence: high on the unconditional new array; the render cost is not measured.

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

### PERF-13 · Terminal output: one IPC message per pty chunk, no backpressure, every window gets every terminal's data
- Status: Fixed in #165 and #203
- Team / role: Performance / performance
- Severity: Medium
- Type: performance
- Evidence: `terminal.ts:904-914` `p.onData` calls `onData(id, d)` synchronously for each
  chunk; `index.ts:3859` `(tid, data) => send('terminal:data', { id: tid, data })`;
  `index.ts:2883-2888` `send` posts to the main window and to every chat pop-out
  (`for (const w of chatPopoutWindows()) w.webContents.send(...)`). `remote-shell:data` the
  same, `index.ts:3980-3990`, straight from `stream.on('data')` (`remote-shell.ts:225-234`).
  No `pause()`/`resume()`, no ack from `term.write` (`ChatTerminal.tsx:855-870`,
  `RemoteTerminal.tsx:387-396`).
- Scenario (reduced): Chatty terminal output produced one IPC message per chunk, and every window received every terminal.
- Proposed fix: coalesce chunks per terminal for about 8-16 ms before sending (one
  `setImmediate`/timer flush per id); send a terminal's data only to windows that show it
  (track the window per terminal id, pop-outs register); keep the replay buffer as a chunk
  ring (array of strings with a running length) instead of re-slicing. Add an ack-based
  pause for a flood (pause pty when unacked bytes > ~1 MB). Effort: M. Risk of the fix:
  ordering with the reattach replay (`terminal:create` returns the buffer, comment at
  `index.ts:3843-3845`); coalescing must keep chunk order and flush before `exit`.
- Confidence: high on the unbatched send and the all-windows broadcast; medium on the
  magnitude of the re-slice (V8 may optimise concatenation, not verified).

### PERF-15 · The usage "hour/session/week" windows were served from a 12-hour cache
- Status: Fixed in #156 and #219
- Team / role: Performance / performance
- Severity: Low
- Type: bug
- Evidence: `claude-data.ts:1366` `USAGE_CACHE_TTL = 12 * HOUR` and `:1372-1378`; the rolling
  windows (`win.hour`, `win.session`, `win.week`, `:1337-1345`) were computed relative to
  `now` inside the cached report.
- Scenario (reduced): Once Usage trusted the cache (PERF-01), the "last hour" and "5 h session" figures could be up to 12 h old.
- Proposed fix: recompute the windows from the last days of entries at read time. Effort: S once PERF-01 exists. Risk: low.
- Confidence: medium.

### PERF-17 · The `markdown` manual chunk may be loaded at first paint only for highlight.js
- Status: Fixed in #201
- Team / role: Performance / performance
- Severity: Low
- Type: performance
- Evidence: `electron.vite.config.ts:65-100` puts `react-markdown`, `remark-gfm`,
  `rehype-highlight`, `highlight.js`, `lowlight` and the unified family in one `markdown`
  chunk, and the comment (`:78-83`) says this stack "is needed on first paint" because of
  `MessageBubble`, which no longer exists. Today `Markdown.tsx` is imported only from
  `OpsReportSheet.tsx:6` and `RemoteView.tsx:23`, both reached from lazy views
  (`ActivityColumn` from `OpsWorkspace`), so the markdown renderer is not needed at first
  paint. But `DiffView.tsx:4-15` imports `highlight.js/lib/core` and 14 languages, and
  `ApprovalModal` (eager, `App.tsx:36`) imports `DiffView`. Because `manualChunks` assigns
  `highlight.js` to the same `markdown` chunk as `react-markdown`, Rollup makes `index`
  import that whole chunk (the comment says about 1 MB) to get `hljs`.
- Scenario (reduced): A rendering library chunk was loaded at first paint for a single component.
- Proposed fix: split `highlight.js` into its own chunk (a second `manualChunks` rule) or
  lazy-load `ApprovalModal`'s `DiffView`; fix the stale comment. Verify with the visualizer.
  Effort: S. Risk: low.
- Confidence: low-medium (derived from the import graph and config; no build output to
  confirm the chunk layout).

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
