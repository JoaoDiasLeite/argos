
# Architecture review (main process, renderer state, contracts, resilience)

_Team: Architecture. Commit `2659e19` (`git rev-parse HEAD` =
`2659e1901245fd2f240c6518bb004573145df4a0` at start and end). Read-only; nothing run._

Roles 2 (renderer state) and 4 (resilience) were traced by two sub-reviewers under the same
brief; every High and every finding merged with my own was re-read by me at the cited lines
(see Coverage). Findings are grouped by role: Role 1 and Role 3 first (ARCH-01..09), then
Role 2 (ARCH-17..33) and Role 4 (ARCH-10..16). The two split plans follow the findings.

## Coverage

The per-role lists of files read are not published in this version.

## Findings

### Role 1 · Main process

### ARCH-01 · Quitting with a live ops run leaves its run.end and upload cleanup to race the exit
- Status: Fixed in #142
- Team / role: Architecture / Main process
- Severity: Medium
- Type: resilience
- Evidence: `src/main/index.ts:1018-1029` (read at 2659e19)
  ```
  app.on('before-quit', () => {
    ...
    opsExecutor?.abortAll('app quit')
    endAllTerminalOps('app quit')
    void stopOpsBridge()
    stopAllForwards()
    sftpDisconnectAll()
  ```
  `index.ts:2642-2643` `for (const id of [...terminalOps.keys()]) void endTerminalOps(...)`;
  `ops-session.ts:845-854` `await ctx.log({ kind: 'run.end', ... }); await removeRunUploads(ctx)`;
  `ops-audit.ts:206` the append is `await fsp.appendFile(...)` behind a promise queue.
- Scenario: an operator quits from the tray (or Windows logs off) while an intervention is
  open in a terminal → `endTerminalOps` is started but not awaited; `before-quit` never calls
  `preventDefault()` to wait for it, so the asynchronous `run.end` append and the
  `removeRunUploads` sweep (which needs a fresh SFTP session while `sftpDisconnectAll()` runs
  on the next line) race the process exit. The ledger then reads the run as
  "unknown (no run.end)" (`ops-report-pure.ts:134`), and a script upload that a call could
  not remove may stay on the client server. The readers tolerate the missing line, so this is
  a lost outcome rather than a corrupt ledger. The same holds after a crash or a kill:
  `call.decided`/`call.started` are awaited before a command runs (`ops-session.ts:626-647`,
  `ops-tools.ts:390-391`), but the running command's `call.finished` and the `run.end` are not,
  and nothing at the next start marks such a run as interrupted (no sweep found by grep for
  `orphan|recover|left open` in `ops*.ts`; `ops-audit-pure.ts:595-596` says a dead terminal
  "logs no run.end").
- Proposed fix: (1) in `before-quit`, when `terminalOps.size > 0` and not yet drained, call
  `e.preventDefault()`, `await Promise.allSettled(endTerminalOps(...))` with a bound (3-5 s),
  then disconnect and `app.quit()` again. (2) At startup, append a recovery
  `run.end { ok: false, aborted: true, error: 'Argos exited during the run; calls without
  call.finished have an unknown outcome' }` for runs in the newest day files that have a
  `run.start` and no `run.end` (none can be live at startup). Effort: M. Risk of the fix: a
  hung SFTP cleanup must not block quit, so the bound is mandatory; the recovery line carries a
  later timestamp than the run (see Questions).
- Confidence: medium. Not verified: whether Electron's shutdown lets a queued libuv
  `appendFile` complete (it often will for one small write); the upload leftover depends on
  a call having failed its own cleanup first. (Found independently by the resilience role.)

### ARCH-03 · No process-wide error net, and the startup chain has no catch
- Status: Fixed in #203
- Team / role: Architecture / Main process
- Severity: Low
- Type: resilience
- Evidence: `src/main/index.ts:804` `app.whenReady().then(async () => { ... })` with no
  `.catch`; grep for `process.on(` / `unhandledRejection` / `uncaughtException` in `src/main`
  returns nothing. Fire-and-forget promises without a catch at `:878` (`runCliUpdates().then`),
  `:995` (`syncExplorerContextMenu`), `:1026` (`stopOpsBridge`).
- Scenario (reduced): An error before the first window opened left the app running with no window and nothing in a log, and a crashed renderer stayed blank.
- Proposed fix: `.catch` on the `whenReady` chain that logs to `userData/logs` (the
  `updater-log.ts` pattern) and still calls `createWindow()`; a `process.on('unhandledRejection')`
  and `('uncaughtException')` that log (no exit); `webContents.on('render-process-gone')` →
  `reload()` with a loop guard. Effort: S. Risk of the fix: an auto-reload loop on a
  deterministic crash, hence the guard.
- Confidence: medium; the present loaders are guarded, so today this is a latent hazard.
  Electron's default handling of an unhandled rejection in main was not verified.

### ARCH-04 · The whole main module, its 257 handlers and its sink setters load in the hook and relay processes
- Status: Fixed in #177
- Team / role: Architecture / Main process
- Severity: Low
- Type: performance
- Evidence: `src/main/index.ts:388` `const notifyMode = notifyHookMode(process.argv)`, `:395`
  `opsMcpMode`; the guards at `:415` and `:806-824` only skip the lock and the `whenReady` body.
  Every `ipcMain.handle` from `:1056` to `:4739`, `registerAssistantIpc(...)` at `:3434`
  (which builds `createAssistantWindows`, lazy per `assistant-window.ts:75-87`), and the
  module-level sink setters `:1909`, `:3044`, `:3240`, `:3256`, `:3922`, `:4019` run in a
  `--notify-hook` process too, i.e. on every Claude Code notification.
- Scenario: each Claude Code Notification hook starts the full Electron app bundle and
  evaluates all of the above before exiting → slower hooks and more surface than needed.
