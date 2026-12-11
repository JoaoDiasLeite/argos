
# Product review: PM, power-user sysadmin, new team member

Pinned commit `2659e1901245fd2f240c6518bb004573145df4a0` (`2659e19`), a separate worktree. **This review was done from code. The app was not run.** Every
flow below is reconstructed from the renderer, the i18n dictionaries and the main handlers
behind each button; click counts are estimates from that code, not measured. "Not verified"
marks what I did not open.

---

## Coverage

The per-role lists of files read are not published in this version.

## Flag inventory (labs and hidden states), as the code stands at `2659e19`

| Flag | Where | Default | What it gates | State |
|---|---|---|---|---|
| `devMode` (config.json) | `labs-pure.ts:25-28`, `config.ts:245` | off | The Alpha menu. Unlocked by seven taps on the version in Settings (`SettingsVersionBar.tsx`, `lib/labs-unlock`). | Hidden. A config with `labs: true` and no `devMode` key counts as unlocked. |
| `labs` | `labs-pure.ts:32`, `config.ts:152`, `useLabs.ts` | off | "Remote connections and containers" (`settings.ts:306-307`): shared credentials, **groups ("one per client")**, **gateways / jump host**, **VPNs**, **tunnels**, ask-on-connect, Send password, Elevate, **PROD pill**, favourites and tags in the host list, container logs/stats/actions. Main refuses VPN, tunnel and container actions with it off (`index.ts:3224-3302`). | Behind the switch. Saved data keeps working with it off. |
| `assistant` | `useLabs.ts`, `AssistantView`, `NavRail` | off | The Argos assistant (orb, view, summon window, proposals). Needs `devMode` too. | Behind labs until its phase 7 (`ASSISTANT_ROADMAP.md`), by decision. |
| `ui.showWeekPlanner` | `App.tsx` (PlannerView prop) | off | Planner Week. | Hidden by choice (`FEATURE_AUDIT.md` §6). |
| `SHOW_DETAILS = false` | `InterventionStart.tsx:42` | compile-time | The Task, Ticket and Client inputs of a new intervention. | Hidden since 2026-11-03; everything behind it still works (see PROD-01). |
| `ui.hiddenNavItems`, `ui.navOrder`, `ui.startView` | `nav-items.ts` | all shown | The rail and where the app opens. | User choice, not a flag. |
| `dev:is-dev`, `dev:sync-from-prod` | preload 25-26 | dev builds | Dev-instance data sync. | Dev only. |

---

## Findings

### Role 1: PM

### PROD-01 · Task, ticket and client can no longer be entered, but README, copy and code paths still promise them
- Status: Fixed in #171 and #169
- Team / role: Product / PM
- Severity: Medium
- Type: feature
- Evidence: `src/renderer/src/views/InterventionStart.tsx:40-42` (`/** Task, ticket and client are hidden for now (2026-11-03) ... */ const SHOW_DETAILS = false`), `:401-409` (`const tk = SHOW_DETAILS ? ticket.trim() : ''` ... `task: SHOW_DETAILS ? task.trim() : ''`), `:833` (the inputs sit inside `{SHOW_DETAILS && (`); `README.md:54-55` ("once a fix is found it hands over to a runbook intervention on the same server and ticket"); `src/shared/i18n/en/ops.ts:218` (`'start.hintReady': 'Opens the terminal with Claude Code. The task is its first message.'`); `ChangelogModal.tsx` 3.x entry ("task, ticket and client are no longer asked on the start screen").
- Scenario: A sysadmin starts a diagnosis for ticket TICKET-1234 for a given client. There is nowhere to type either. The run's `run.start` carries no `ticket` or `client`, so the client report header (`ops-report-pure.ts:395-398`), the handover file name `INC-<date>-<cliente>-<tema>` (`ops-handover-pure.ts:113-126`), the tab labels (`intervention-label.ts`) and the handover dialog's carry-over (`OpsHandoverDialog.tsx:79-84`) all have nothing to show. The start-screen hint says the task is the CLI's first message; no task is sent. The README tells the reader a ticket exists.
- Proposed fix: Decide (see Questions): either bring the inputs back as one optional line (the ledger, report, file name and tab already consume them), or remove the dead inputs, the `readLastClient` storage and the README and hint sentences. Fix the hint either way. Effort: S. Risk of the fix: low; the data path is already tested.
- Confidence: high. I did not read `intervention-label.ts` or `ops-handover-pure.ts` past the lines cited. This was a deliberate maintainer choice, so the finding is the leftovers and the cost, not the decision.