- Proposed fix: part of the split plan below: index.ts calls `registerAllIpc()` only when
  neither mode is set. Effort: S once the split exists. Risk of the fix: none.
- Confidence: high for what runs; the time cost was not measured.

### ARCH-05 · A second launch that loses the single-instance lock may still run the startup body
- Status: Fixed in #203
- Team / role: Architecture / Main process
- Severity: Low
- Type: bug
- Evidence: `src/main/index.ts:416-422` `if (!app.requestSingleInstanceLock()) { ... app.quit() }`
  but `app.whenReady().then(...)` at `:804` is registered unconditionally and only returns
  early for `opsMcpMode` / `notifyMode` (`:806-824`).
- Scenario (reduced): A second launch that lost the single-instance lock could briefly run startup work against the same data folder.
- Proposed fix: keep the lock result in a `const gotLock` and `if (!gotLock) return` at the
  top of the `whenReady` body. Effort: S. Risk of the fix: none.
- Confidence: low: whether Electron fires `ready` after a pre-ready `quit()` was not
  verified (no run, no docs read in this session); daily use would probably have shown a
  second window if it did. Found independently by the resilience role.

### Role 3 · Contracts

### ARCH-07 · Nothing ties main's handlers to preload or to `types.ts`: the contract is three hand-kept copies
- Status: Fixed in #177 and #178
- Team / role: Architecture / Contracts
- Severity: Medium
- Type: maintenance
- Evidence: `src/preload/index.ts:10` `contextBridge.exposeInMainWorld('electronAPI', { ...` is an
  untyped object literal whose parameters are mostly `unknown` (`:30`, `:142`, `:185-186`,
  `:724`); `src/renderer/src/types.ts:1912-1914` `declare global { interface Window { electronAPI: {`
  declares the same members by hand; main handlers type their own parameters
  (`index.ts:2104` `(_, name: string) => addAccount(name)`). Comments confirm the copies are
  kept by hand: `project-lifecycle.ts:41` "Mirrored by hand in src/renderer/src/types.ts
  rather than imported", `wsl.ts:12`, `GatewayVpns.tsx:16`, `PortForwardsEditor.tsx:5`.
- Scenario: a main handler changes its return shape or arity → typecheck stays green in
  both projects, and the renderer reads `undefined` at runtime. The drift is already there in
  small ways (ARCH-08, ARCH-09).