### PROD-02 · Remote tooling behind the Alpha switch
- Severity: Medium
- Status: Partly fixed in #172, #173 and #174
- Summary: Several groups of remote tools have left labs; the others are still behind the Alpha switch.

### PROD-03 · The changelog has no entry for the five commits after 3.15.1
- Status: Fixed in #168, #175 and #184
- Team / role: Product / PM
- Severity: Low
- Type: maintenance
- Evidence: `src/renderer/src/components/ChangelogModal.tsx:21-23` (`version: '3.15.1', date: '2026-12-02', tag: 'latest'`) is the top entry; `package.json:3` is `3.15.1`. The commits after the 3.15.1 release (`de9b3d9`) are `bf3a1aa` refuse an ops terminal on antigravity (#128), `f24fc0f` assistant answers on claude whatever the default model (#129), `1b9c258` antigravity's real login and plan usage (#130), `2a3b603` link antigravity chats to their conversations and resume them (#131), `2659e19` install agy when it is missing (#132).
- Scenario: The next release is cut with `chore(release)` per `CLAUDE.md`, which flips tags but assumes the "begin X.Y.Z (unreleased)" entry exists. There is none, so users get "What's new" with nothing about agy install, resume, the plan-usage change or the ops-on-Antigravity refusal, the last of which changes a visible behaviour.
- Proposed fix: Add a 3.16.0 entry (tag `'new'`), bump `package.json`, as `CLAUDE.md` "Starting a new in-progress version" says, before the release commit. Effort: S. Risk of the fix: none.
- Confidence: high. I read only the top of the file; no other entry mentions these five.

### PROD-05 · The command palette promises projects and models it does not list, and cannot jump to a server or a running intervention
- Status: Fixed in #194 and #202
- Team / role: Product / PM
- Severity: Low
- Type: UX
- Evidence: `src/shared/i18n/en/shortcuts.ts:51` (`'palette.placeholder': 'Jump to a session, project, view or model'`); the whole item list is built at `App.tsx:3034-3105`: New terminal, Shortcuts, one "Go to" per view, Settings sections, Manage accounts, one row per chat (`:3079`), Switch account. No project, model, server, runbook or intervention rows.
- Scenario (reduced): The command palette could not jump to a server or to a running intervention.
- Proposed fix: Add rows for SSH hosts (open session) and live interventions (select tab), or change the placeholder to what is there. Effort: S. Risk: low.
- Confidence: high.

### PROD-04 · Docs that no longer match the code
- Status: Fixed in #169
- Team / role: Product / PM
- Severity: Low
- Type: maintenance
- Evidence: `docs/FEATURE_AUDIT.md:3-5` ("Read-only: nothing here is a decision yet. Fill the **Call** column...") while §6 at `:135` records the decisions; `README.md:34-36` ("the Gemini CLI is reinstalled with npm, only when npm installed it") against the provider list in the same README (Claude Code, Codex, Antigravity) and `cli-updates-pure.ts:36-51` (`gemini` is still an updatable tool, so it is the README's framing that is stale, not the code); `README.md:47-48` ("the run ends in a report written for the client", see PROD-10); `README.md:54-55` (ticket, PROD-01); `README.md:81-84` documents the macOS first-run workaround and says nothing about Windows (PROD-23); `src/shared/i18n/en/main.ts:269` shows an ops terminal on Antigravity is refused, which the README's Interventions bullet does not say.
- Scenario (reduced): A new colleague planning from the README and the audit would find them out of step with the code.
- Proposed fix: One pass on README (ops bullet: handover report, Claude Code or Codex only; Windows first-run; labs one-liner) and a one-paragraph "decisions taken" banner on `FEATURE_AUDIT.md`. Obsolete plan docs are already known (Already open). Effort: S. Risk: none.
- Confidence: high for the lines cited.
- Outcome: Checked again in #169: what was still listed as out of date turned out to be correct.

### PROD-07 · Dead preload members and renderer paths that cannot run
- Status: Fixed in #171 and #203
- Team / role: Product / PM
- Severity: Nit
- Type: maintenance
- Evidence: `src/preload/index.ts:243` (`assistantSummonToggle`) and `:16` (`notify`, handler at `index.ts:2009`) have no `window.electronAPI.<name>` caller anywhere in `src/renderer` (script described in Coverage; `types.ts` excluded). Unreachable paths: the `SHOW_DETAILS` block (`InterventionStart.tsx:833`), the "open" intervention scope that the start screen no longer offers but main and the report still carry (`InterventionStart.tsx:62-64`, `ops.ts` 'report.anyServer'), `readLastClient`/`writeLastClient` (`:85-98`).
- Scenario (reduced): Maintenance only: dead channels and branches looked live to a reader.
- Proposed fix: Delete the two members and handlers or wire them; remove the dead branches with PROD-01. Effort: S. Risk: low.
- Confidence: medium. The scan is a name match; a destructured or dynamic use would be missed (it found none).

### PROD-08 · One feature, four names
- Status: Fixed in #167
- Team / role: Product / PM
- Severity: Nit
- Type: UX
- Evidence: rail group "Servers" (`sidebar.ts` 'nav.servers') with the sub-view "Operations" (`app.ts:25`), whose screen is titled "Interventions" (`ops.ts:238`), Settings calls it "Ops" (`settings.ts:15`), the built-in mode is "Diagnosis" and the runbook text and code say "despiste" (`ops.ts:280`, `resources/runbooks/diagnosis/RUNBOOK.md:1`).
- Scenario: A newcomer told "run an intervention" looks for it under Servers, Operations, Ops and Interventions.
- Proposed fix: Pick one noun for the sub-view and the screen. Effort: S. Risk: none.
- Confidence: high.

### Role 2: Power-user sysadmin

Walk of one real intervention (estimates from code; "context lost" is what the run does not carry):

| Step | Clicks (est.) | Retyped / context lost | Needs leaving Argos |
|---|---|---|---|
| Trust the key | 1 (native dialog, `ssh-trust.ts:87`) | The fingerprint to compare comes from the admin out of band. Argos does not read `~/.ssh/known_hosts` (`ssh.ts` doc on `getSshTerminalCommand`). | Fingerprint check. |
| Check status | 2 (select host, Test) in Servers; or automatic on the Operations screen (PROD-12) | The probe only says reachable or not. | Version, uptime, disk: not shown anywhere before a run. |
| Start a diagnosis | about 4 (Servers, Operations, server, Start; mode Diagnosis is the default, `InterventionStart.tsx:220`) | **Ticket, client, task cannot be entered** (PROD-01): the problem is typed into the CLI. | Nothing. |
| Read hypotheses | 0-1 (Progress panel; `sessions.ts:54-65`, notes open / confirmed / ruled out `:117-119`) | Notes are written in Portuguese by the runbook (`RUNBOOK.md` "Escreve as notas em português europeu"). | Nothing. |
| Hand over to a runbook | 3 (header button, base or runbook, confirm; `ops.ts:178-190`) | Task is pre-filled from the notes (`handoverTask`); ticket/client would carry but are empty. | Nothing. |
| Approve plan | 1-2 (plan sheet; skip steps optional) | None. | Nothing. |
| Approve calls | 1 per call that asks (`approval.modal.keys`: Allow once / Esc denies, `ops.ts:66`) | Per call, no "allow this rule for the run". Not verified in `ApprovalModal`. | Nothing. |
| Stop / resume | Stop 1; Resume 1 from the history row (`InterventionStart.tsx:442-462`) | A resume is a new run: plan approval and sudo password do not carry over (`ops-types.ts:192-194`). | Nothing. |
| Read the report | 1 (sheet) | The sheet shows the **handover** only (PROD-10). | Nothing. |
| Export the client report | **no path in the UI** (PROD-10) | | An external reporting tool or hand-copying. |

### PROD-09 · A changed host key has no way back inside Argos
- Status: Fixed in #143
- Team / role: Product / Power-user
- Severity: High
- Type: UX
- Evidence: `src/main/ssh-trust.ts:62-82` (a known endpoint whose fingerprint differs shows an error dialog with one button, `buttons: [t('common.close')]`, and `return false`); the only writes to the store are `latest[endpoint] = ...` at `:72` (upgrade of the same key) and `:92` (first trust); there is no removal or replacement function in the file (all exports: `hostFingerprint`, `verifyHostKey`, `isEndpointKeyStored`, `trustedKnownHostsPath`); `ssh:delete` only closes the connection (`index.ts:3157-3164`); no preload member touches trust; the profile import only merges (`profile-transfer-pure.ts:776-785`, local wins). Dialog text `main.ts:47-48`: "Verify the server identity with its administrator before changing trust."
- Scenario: A client re-images a VM, restores a snapshot onto a new host, or reuses an IP. The key changes. Every Argos path (status dot, SFTP, ops run, remote shell, new terminal) now fails; the status check pops the dialog each time, and the terminal path says "The server's host key is not trusted; the terminal was not opened" (`main.ts:163`). The dialog promises a way to "change trust" that exists nowhere in the app. The only fix is deleting the endpoint from `ssh-trust.json` under the user-data folder by hand, which the dialog does not name and no doc mentions. Deleting and re-adding the host does not help, because trust is keyed by endpoint, not by host id (`ssh-trust.ts:56-57` comment).
- Proposed fix: Add a "Forget the stored key" action reachable from that dialog and from the host's detail (show old and new fingerprint, require an explicit confirm, log it), writing through `ssh-trust.ts`. Name the file in the meantime. Effort: M (main function, IPC, one button). Risk: it is a security decision point, so it must stay explicit and never auto-accept.
- Confidence: high on the absence in `ssh-trust.ts`, the preload and the handlers I grepped. Not verified: that nothing in `profile-transfer.ts` removes entries on import (only the merge function shown).

### PROD-10 · The report meant for the client cannot be produced from the app; README says it is
- Status: Fixed in #152 and #169
- Team / role: Product / Power-user
- Severity: Medium
- Type: feature
- Evidence: `src/renderer/src/components/OpsReportSheet.tsx:66-68` (`// Only the handover is shown: the internal and client views were dropped from the sheet (2026-11-03). main still renders them, for the reports a skill reads off disk.` then `const kind: Kind = 'handover'`); the only callers of `opsReport` and `opsSaveReport` in the renderer are in that file (`:100`, `:149`) and pass that constant; `README.md:47-48` ("the run ends in a report written for the client"); main still renders the client report in Portuguese with the sanitiser (`ops-report-pure.ts:359-426`) and `ops:save-report` supports `-cliente.md` (`index.ts:2315-2370`).
- Scenario: Intervention ends. The sysadmin opens the report and gets the internal handover, which by design is not sanitised: "commands and all" (`ops-handover-pure.ts:10`). The Portuguese, sanitised "Relatório Técnico de Intervenção" body is not offered, and nothing in the app writes the `-cliente.md` file that the skill expects. The person either hand-writes it or pastes the internal handover, with host names and commands, into a client document.
- Proposed fix: Put the client view back on the sheet as a second tab with Copy and Save (main already does the work), or say in the README that the client report comes from the skill and from where. Effort: S. Risk: low; the sanitiser is the existing one (its quality is the AppSec/ops team's to review).
- Confidence: high on the UI; not verified: whether an external reporting tool regenerates from the ledger (its description says it reads "the client report that Argos saves", which this code never saves from the UI).

### PROD-11 · A colleague's ledger for a day this machine already has is dropped on import, so the run cannot be seen or resumed
- Status: Fixed in #204
- Team / role: Product / Power-user
- Severity: Medium
- Type: resilience
- Evidence: `src/main/ops-audit.ts:109-118` (`importLedgerDay`: `if (local !== null) return local === text ? 'same' : 'conflict'`, never merging); `profile-transfer.ts:956` (a conflict only adds a skip line, `main.ts:324`: "This machine already has an ops ledger for {date}, so the imported one was not added."); `index.ts:2623` (resume of a run not in the ledger: `resumeRunUnknown`).
- Scenario (reduced): A colleague's ledger for a day this machine already had was skipped on import, so the run could not be seen or resumed.
- Proposed fix: Import a conflicting day as `imported/<date>-<origin>.jsonl` (or by sha) so both survive and each keeps its own chain; `readDay` already merges the imported and the local file for a date (`ops-audit.ts:218-225`). Effort: M. Risk: the chain verification and manifest key (`IMPORT_MANIFEST`) are keyed by date today.
- Confidence: high on the code path; medium on how often it bites (it needs two people on the same UTC day). Not verified: what the Import dialog says about the skip.

### PROD-12 · Opening Operations logs in to every saved client server, with no cap
- Status: Fixed in #150
- Team / role: Product / Power-user
- Severity: Medium
- Type: resilience
- Evidence: `src/renderer/src/views/InterventionStart.tsx:282-291` (`for (const h of list) { window.electronAPI.sshTest(h.id) ...`, all at once, on mount); `ssh.ts:1000-1022` (`testConnection` connects and authenticates, reporting `ready` only after auth, with a 20 s timeout); `ssh.ts:649-651` (the host verifier runs on every check, which shows the native trust dialog for an unknown key); `ops-session.ts:291-292` ("Once, no retry: on a client VPN a retry loop is a lockout waiting to happen").
- Scenario: A team member with 30 saved servers across clients clicks Operations to start one diagnosis. Argos opens 30 SSH logins in parallel: 30 entries in the clients' auth logs, a failed login on every host whose password was rotated (and on hosts behind a client lockout policy, a counted failure each visit), and one trust dialog per host never trusted before, all stacked. The same happens on every remount of the view.
- Proposed fix: Probe only the hosts on screen, a few at a time, cache the result for a few minutes, and use a TCP connect for the dot instead of an authenticated login. Effort: S-M. Risk: a TCP dot says less than a login; keep the full test on the detail column.
- Confidence: high on the fan-out and the authentication. Not verified: the number of dialogs a first run raises (depends on the dialog's own queue, only same-endpoint requests are deduplicated, `ssh-trust.ts:85`).

### PROD-13 · Quit, and the "update ready" notification, end every live intervention and chat without a question
- Status: Fixed in #142
- Team / role: Product / Power-user
- Severity: Medium
- Type: resilience
- Evidence: `src/main/index.ts:922-925` (tray `onQuit` sets `isQuitting` and `app.quit()`); `:1018-1029` (`before-quit` runs `killAllTerminals()`, `opsExecutor?.abortAll('app quit')`, `endAllTerminalOps('app quit')`); `src/main/updater.ts:116` (`n.on('click', () => quitAndInstall())` on the "Update ready" notification), `:17` (`autoInstallOnAppQuit`), `:175-181` (`quitAndInstall` forces quit and relaunch); `TitleBar.tsx:146` (the title bar's "Restart to update" calls the same).
- Scenario: Mid-intervention, with an approved plan and a change half applied, an OS notification arrives ("Argos 3.x will install on next restart") and one click on it, or on the title bar, or Quit in the tray, closes the CLI and aborts the run with no confirmation. The ledger records the abort; the server may be left mid-change. The same happens to every CLI chat. Close-to-tray does not do this; these paths do.
- Proposed fix: In the quit path, if any ops run or busy chat is live, show a confirm naming them; make the notification click open Settings, not install. Effort: S. Risk: low.
- Confidence: high on the paths; medium that no guard exists elsewhere (I grepped `showMessageBox` in `index.ts` and found none around quit).

### PROD-14 · The client report says the work ran "in the agreed window" for any change, and Argos holds no window
- Status: Fixed in #152
- Team / role: Product / Power-user
- Severity: Medium
- Type: feature
- Evidence: `src/main/ops-report-pure.ts:411-414` (`const mutated = ...; const motive = mutated ? 'Intervenção planeada, executada na janela acordada com a entidade.' : 'Diagnóstico e verificação do estado do serviço, sem alterações à configuração.'`); `docs/OPS_AGENT_PLAN.md:19` (interventions run "inside an agreed intervention window"); no start, end or window field in `run.start` (`ops-types.ts:172-200`) and nothing in the gate checks the clock (grep for `window` in `ops-gate-pure.ts`/`ops-session.ts` finds no schedule logic; not read in full).
- Scenario: An emergency restart at 14:00, outside any agreed window. The client report, if used, states it was planned and in the agreed window. Conversely a failed mutating call that the report counts as `attempted` still reads as a planned intervention.
- Proposed fix: Do not assert it. Add an optional "window" (start, end) to the intervention and have the motive line say what the data says ("executada entre X e Y") or stay neutral; the same field is the basis for a guard that warns before an approved mutating call outside the window (Opportunities). Effort: S for the wording, M for the guard. Risk: wording change touches a client-facing template; confirm with the maintainer.
- Confidence: high on the string; medium on the absence of a window guard (not read in full).

### PROD-15 · Running a command the agent may not run means leaving the run to open the server yourself
- Status: Fixed in #225
- Team / role: Product / Power-user
- Severity: Medium
- Type: UX
- Evidence: `README.md:52-54` ("a command the agent may not run is handed to you to run in your own session and paste back"); `src/shared/i18n/en/sessions.ts:121-132` (card: "For you to run", Copy, "Paste the output here", Send output); `src/renderer/src/views/OpsWorkspace.tsx` had no session or terminal for the host.
- Scenario (reduced): To run a command the policy refuses, the operator copied it, left the run, opened the host's session in Servers, ran it and came back to paste the output: about eight steps.
- Proposed fix: A "Run in a terminal" button on the card that opens the host's session beside the run. Effort: M. Risk: reuse of `RemoteTerminal` needs the same trust and secret flows.
- Confidence: medium.

### PROD-17 · Operator feedback on connection loss mid-run
- Severity: Low
- Status: Partly fixed in #204
- Summary: The operator is now told when a server stops answering; part of the feedback is still missing.

### PROD-18 · The audit trail cannot say who ran an intervention, and exists only on one laptop
- Status: Fixed in #204
- Team / role: Product / Power-user
- Severity: Low
- Type: feature
- Evidence: `ops-types.ts:172-200` (`run.start` fields: no operator, no machine, no Argos version; `account` is the AI account, `ops-session.ts:197`); `ops-syslog-pure.ts:4` ("the ledger on the operator's machine is the only record") and `index.ts:2169-2175` (`opsOperator()` is the OS user name, written to the server's syslog and to nothing in the ledger).
- Scenario (reduced): The audit trail did not say who ran an intervention.
- Proposed fix: Record operator and Argos version in `run.start` (additive field). Effort: S. Risk: the hash chain format gains a field; older lines parse as before.
- Confidence: high.

### PROD-19 · A wrong sudo password is re-asked with the same words
- Status: Fixed in #204
- Team / role: Product / Power-user
- Severity: Low
- Type: UX
- Evidence: `src/main/ops-tools.ts:345-346` ("Refused again: the password is wrong ..., so the next sudo asks anew" and `ctx.sudoPasswords.delete(...)`); `ops.ts:77-79` (title "sudo password for {host}", help "Kept in memory only for this run"); `index.ts:2973-2994` (`requestOpsSecret` carries only the host and a prompt).
- Scenario (reduced): A mistyped sudo password was asked for again in the same words.
- Proposed fix: Pass `retry: true` and show "The last password was refused"; stop asking after two refusals. Effort: S. Risk: none.
- Confidence: medium. The prompt text in the renderer may differ from `ops.ts`; I read the main side.

### Role 3: New team member

Errors for the common failures, judged (what happened / in the user's words / what next):

| Failure | What the user sees | Verdict |
|---|---|---|
| Login expired | Usage: "No valid Claude Code token for this login. It refreshes the next time Claude runs here or in the CLI; then Refresh." (`usage.ts:61`). In a chat: the CLI's own prompt. | Good where Argos speaks. |
| SSH auth failed | The ssh2 message, unchanged, under "Could not connect" (`ssh.ts:1020`, `RemoteView.tsx:881`), except the two cases where a secret was never saved (`main.ts:164-165`, good). | Raw. PROD-20. |
| Host key changed | Dialog, one button Close (`main.ts:45-48`). | Says what; "before changing trust" has no action. PROD-09. |
| VPN down | At an ops start: "{host} is unreachable. Is the VPN connected? {error}" (`runbook.ts:72`). With the gateway VPN (labs): precise, with a retry button (`main.ts:256-263`). In the Servers probe: the raw error only. | Best message in the app, at one entry point only. |
| WSL distro stopped | "Distro did not respond" / "Timed out after {s}s" (`main.ts:277,288`); a stopped distro is started by connecting (`RemoteView.tsx:440-442`). | Terse but rare to see. |
| Policy refusal | Chips on the call row: "not in runbook", "sudo rule missing", "script not pinned", "bad script args", "not a simple command" (`ops.ts:121-130`). | Says what in the gate's words; nothing about what to do (run it yourself via "For you to run"). |
| Update failed | Status "Update check failed." with the raw error only in a tooltip (`SettingsVersionBar.tsx:197-198`); `updater.ts:121-123` stores `err.message`. | Raw and hidden. Low. |
| English-only strings from main | `sftp.ts:160,481,515,523` ("Host not found", "Invalid remote path", "Could not stat file"); `provider-accounts.ts:177` ("Gemini accounts cannot be created ..."); `index.ts:3348` ("Unknown agent CLI"); `index.ts:3223-3296` ("not allowed", "bad request"). The rest of `main.ts` is translated. | Few, mostly unreachable paths. |
| Raw `e.message` shown | `SftpBrowser.tsx:130,160,182,255,271` (SFTP errors), `RemoteView.tsx:425` (key generation), `OpsWorkspace.tsx:178,234` (runbook and session start errors), `ChatTerminal` save error `chat.ts:31` ("({error})"). | Acceptable when the underlying error is the useful part; no next step. |

### PROD-20 · SSH connection failures reach the screen as ssh2's raw text, with no VPN or credential hint
- Status: Fixed in #163
- Team / role: Product / New member
- Severity: Medium
- Type: UX
- Evidence: `src/main/ssh.ts:1020` (`conn.on('error', (e) => done({ ok: false, message: explainCheckFailure(host, e.message) }))`); `ssh.ts:858-864` (`explainCheckFailure` rewrites only "password never saved" and "key needs passphrase", otherwise `return message`); `RemoteView.tsx:881` (`reason: p.conn.message` under the title `remote.col.failConnect` "Could not connect").
- Scenario: A new colleague adds a server before connecting the client VPN. The Servers detail column says "Could not connect" and a reason such as a socket timeout or "Timed out while waiting for handshake"; with a wrong password, "All configured authentication methods failed". Neither says "wrong username or password" or "is the VPN up". The VPN hint exists only when an ops run starts (`runbook.ts:72`).
- Proposed fix: Map the four common ssh2 outcomes (timeout, refused, host not found, auth failed) to a sentence and a next step, reuse the VPN hint, keep the raw text under "Details". Effort: S. Risk: none.
- Confidence: medium. The exact ssh2 strings come from how the library is known to behave, not from a file in this repo; the passthrough itself is verified.

### PROD-21 · No CLI installed: the app says "exited", onboarding never says "install", and a Codex-only user cannot finish onboarding normally
- Status: Fixed in #163
- Team / role: Product / New member
- Severity: Medium
- Type: UX
- Evidence: `terminal.ts:1119` (for codex and claude the shell "will print its own 'not recognized'/'command not found' error, which is visible and good enough"); `chat.ts:14` (`'{provider} exited.'`); `onboarding.ts:12` (`'Run \`claude\` once and log in, then click Re-check.'`); `OnboardingModal.tsx:52` (`ready` is true only with a detected Claude Code login or an API key) and the primary button is disabled until then (`:131`, label "Connect to continue"); `README.md:86-90` is the only place that says the CLIs must be installed and where from. Agy shows what a good version looks like (`accounts.ts:27`, `terminal-ops-pure.ts`).
- Scenario (reduced): On a machine with no CLI installed the app showed an exit message instead of saying to install it, and a Codex-only user could not finish onboarding normally.
- Proposed fix: Detect the CLI binary in onboarding (the resolver exists, `resolveClaudeBin`), show "Claude Code is not installed" with the install command and a link, accept Codex or Antigravity as ready, and make the terminal's exit message say "not installed?" when the first output matches. Effort: M. Risk: low.
- Confidence: high on the strings and conditions; not verified: what the Home start box does when no project exists (`home.ts:50` "New project").
- Outcome: Checked again in #163: the Codex-only case was already handled.

### PROD-23 · The Windows installer is unsigned and the README only warns about macOS
- Status: Fixed in #137
- Team / role: Product / New member
- Severity: Low
- Type: UX
- Evidence: `package.json:72-84` (`win` target `nsis`, no signing keys; `nsis` one-click, per-user); `.github/workflows/release.yml:7` (comments the macOS ad-hoc signing only; no Windows certificate found by grep); `README.md:81-84` (Gatekeeper workaround, nothing on SmartScreen).
- Scenario: A colleague downloads `Argos-Setup-x.y.z.exe`, gets "Windows protected your PC", and has no instruction. On a managed workstation SmartScreen or Defender policy may block it outright.
- Proposed fix: Two sentences in the README for "More info, Run anyway", or sign the build. Effort: S (docs). Risk: none.
- Confidence: medium. I did not find a signing step in the workflow, but only grepped it.

### PROD-24 · Onboarding says the API key is "stored encrypted in your OS keychain"; without OS encryption it is stored in plain text
- Status: Fixed in #144
- Team / role: Product / New member
- Severity: Low
- Type: security
- Evidence: `src/shared/i18n/en/onboarding.ts:15` ("Stored encrypted in your OS keychain."); `src/main/auth.ts:42-47` (`if (safeStorage.isEncryptionAvailable()) ... else { // Fallback: store plain ... Buffer.from(\`plain:${key}\`) }`). SSH hosts got a notice for the same condition (`ssh:secret-storage`, `OPEN_ITEMS_PLAN.md` §3); the API key did not.
- Scenario: A Linux user with no keyring types an API key into a wizard that promised encryption.
- Proposed fix: Reuse the secret-storage state to show the same one-line warning, or refuse to save. Effort: S. Risk: none.
- Confidence: high. AppSec may report the storage itself; this is the claim that does not match the code.

## Checked and found sound

- Labs, developer mode and the switches are kept pure and tested: `src/main/labs-pure.ts:25-33`; main refuses labs-only actions regardless of the UI (`index.ts:3224-3302`).
- Unreachable server at an ops start is detected once, with no retry loop, before anything is logged: `ops-session.ts:291-306`, message `runbook.ts:72` ("Is the VPN connected?").
- A mid-run connection failure is classified and the model is told to stop and not retry: `ops-run-pure.ts:566-578`.
- Ops prompts survive a renderer reload: `index.ts:3108-3115` (`ops:pending`), and an operator ask or secret is not sent to the toast window (`index.ts:2968`, "Main window only").
- The client report's sanitiser replaces host names and addresses by roles, then executable words and paths, with sentinels so passes cannot match inside placeholders: `ops-report-pure.ts:260-315`; report and handover saves create new files only (`flag: 'wx'`, `index.ts:2366`) and Argos never writes under a runbook folder.
- Resume is gated with tooltips that say why it is disabled (no runbook, host deleted, host unreachable): `InterventionStart.tsx:442-450`.
- The handover dialog starts the new run before ending the diagnosis, so a refusal leaves the diagnosis running: `OpsWorkspace.tsx` (handover callback comment at `:278-284`).
- Keepalive prevents a silent half-open session through a VPN gateway: `ssh.ts:638-639`.
- Host-key mismatch refuses and does not fall back to ask: `ssh-trust.ts:79-82` (the defect is the missing remedy, PROD-09).
- Empty states with a next step: Operations with no hosts (`ops.ts:224`), Projects (`projects.ts:7`), Usage (`usage.ts:10`), Sprints (`sprints.ts:61-62`), MCP (`mcp.ts:9`), Servers (`remote.ts:188`), Home when idle (`home.ts:48`).
- Login-expired text in Usage tells the user what refreshes it: `usage.ts:61`.
- Every renderer file I grepped has no hard-coded English JSX text or `aria-label`/`title`/`placeholder` literal (regex scan over `src/renderer/src/**/*.tsx`, excluding the changelog).
- The macOS first-run workaround is documented: `README.md:81-84`.

## Area score

_Scores are as given at the reviewed commit; the weaknesses named here have since been fixed unless the findings above say otherwise._

- **PM: 3 / 5.** The 2.0.0 cleanup held and the labs flags are disciplined and tested, but three recorded decisions (hidden ticket fields, dropped client view, Alpha gating of core remote tools) left README, copy and dead code behind, and the changelog lags the tree.
- **Power-user sysadmin: 3 / 5.** The gate, ledger, handover and resume are strong and honest, but a re-keyed server is a lockout (PROD-09), the client report is not reachable (PROD-10), a colleague's same-day ledger is dropped (PROD-11), and opening Operations touches every client server (PROD-12).
- **New team member: 2.5 / 5.** Good empty states and the best error messages are in the ops path, but a clean machine gets a raw shell error, an onboarding that never mentions interventions, a wizard a Codex-only user cannot finish, and SSH failures in ssh2's words.

## Opportunities

1. **Trust management for host keys** (S-M). A "Forget / replace key" action with old and new fingerprints, reachable from the mismatch dialog and the host detail. Depends on a removal function in `ssh-trust.ts` and one IPC. Fixes PROD-09 and is the first thing a rebuilt client server needs.
2. **Client report on the report sheet** (S). Second tab with Copy and Save for the sanitised Portuguese report, plus the warnings list that `clientReportWarnings` already makes. Depends on the maintainer reversing the 2026-11-03 sheet decision; main is ready (`ops:report`, `ops:save-report`).
3. **Maintenance window on the intervention** (M). Start and end on `run.start`; the gate or the approval modal warns before a mutating call outside it; the client report's motive line reads from it instead of asserting. Depends on a `run.start` field and a clock check in the approval path; makes the "agreed window" claim true (`OPS_AGENT_PLAN.md:19`).
4. **Run the server's command beside the run** (M). "Run in a terminal" on the "For you to run" card opens the host session in a drawer with "Send selection". Depends on reusing `RemoteTerminal` and the trust and secret flows. Removes the eight-step round trip of PROD-15.
5. **Merge, not drop, a colleague's ledger day, and record the operator** (M). Import a conflicting day under `imported/` with its origin, add operator and Argos version to `run.start`. Depends on the manifest keying in `ops-audit.ts`. This is what makes a shift handover work.
6. **Fleet view on the Operations screen** (M-L). One row per client and server with last intervention, uptime, disk and platform version from a cached, read-only `snapshot.sh` run through the gate, with a concurrency cap, replacing the blind login-everywhere probe. Depends on PROD-12's cap and a gated non-AI exec path; "bulk status across servers" is absent today beyond the reachable dot.
7. **Graduate groups, gateway and PROD pill out of the Alpha menu** (M). Per-client grouping exists today (`remote.ts:111`); the team cannot find it. Depends on deciding the labs exit and on the 3.9.0 forms being tested with labs off.
8. **Guard on quit and on "update ready"** (S). Confirm when an ops run or a busy chat is live; make the notification open Settings. Depends only on the live-runs list the tray already has. Removes PROD-13.
9. **One plan-limit line per account on Home** (S). The people with Work and Personal logins plus Codex see one account's window on Home (`home.ts` 'plan.usage', one account; not verified in `HomeView`) and must open Usage for the rest. Depends on the plan-usage cache that Usage and the sidebar already read.

## Questions for the maintainer

Answered on 2026-12-04; the decisions are in section 6 of `docs/REVIEW_2026-12.md`.