- Proposed fix (smallest mechanism, in two steps):
  1. Move the `electronAPI` member block out of `types.ts` into
     `src/shared/electron-api.ts` as `export interface ElectronAPI` (the payload types it
     names move with it, or are re-exported from shared). Both `tsconfig.web.json` and
     `tsconfig.node.json` already include `src/shared/**/*`, so the preload can write
     `const api: ElectronAPI = { ... }; contextBridge.exposeInMainWorld('electronAPI', api)`
     and the renderer keeps `declare global { interface Window { electronAPI: ElectronAPI } }`.
     That makes preload ↔ renderer drift (arity, a missing member, a parameter type) a compile
     error. Effort: S-M (mechanical; types.ts shrinks by ~850 lines).
  2. For main ↔ renderer: a channel map in `src/shared/ipc-contract.ts`
     (`interface InvokeMap { 'accounts:add': { args: [name: string]; result: CCAccountStatus } ... }`)
     plus two typed helpers, `handle<K extends keyof InvokeMap>(ch, fn: (e, ...a: InvokeMap[K]['args']) => Result | Promise<Result>)`
     in main and `invoke<K>(ch, ...args)` in preload. Adopt it family by family (the split
     plan's modules are the natural unit); an untyped `ipcMain.handle` left over is found by
     grep. Effort: M-L across 284 channels, S per family.
  Risk of the fix: payload types that today exist twice (`OpsRunListItem`,
  `ProviderAccountStatus`, `SshHostPublic`, `UiPrefs`, `Sprint`, `WeekPlan`, `AssistantPrefs`,
  `PlanUsageReport` are each declared in a main module and again in `types.ts`) have to move
  to `src/shared` first; main modules must not start importing Electron types into shared.
- Confidence: high.

### ARCH-08 · `OpsRunListItem` in the renderer has drifted from main: follow-ups and unanswered asks never reach the start screen
- Status: Fixed in #203
- Team / role: Architecture / Contracts
- Severity: Low
- Type: maintenance
- Evidence: `src/main/ops-audit-pure.ts:529-532`
  ```
  /** Actions the model noted (now or later): what is left to do after it. */
  followUps?: number
  /** Operator requests never answered, or declined (a stopped run declines its open ones). */
  unansweredAsks?: number
  ```
  `src/renderer/src/types.ts:1490-1521` declares `OpsRunListItem` ending at `openHypotheses?`,
  without the two fields. `ops:runs` returns main's items unchanged (`index.ts:2230-2236`).
- Scenario (reduced): The start screen history could not show follow-ups or unanswered asks that main had already computed.
- Proposed fix: add the two fields to the renderer type (or, better, move the type to
  `src/shared` per ARCH-07). Effort: S. Risk of the fix: none.
- Confidence: high.

### ARCH-09 · Smaller declared/actual mismatches on the bridge
- Status: Fixed in #203
- Team / role: Architecture / Contracts
- Severity: Low
- Type: bug
- Evidence and scenario, one per line:
  - `types.ts:1990` `providerAccountsAdd: ... => Promise<ProviderAccountStatus>`; main returns
    `addProviderAccount(...)`: `ProviderAccount` (`provider-accounts.ts:175`), without
    `loggedIn`/`installed`/`email`/`plan` (`:48-54`). Today the only caller reads `.id`
    (`AccountsModal.tsx:168-169`); a caller that reads `loggedIn` gets `undefined`.
  - `types.ts:2694` `saveSession: (session: Session) => Promise<{ success: boolean }>`; main
    can also answer `{ success: false, reason: 'invalid-id' }` and *throws* on a write error
    (`index.ts:4703-4709`, no try). Seven of the eight callers in `App.tsx`
    (`:900, 1200, 1361, 1601, 1662, 1720, 1743`) neither await nor catch, so a full disk gives
    unhandled rejections; only the periodic saver (`:786-792`) catches and shows `saveError`.
  - `types.ts:2037` `setDefaultModel: ... => Promise<{ defaultModel: string }>`; main returns
    the whole `getConfig()` (`index.ts:3341-3344`): harmless superset, but it sends every
    setting to whoever asks.
  - `types.ts:2006-2014` `respondApproval` payload is typed, main's handler dereferences
    `payload.approvalId` with no null check (`index.ts:2947`); a `null` payload rejects with a
    TypeError instead of `{ ok: false }`.
- Proposed fix: correct the two types; wrap `session:save` in try/catch returning
  `{ success: false, reason: 'write-failed' }`; give `setDefaultModel` the narrow answer.
  Effort: S. Risk of the fix: none.
- Confidence: high.

### Role 2 · Renderer state

### ARCH-17 · Closing the last Remote Session tab on a host ends the pooled SSH connection a running ops command is using
- Status: Fixed in #141
- Team / role: Architecture / Renderer state
- Severity: High
- Type: bug
- Evidence: `src/renderer/src/App.tsx:2537-2538` (read at 2659e19)
  ```
  const stillUsed = next.some((s) => s.target.kind === 'ssh' && s.target.host.id === hostId)
  if (!stillUsed) window.electronAPI.sftpDisconnect(hostId)
  ```
  `index.ts:3306-3308` → `sftp.ts:733-737` `heldByUser.delete(hostId); if (ridersOf(hostId).length === 0) endSession(hostId)`
  → `endWhenSettled` → `r.session.conn.end()` (`:698-707`). The ops agent dials the same pool:
  `ops-exec.ts:71-74` `const client = await getRemoteClient(hostId) … const conn = client.conn`
  (`sftp.ts:393-398`); nothing in `sftpDisconnect` counts an ops hold (only user holds and
  gateway riders).
- Scenario: an intervention is executing a command (or an SFTP write) on host X while the
  operator watches X in a Remote Session tab, which is normal. They close that tab, the last
  one on X → the connection ends under the ops exec, which fails with "connection closed
  before the command finished"; the remote process may be cut mid-way. Precondition: one Remote Session tab plus a running ops call on
  the same host.
- Proposed fix: move the "still used" decision into main: ops-exec (and port forwards,
  container listings) take a hold on the pooled session for the duration of a call, as
  `heldByUser` and riders already do; `sftpDisconnect` only releases the user's hold and
  `endSession` runs when no hold remains. Effort: M. Risk of the fix: a leaked hold keeps a
  connection open; release it in the exec `finish` path.
- Confidence: medium-high. Not verified: what the remote process does on channel close.

### ARCH-18 · Generating a standup saves a stale copy of the sprint, reverting board edits made while the model ran
- Status: Fixed in #162
- Team / role: Architecture / Renderer state
- Severity: High
- Type: bug
- Evidence: `src/renderer/src/views/SprintBoard.tsx:389-391` (read at 2659e19)
  ```
  const mutate = (fn: (s: Sprint) => Sprint) => {
    if (!active || active.status === 'completed') return
    persist(fn(active))
  ```
  `:582-583` `const patchStandup = (date, patch) => mutate((s) => {…`; the generate handler
  awaits `window.electronAPI.standupGenerate({...})` (`:615`) then calls `patchStandup` (`:627`)
  from the closure of the render where Generate was clicked; `persist` (`:359-365`) replaces the
  sprint by id and schedules a whole-sprint save.
- Scenario: the user clicks Generate (seconds to minutes) and meanwhile
  drags an item to Done or adds one (the board stays editable; `genBusy` only reaches the
  panel, `:855-865`) → when the answer arrives, the pre-click `active` plus the standup text
  replaces the sprint in state and the debounced saver writes it to disk: the edits are lost.
  The backfill fetch's `onCache` (`:2103`) takes the same path.
- Proposed fix: make `mutate` functional as PlannerView's is (`PlannerView.tsx:218-224`): compute
  `next` from the current list (a ref of `sprints`) by the sprint id captured at click time.
  Effort: S. Risk of the fix: keep `saver.schedule` outside the state updater.
- Confidence: high on the code path.

### ARCH-19 · A folder launch or tray "New chat" that arrives during startup is created, then wiped when init finishes
- Status: Fixed in #202
- Team / role: Architecture / Renderer state
- Severity: Medium
- Type: bug
- Evidence: `index.ts:489-495, 1044-1050` (sends `app:new-chat` 400 ms after load);
  `App.tsx:930` subscribes on mount; `App.tsx:1076-1086` `createSession` adds to state without
  saving; `App.tsx:722-729` init awaits `refreshAuth`, `refreshAccounts`,
  `refreshProviderAccounts` in series (the last spawns `codex login status` per account, 8 s
  timeout, `provider-accounts.ts:356-363`); only then `restore(saved.map(...))` and
  `setSessions(saved)` replace panes and sessions (`App.tsx:752-754`, `usePanes.ts:81-93`).
- Scenario (reduced): A folder launch or New chat that arrived during startup could be created and then wiped when startup finished.
- Proposed fix: merge in init (`setSessions(prev => [...prev.filter(p => !savedIds.has(p.id)), ...saved])`)
  and pass pre-init ids to `restore`; load sessions and config before the account probes
  (ARCH-20). Effort: S. Risk of the fix: recheck the duplicate-draft rule in `blankDraft`.
- Confidence: medium-high; that ChatTerminal spawns before init ends is inferred from `Chat.tsx:95`.

### ARCH-20 · Renderer init has no error handling and gates chats and theme on CLI login probes
- Status: Fixed in #202
- Team / role: Architecture / Renderer state
- Severity: Medium
- Type: resilience
- Evidence: `App.tsx:720-763` `const init = async () => { … await refreshAuth(); await refreshAccounts(); await refreshProviderAccounts(); … setUi(config.ui); applyUi(config.ui) … }`; `init()` has no `.catch`.
- Scenario (reduced): A rejected startup call left the app without chats and theme, and chats waited on the CLI login checks even when nothing failed.
- Proposed fix: apply `listSessions`, `getConfig`, `getModels` first; then the account reads
  with `Promise.allSettled` and a logged catch. Effort: S. Risk of the fix: low.
- Confidence: medium; which main handlers can reject was not checked one by one.

### ARCH-21 · Home re-runs `git status` for every repo, and loses repo names, on every session change
- Status: Fixed in #133 and #202
- Team / role: Architecture / Renderer state
- Severity: Medium
- Type: performance
- Evidence: `App.tsx:2081-2084, 2106-2133` memos keyed on `sessions`; the effect
  `[view, homeRepoEntries]` (`:2242-2247`) resets every row to loading and calls `gitStatus`
  again; `:2150-2159` marks `homeRepoAsked` before the call and drops the result on cancel,
  never retrying.
- Scenario (reduced): Home repeated its repository status checks on every session change and could leave repository names unresolved.
- Proposed fix: key both effects on a string of key+path; on cancel, delete the key from
  `homeRepoAsked`. Effort: S. Risk of the fix: none.
- Confidence: high on the renderer side.

### ARCH-22 · A 6-second registry poll and every busy flip re-render the whole tree
- Status: Fixed in #181 and #202
- Team / role: Architecture / Renderer state
- Severity: Medium
- Type: performance
- Evidence: `App.tsx:1762-1764` `setLiveSessions(live)` every 6 s (`:1777`) without comparing;
  no `React.memo` anywhere in the renderer (grep); `paneApi` rebuilt every render
  (`:3193-3207`); server panes get fresh inline callbacks (`:3595-3644`).
- Scenario (reduced): A six-second poll and every busy change re-rendered the whole tree.
- Proposed fix: compare `live` before setting (S); memo the big children only after split
  step 15 stabilises callbacks (M). Risk of the fix: low.
- Confidence: medium; cost not measured.

### ARCH-23 · Command-palette actions run with stale closures
- Status: Fixed in #187
- Team / role: Architecture / Renderer state
- Severity: Medium
- Type: bug
- Evidence: `App.tsx:3034-3101` `paletteItems = useMemo(…, [sessions, accounts, t, assistantOn])`
  calls `goToView` (`:1108-1111`, reads `view`: `if (v === 'chat' && view === 'chat') { toggleSidebar(); return }`)
  and `createSession` (reads `defaultProvider`, `activeSession`, `defaultAccountId`, none in deps).
- Scenario: memo last built on Chat, user goes Home, Ctrl+K → "Go to Chat" toggles (and
  persists) the sidebar and stays on Home; after switching the default model to Codex,
  palette → New terminal starts on the old CLI.
- Proposed fix: build the items when the palette opens (no memo), or call through refs as
  `createSessionRef` does. Effort: S. Risk of the fix: none.
- Confidence: high.

### ARCH-24 · The transcript sync can overwrite a rename the user just made, and its runs overlap
- Status: Fixed in #161 and #202
- Team / role: Architecture / Renderer state
- Severity: Medium
- Type: bug
- Evidence: `App.tsx:1426-1430` snapshot of `sessionsRef`, then sequential awaits (`:1454`);
  `:1466-1469` `nameFromTitle` decided from the snapshot; `:1491-1498` applied to `cur` without
  re-checking `cur.name` (the Codex path does, `:1583-1585`); runs on an interval and on every
  `activeId`/`visibleKey` change (`:1692-1700`) with no in-flight guard.
- Scenario (reduced): The transcript sync could replace a rename the user had just made, and its passes could overlap.
- Proposed fix: recompute against `cur` in the updater; an `inFlight` ref. Effort: S. Risk: none.
- Confidence: high on the code; timing not measured.

### ARCH-25 · A Projects deep link that has to widen the account filter is dropped
- Status: Fixed in #202
- Team / role: Architecture / Renderer state
- Severity: Medium
- Type: bug
- Evidence: `ProjectsView.tsx:881` `const seq = ++listingSeq.current`; `:897-898`
  `if (!scoped) setAccountFilter('all')` then awaits; the `[accountFilter]` effect (`:779-783`)
  re-selects the current project, bumping `listingSeq` (`:840`); the deep link then returns at
  `:909` `if (cancelled || seq !== listingSeq.current) return`.
- Scenario (reduced): A deep link into Projects that had to widen the account filter was dropped.
- Proposed fix: a `deepLinkPending` ref the filter effect respects, or set the filter together
  with `setSelected` after listing. Effort: S. Risk of the fix: low.
- Confidence: medium-high, from effect order; not run.

### ARCH-26 · A window reload during an intervention loses its tab
- Status: Fixed in #222
- Team / role: Architecture / Renderer state
- Severity: Medium
- Type: resilience
- Evidence: `App.tsx:2609-2621` `opsWorkspace`, `opsOpen`, `opsRunning` start empty and are not
  re-seeded on mount (approvals are, `:807-815`); ops approvals are answered only in the
  workspace (`:3181-3185`); Home's Open falls to the start screen when `opsOpen` has no match
  (`:2453-2456`).
- Scenario (reduced): After a reload while a plan approval waited, the approval was listed but the tab to answer it was gone, and resuming the run did not reattach to the live one.
- Proposed fix: an `ops:running` IPC (live ops terminal ids and their intervention) seeded on
  mount like `terminal:busy-list`. Effort: M. Risk of the fix: main must keep the
  `OpsIntervention` per terminal.

### ARCH-27 · `patchSession` and `renameSessionById` assume the state updater runs synchronously
- Status: Fixed in #202
- Team / role: Architecture / Renderer state
- Severity: Low
- Type: bug
- Evidence: `App.tsx:1186-1201` and `:1711-1726` assign `patched` inside `setSessions((prev) => …)`
  and use it on the next line; `:1738-1739` already warns "React may defer the updater past the
  save line"; `react-dom.development.js:16662` runs it eagerly only with no pending lanes.
- Scenario (reduced): A rename or a patch made while a state update was queued could skip its side effects.
- Proposed fix: build `patched` from `sessionsRef.current`, as `adoptSessionId` does
  (`:1740-1743`). Effort: S. Risk: none.
- Confidence: medium.

### ARCH-28 · `deleteSession` acts on `activeId` from before three awaits, and runs side effects inside a state updater
- Status: Fixed in #187
- Team / role: Architecture / Renderer state
- Severity: Low
- Type: bug
- Evidence: `App.tsx:1130-1134` three awaits; `:1141` `if (activeId === id)` from the closure;
  `:1148-1161` `closePane`/`setActiveId` inside the `setSessions` updater (StrictMode on,
  `main.tsx:9`); autosave (`:782-793`) ignores `deletedIdsRef`.
- Scenario: delete A, click B before the kill returns → B's pane is replaced by A's successor;
  an autosave tick during the awaits can rewrite A after main deleted it, so it returns on the
  next launch (ordering in main not verified).
- Proposed fix: read `activeIdRef.current` after the awaits, move side effects out of the
  updater, skip deleted ids in autosave. Effort: S. Risk: low.
- Confidence: medium.

### ARCH-29 · The mount re-seed of ops queues can resurrect requests resolved during the round-trip
- Status: Fixed in #187
- Team / role: Architecture / Renderer state
- Severity: Low
- Type: bug
- Evidence: `App.tsx:486-488, 514-517, 807-815`: three `opsPending()` calls merged with
  `mergeById` after the listeners attach; removals at `:819-822`, `:482-484` can be undone by a
  snapshot that resolves later.
- Scenario: right after a reload, an approval answered from the toast reappears for a request
  main no longer waits on. `useVpnStates.ts:21-29` shows the ordering-safe pattern.
- Proposed fix: one `opsPending` call in the queue hook (split step 2) with a "resolved since
  mount" set. Effort: S. Risk: none.
- Confidence: medium; the window is narrow.

### ARCH-30 · RemoteView: the serial load has no error path, and a probe can stay on "checking"
- Status: Fixed in #162 and #202
- Team / role: Architecture / Renderer state
- Severity: Low
- Type: resilience
- Evidence: `RemoteView.tsx:371-379` seven sequential awaits, no try, called without catch at
  `:382`; `:450` `wslList().then(setDistros)` without catch, racing `load`; `:453-467` `probe`
  without try/finally and a single `probing` slot.
- Scenario (reduced): A failed list call left the Servers view partly empty without a message, and a probe could stay on "checking".
- Proposed fix: `Promise.allSettled` per list, try/finally, a set of probing keys. Effort: S.
- Confidence: high on the code; whether those IPCs reject not verified.

### ARCH-31 · PlannerView applies an assist result to whichever week is on screen when it returns
- Status: Fixed in #202
- Team / role: Architecture / Renderer state
- Severity: Low
- Type: bug
- Evidence: `PlannerView.tsx:304-319` `mutate((w) => ({ ...w, reflection: … }))` after
  `await plannerAssist(...)`, with no week or sequence check; the sheet closes while busy
  (`:724`, `:1033`); week navigation `:468-479`.
- Scenario (reduced): An assist result could be saved into a different planner week from the one it was asked for.
- Proposed fix: capture `weekStart` and a run sequence. Effort: S. Risk: none.
- Confidence: medium.

### ARCH-32 · SprintBoard's initial load has no error path
- Status: Fixed in #162
- Team / role: Architecture / Renderer state
- Severity: Low
- Type: resilience
- Evidence: `SprintBoard.tsx:330-335` `window.electronAPI.sprintList().then((list) => { … setLoading(false) })`, no catch.
- Scenario: a rejected `sprintList` leaves the board loading forever. Same class as the known
  PlannerView item (a known open item); listed so it is folded into that item.
- Proposed fix: a catch that sets an error state (and see ARCH-13). Effort: S.
- Confidence: high.

### ARCH-33 · Two memos miss `t`, so labels keep the old language after a switch
- Status: Fixed in #187
- Team / role: Architecture / Renderer state
- Severity: Nit
- Type: bug
- Evidence: `pendingRuns` calls `chatDisplayName(s.name, t)` (`App.tsx:1974, 1983`), deps at
  `:1989-2005` lack `t`; `homeRecent` (`:2330`, deps `:2335`) likewise.
- Scenario: "New chat" pills and Home rows stay in the old language until sessions change.
- Proposed fix: add `t`. Effort: S.
- Confidence: high.

### Role 4 · Resilience

(ARCH-01 and ARCH-03 above also belong to this role; they are listed once.)

### ARCH-10 · Ops `write` and the Remote Session editor truncate the server file in place; a dropped link can leave it empty
- Status: Fixed in #151
- Team / role: Architecture / Resilience
- Severity: Medium (arguably High: an intervention cut by a VPN blip can leave a client config empty)
- Type: resilience
- Evidence: `src/main/ops-exec.ts:294` (read at 2659e19) `await p.writeFile(sftp, filePath, bytes)`,
  with the backup only `if (backup)` (`:279`); `node_modules/ssh2/lib/protocol/SFTP.js:661`
  `const flag = options.flag || 'w'` and `:2535` `'w': OPEN_MODE.TRUNC | OPEN_MODE.CREAT | OPEN_MODE.WRITE`.
  `src/main/sftp.ts:550` (`sftp:write`, the file editor) `res.session.sftp.writeFile(filePath, content, 'utf-8', …)`.
- Scenario (reduced): A connection dropped during a remote write could leave the file on the server empty or partial.
- Proposed fix: write to a sibling temp (`<file>.argos-<rand>`) with the original mode, then
  `posix-rename@openssh.com` (`sftp.ext_openssh_rename`) over the target, unlink the temp on
  failure; same in `sftpWrite`. Log a failure after OPEN as "target state unknown". Effort: M.
  Risk of the fix: the rename replaces the inode, so owner, group and ACLs must be copied or the
  operator told; `posix-rename` availability on the target distros is to be checked.
- Confidence: medium. Truncation semantics read from ssh2's source (the flag lines verified
  by me); not tested on a server.
- Outcome: Checked again in #151: an existing file is still written in place, to keep its SELinux context, ACL and owner; a verified backup is taken first and the error names it, and a new file uses a temporary and a rename. This is the decision taken.

### ARCH-11 · Ops read, list and write have no timeout and ignore Stop, so one stalled SFTP call blocks the host's queue and the run's end
- Status: Fixed in #151
- Team / role: Architecture / Resilience
- Severity: Medium
- Type: resilience
- Evidence: `src/main/ops-exec-pure.ts:368-370` `read: (hostId, path, maxBytes) => backend.read(...)`,
  `list`, `write` are not wrapped in `withApp` the way `exec`/`runScript` are (`:367`,
  `:371-372`); `ops-tools.ts:455, 468, 485` pass no signal; `sftp.ts:485` (readdir),
  `:520-538` (stat, readFile) and `ops-exec.ts:198-204` (channel open) have no timer.
- Scenario: a path on a hung NFS mount: SSH keepalives answer, SFTP READ never does → the
  ops `read` waits forever; Stop runs `finishOpsRun` → `removeRunUploads` queues behind it on
  the same host (`ops-session.ts:864-868`, `ops-exec-pure.ts:290-293`), so `run.end` waits too,
  and every later call on that host queues behind it.
- Proposed fix: `{ timeoutMs, signal }` on the three, wrapped in `raceDeadline` (already used at
  `ops-exec.ts:329, 408`), ending the channel on timeout, and routed through `withApp` so
  `abortAll` reaches them. Effort: S. Risk of the fix: the read bound must scale with `readMaxBytes`.
- Confidence: medium (resilience role's trace; I verified `ops-exec.ts:270-296`). Not
  verified whether the CLI's `MCP_TOOL_TIMEOUT` (`index.ts:2600`) withdraws the call first; the
  withdrawal signal is not passed to these calls in any case.

### ARCH-12 · One torn ledger line makes its day verify as broken for good, and stops verification of the rest of that day
- Status: Fixed in #149
- Team / role: Architecture / Resilience
- Severity: Medium
- Type: resilience
- Evidence: `src/main/ops-audit-pure.ts:139-140` (verified)
  ```
  for (const item of s.items) {
    if ('error' in item) return { ok: false, brokenAt: item.lineNo, reason: item.error }
  ```
  `ops-audit.ts:203-206`: a cut-off last line "stays in the file as evidence", and the next
  append only prefixes `\n` and chains to the last complete line.
- Scenario: power loss, ENOSPC or an antivirus lock interrupts an append → from then on
  `ops:verify` for that UTC day reports "invalid JSON at line N", indistinguishable from
  tampering, and returns at that line, so an edit made later in the same file is never
  reported. Precondition: one interrupted append.
- Proposed fix: in `verifyChain`, when an invalid line's successor chains (`prev`) to the line
  before it, record `interrupted: lineNo`, keep verifying, and report "interrupted write at line
  N; chain intact around it" separately from a broken link. Effort: S. Risk of the fix: junk
  lines a forger inserts would read as "interrupted"; keep them flagged in the UI and reports.
- Confidence: high on the code path; the wording the Settings UI gives `brokenAt` was not read.

### ARCH-13 · One unreadable sprint file empties the whole sprint board, silently
- Status: Fixed in #162
- Team / role: Architecture / Resilience
- Severity: Medium
- Type: resilience
- Evidence: `src/main/sprints.ts:117-127` (verified): the `.map((f) => normalize(readJsonFile<Sprint>(...)))`
  over every file sits in one `try { ... } catch { return [] }`. `SprintBoard.tsx:330-334`
  `setSprints(list)` has no error state (resilience role); `applyPlannerIntent` and
  `companion:promote` (`index.ts:1817-1820`, `4061-4065`) see `[]` too.
- Scenario: one `sprints/<id>.json` is zero-length or hand-edited → every sprint vanishes from
  the board, promoted todos lose their sprint ("no-active-sprint"), and nothing is copied
  aside or reported. The files stay on disk, but the user sees an empty board and may start over.
- Proposed fix: read each file in its own `try`, pass a corrupt one through
  `loadJsonFileGuarded` (copies it to `.corrupt-<ms>`), and return `{ sprints, unreadable }` so
  the board can say so. Effort: S. Risk of the fix: changes the `sprint:list` shape (update
  preload, types.ts, the two consumers).
- Confidence: high.

### ARCH-14 · A corrupt planner week loads as empty and the next save overwrites it
- Status: Fixed in #162
- Team / role: Architecture / Resilience
- Severity: Low
- Type: resilience
- Evidence: `src/main/planner.ts:88-93` `try { … readJsonFile<WeekPlan>(p) … } catch { return emptyWeek(weekStart) }`,
  then `:96-99` `writeJsonFileAtomic(...)` (resilience role, not re-read by me).
- Scenario: an unreadable week shows empty and the first edit replaces the file, unlike
  `config.json`/`store.json`, which go through `loadJsonFileGuarded`. Low: Planner · Week is
  hidden by default.
- Proposed fix: `loadJsonFileGuarded(p, isPlainObject)` in `getWeek`, refusing the save when
  the read was `unreadable`. Effort: S. Risk of the fix: none.
- Confidence: high (per the resilience role's reading).

### ARCH-15 · After a downgrade, nested settings a newer build wrote are dropped on load and erased by the next save
- Status: Fixed in #203
- Team / role: Architecture / Resilience
- Severity: Low
- Type: resilience
- Evidence: `src/main/config.ts:233-248` (read): top-level keys survive through `...loaded`, but
  `ops: cleanOpsPrefs(loaded.ops)`, `companion: cleanCompanionPrefs(...)`, `ui: loadUiPrefs(...)`
  rebuild fixed objects; `ui-prefs-pure.ts:186` deletes a `language` this build does not know
  (resilience role).
- Scenario (reduced): After trying a newer build, the first settings change in this one dropped settings the newer build had written.
- Proposed fix: merge cleaned known keys over the raw object (`{ ...rawOps, ...cleanOpsPrefs(rawOps) }`)
  so unknown keys pass through untouched. Effort: S. Risk of the fix: unknown values must never
  be read as valid.
- Confidence: medium; `cleanAssistantPrefs` and `cleanEnabledProviders` not read.

### ARCH-16 · Ledger write failures after the decision are ignored: an allowed command can run with no recorded answer or outcome
- Status: Fixed in #149
- Team / role: Architecture / Resilience
- Severity: Low
- Type: resilience
- Evidence: `src/main/ops-session.ts:682-683` `await ctx.log({ kind: 'call.answered', …, answer: 'allow' }); return { behavior: 'allow' … }`
  ignores the result; so do `ops-tools.ts:447` (`call.finished`), `:301`, `:310`, `:344`;
  `call.decided`/`call.started` are checked (`ops-session.ts:644-647`, `ops-tools.ts:390-391`)
  (resilience role's reading).
- Scenario: the ledger folder becomes unwritable mid-run (disk full, AV lock) → an approved
  call runs without `call.answered`, and finished commands lose their exit code and output from
  the audit while the run carries on. Narrow, since `call.started` usually fails first.
- Proposed fix: on any failed `ctx.log`, abort the run and tell the operator "ledger
  unavailable"; at least refuse the next call. Effort: S. Risk of the fix: a transient lock
  now stops a run.
- Confidence: high.

## Split plans

The two split plans (`src/main/index.ts` and `src/renderer/src/App.tsx`) are in Appendix A of `docs/REVIEW_2026-12.md`.

## Checked and found sound

Main process and contracts:
- No channel is registered twice: 284 `ipcMain.handle|on` literals (257 in `index.ts`, 27 in `assistant-ipc.ts`), newlines folded, no duplicates.
- Preload and main expose exactly the same channel set (scripted comparison, multi-line aware); no preload channel lacks a handler and no handler lacks a preload caller.
- The preload's member keys and the `electronAPI` keys in `types.ts:1914-2756` match one for one (scripted; the only differences were parameter names).
- No import crosses `src/main` ↔ `src/renderer` (grep; `src/shared` is included by both `tsconfig.web.json` and `tsconfig.node.json`).
- `session:save` is atomic (tmp + rename) and validates the id: `index.ts:4704-4709`; `session:delete` likewise `:4740-4744`.
- `ops:terminal-session` dedupes concurrent opens per terminal: `index.ts:2874-2877`.
- `endTerminalOps` is idempotent: `index.ts:2632-2634` with `ops-session.ts:843-844`.
- `ops:explain-command` is bounded (45 s) and its cache capped: `index.ts:2410-2465`.
- `sessions:open-export` keeps paths inside the exports folder: `index.ts:2727-2729`.
- `ops:save-report` never overwrites (`wx`): `index.ts:2366`.
- `ssh:secret-response`, `ssh:forward-start`, `vpn:up/down`, `containers:*`, `terminal:send-secret`, `remote-shell:send-secret/elevate` check the sender is the main window: `index.ts:3047, 3223, 3246, 3250, 3291, 3296, 3301, 3915, 4005, 4012`.
- Pending approvals, secrets, host secrets and operator asks survive a renderer reload: `index.ts:2903, 3104-3113`.
- `loadConfig` and `loadAccounts` are guarded and never save over an unreadable file: `config.ts:227-251`, `accounts.ts:68-82`.
- `runCliUpdates` catches its own errors: `cli-updates.ts:104-120`.
- Contract shapes checked and matching: `opsLoadRunbook` (`types.ts:1448-1459` vs `index.ts:2187-2207`), `TerminalCreateOptions` (`types.ts:1761-1787` vs `index.ts:3829-3843`), `ForwardStartResult` (`types.ts:1223` vs `port-forwards.ts:66`), `ContainerActionResult`/`ContainerStatsResult` (`types.ts:1312,1320` vs `container-actions.ts:35-39`), `RemoteShellSendSecretResult`/`ElevateResult` (`types.ts:1857-1863` vs `remote-shell.ts:377-418`), `sftpConnect` (`types.ts:2467-2470` vs `sftp.ts:448-451`), `sessionMigrationInfo` (`types.ts:2698-2701` vs `session-migrate.ts:8-13`), `ensureMicrophoneAccess` (`types.ts:1970` vs `main-window-pure.ts:66`), `setProviderEnabled` (`types.ts:2042` vs `config.ts:286`), `setLimits` (`config.ts:293`), `setOpsPrefs` (`config.ts:470` + `dirs`), accounts (`accounts.ts:183-265`), `ccSetFavorite`/`ccProjectArchive`/`wslSetHidden` (`store.ts:62,129,206`), `opsRuns` (`ops-audit.ts:64`), `opsScanRunbooks` (`ops-runbook.ts:166`), `mcpUpsert/Remove` (`mcp.ts:140,148`), `vpnUp/Status` (`vpn-gateway.ts:54,82`), `sshTest` (`ssh.ts:995,1071`), `ccLabelUsage` (`labels.ts:62-66`), `updaterCheck` (`updater.ts:158`), `cliUpdates*` (`cli-updates.ts:30,96,104`), `sftpDisconnect` (`sftp.ts:733`), `terminalKill` (`terminal.ts:1016`).
- Shared payload types already identical on both sides (field-name diff): `Sprint`, `SprintItem`, `WeekPlan`, `PlanTask`, `AssistantPrefs`, `UiPrefs`, `PlanUsageReport`; `CompanionTodo`/`CompanionPrefs` are already single-sourced in `src/shared/companion.ts`.

Resilience (resilience role, spot-checked as noted in Coverage):
- `json-file.ts:23-38, 50-71`: tmp beside the target, rename, unlink on failure; corrupt copied aside; unreadable never overwritten.
- `encrypted-list-store.ts:67-69`: a failed read blocks writes, so a decrypt failure never wipes hosts or secrets.
- `terminal.ts:915-938` and `index.ts:3860-3868, 3929-3935`: pty exit and kill clear busy, waiting, ops and secrets, and end the ops run.
- `ChatTerminal.tsx:863-876, 1237-1248`: exited banner with Resume/Reconnect.
- `ops-exec.ts:113-148, 172`: exec bounded; a closed connection ends it with an explicit reason.
- `ssh2 SFTP.js:189-191, 2723-2735`: pending SFTP callbacks fail on channel EOF, never hang on close.
- `sftp.ts:312-338`: the pool evicts on close or error.
- `ops-exec.ts:386-449` with `ops-session.ts:864-870`: uploads bounded and leftovers retried at `run.end`.
- `ops-audit.ts:141-172, 186-193`: one serialized append queue; a partial tail never fuses with the next line.
- `ops-session.ts:626-647`, `ops-tools.ts:390-391`: intent logged before execution; the run refuses when the ledger is down.
- `notify-hook.ts:191-217`, `index.ts:809-824`: the hook roles write no userData.
- `ops-relay.ts:149-151, 181-185`: the relay exits when main's socket goes.
- `SprintBoard.tsx:344-357`, `PlannerView.tsx:202-215`, `useDebouncedSaver.ts:25-34`: saves dropped when main changed the data; flushed on unmount and `beforeunload`.
- `session-migrate.ts:39-54, 97-103`: never overwrites; backup before rewrite.
- `companion-store.ts:42-61, 114-127`: unknown todo fields kept; corrupt list renamed aside.
- `ssh-trust.ts:31-40`: unreadable trust store fails closed.

Renderer state (renderer role):
- `App.tsx:780-796` autosave cleared and retried; `:1758-1782` registry poll has `alive` and clears; `:1794-1850` busy/waiting subscriptions clean up and guard seeds; `:477-495, 799-828` secret and approval listeners removed; `:929-970` tray/overlay/deep-link listeners removed, state read through refs; `:2993-3026` keydown add/remove with the same function; `:2091-2101` cancelled guard; `:1579-1605, 1647-1666` link re-checks inside the updater.
- `usePanes.ts:31-93, 99-118` stable callbacks, persistence gated on `restore`; `useOpsEvents.ts:56-77`, `useVpnStates.ts:12-36` correct cleanup and seed ordering.
- `ProjectsView.tsx:839-856` (`listingSeq`), `:786-811, 953-980` (debounces cancel), `:410-415`, `:1114-1135`; `RemoteView.tsx:348-369, 381-399, 682-693`; `SettingsView.tsx:229-249, 269-304, 536-547, 568-605`; `PlannerView.tsx:186-197, 218-224` (functional `mutate`).

## Area score

_Scores are as given at the reviewed commit; the weaknesses named here have since been fixed unless the findings above say otherwise._

- Main process: 3/5. The handlers are individually careful (validation, sender checks, idempotent ends, reload recovery), but 4747 lines of shared mutable state in one module, an unguarded quit path for live runs, and model calls with no bound make it hard to change safely.
- Renderer state: 2/5. App.tsx works and is well commented, but about 130 pieces of state in one component plus ref-mirroring have produced traced stale-closure and race bugs (ARCH-18, 19, 23, 24), and nothing is memoized.
- Contracts: 3/5. Channels and member names are complete and in step today (verified by script), but only by hand: nothing would fail to compile on drift, and small drifts already exist (ARCH-08, 09).
- Resilience: 3/5. Local stores are mostly atomic, corrupt files are kept aside and ops prompts survive a reload, but SFTP writes and ops file calls are neither atomic nor bounded, a quit or crash leaves runs without an end, and a Remote Session tab close can cut a running ops command (ARCH-17).

## Opportunities

1. **Startup recovery of interrupted runs** (ARCH-01 part 2): a startup pass that closes runs with `run.start` and no `run.end` as "interrupted", and lists them on Home ("2 interventions ended when Argos closed"). Value: the client report and the handover always have an outcome. Effort: M. Depends on the maintainer's answer below.
2. **One connection-hold model in main** (ARCH-17, ARCH-11): every user of the SSH pool (Remote Session, ops exec, forwards, containers, VPN) takes and releases a named hold, and the Servers screen shows who holds a host's connection. Value: no more cross-feature disconnects; a clear "busy" signal before closing a tab. Effort: M.
3. **Typed IPC contract in `src/shared`** (ARCH-07): step 1 (one `ElectronAPI` interface typed against the preload) is mechanical and catches preload↔renderer drift at once; step 2 can ride the index.ts split module by module. Effort: S then M-L. Depends on the split plan.
4. **Atomic remote writes with a mandatory backup for ops** (ARCH-10): temp + `posix-rename`, and the ledger records the backup path for every write. Value: an interrupted intervention never leaves a truncated client config. Effort: M.

## Questions for the maintainer

Answered on 2026-12-04; the decisions are in section 6 of `docs/REVIEW_2026-12.md`.
