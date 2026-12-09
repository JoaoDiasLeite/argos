# Release 3.16.0: manual checks

Status: a checklist of what the pull requests of 3.16.0 (#133, #135 to #185) say still needs a hand check. None of it has been verified in real use. Tests and the typecheck passed on each pull request; this list covers what only a real server, an installed build or a real machine can confirm.

Each box gives the action, the expected result and the pull request. Sections run from the highest risk (client servers, data loss) to the lowest. Within a section the riskiest item comes first.

## 1. Interventions on a real server

- [ ] Start a real intervention and a diagnosis. Expected: the intervention tools are still offered to the model with the Claude Code launch using `--tools Read`, and both runs execute a script end to end. A Claude Code that does not list `--tools` in its help is refused with a sentence, not started (#138).
- [ ] Close the last Remote Session tab of a server while an intervention runs a command on it. Expected: the command finishes, and the connection ends only when the run ends (#141).
- [ ] Quit with an intervention running, through each path: tray, window close, install now. Expected: each asks first with staying as the default, and a confirmed quit ends the run first (abort, run.end, upload sweep, five seconds at most) (#142, #176, #177).
- [ ] Click the "update ready" notification while an intervention runs. Expected: it only opens Settings and does not quit (#142).
- [ ] Kill the app mid-run, then start it again. Expected: the run is closed in the ledger as interrupted (#142).
- [ ] Kill the app while a command runs, then verify the ledger. Expected: verify reports an interrupted write for that day, not a broken chain, and the day carries on (#149).
- [ ] Quit with a run live and confirm. Expected: the client report write is not awaited, so check whether the report file is left in the reports folder (#152).
- [ ] On a Rocky or CentOS server, compare `ls -Z` of a file before and after an intervention writes it. Expected: same label, owner and mode (#151).
- [ ] Press Stop during a large write over SFTP. Expected: the write ends and the Remote Session tab keeps working (#151).
- [ ] On a server whose SFTP is not OpenSSH, create a new file. Expected: it is created (#151).
- [ ] Run a command with a password argument, then read `journalctl -t argos` on the server. Expected: the line shows `***` and a `cmd_hash`, and the same hash is in the ledger's `call.decided` (#160, #183).
- [ ] Request a reveal and approve it in a real intervention, end to end. Expected: the approval says allowing shows real client data to the model, the toast offers no Allow for it, and `call.decided` carries `reveal: true` (#170).
- [ ] Run `pg-query.sh`, `env-get.sh` and `pg-health.sh` against a real PostgreSQL. Expected: client data is masked by default, the real `psql` output and error formats are handled, the masking regex matches real output, and `env` is on the remote PATH (#170).
- [ ] Run a command that needs `sudo` on Rocky and CentOS. Expected: a refusal with nothing else in the output still leads to the password prompt. A login file that prints on remote commands turns the prompt off there and shows the "may already have run, do not retry" note instead (#183).
- [ ] Close a real intervention that changed something. Expected: `<date>-<runId>-cliente.md` appears in the reports folder and converts as before (#152).
- [ ] Close a diagnosis. Expected: no client report file (#152).
- [ ] Open an approval of each kind: modal, plan review sheet, toast, activity column. Expected: Allow is disabled for the first 400 ms and then arms; the disabled look is right; focus returns to the plan sheet's approve button once armed; refusing is never delayed (#157).
- [ ] Open Interventions with several saved servers. Expected: no login reaches any of them until one is chosen or Check is pressed (#150).
- [ ] Run an intervention long enough to pass 4000 events. Expected: the list trims in one step and nothing visible is lost (#165).

## 2. SSH and servers

- [ ] Connect to a server whose key really changed. Expected: the dialog shows the trusted and the presented fingerprint side by side, refuses by default, and replacing the key lets the attempt go on (#143).
- [ ] Forget a trusted key in the SSH keys screen, then connect. Expected: it asks as a first connection (#143).
- [ ] Open an SSH terminal to a server that does not answer. Expected: the key check before it adds a wait of up to 20 s, then the terminal reports the failure (#143).
- [ ] Open an SSH terminal to a saved server with Windows OpenSSH. Expected: it connects (the generated known_hosts path has spaces and is now also the global file) (#139).
- [ ] Connect to a server reached through a gateway and one reached through a VPN. Expected: both connect, and each connection ends when nothing uses it (#141).
- [ ] Open a tunnel on a server behind a gateway or a VPN. Expected: it opens (#173).
- [ ] Save a tunnel with auto start, then connect to its server. Expected: the tunnel opens on connect, for everyone, without the experimental switch (#173).
- [ ] With the experimental switch off, start a tunnel on a server with no saved secret. Expected: it fails with the error shown, and there is no "bring the VPN up and retry" (#173).
- [ ] Move a server between groups so its route changes, on real servers. Expected: the move says when it starts or stops connecting through a gateway, and the server connects by its new route (#172).
- [ ] View the grouped server list and the PROD pill, with the experimental switch on and off. Expected: both show in either state (#172).
- [ ] Read the container stats after each listing. Expected: CPU and memory show for everyone, without the switch (#174).
- [ ] Open container logs on a server where `sudo` asks for a password, with the switch off. Expected: logs fail cleanly, since there is no Send password (#174).
- [ ] Trigger each common SSH failure: refused, server not found, timeout, unreachable, reset, authentication failed, unreadable key or wrong passphrase, no common algorithm. Expected: each gets its sentence and next step with the raw text as detail, and the exact ssh2 error strings are recognised (#163).
- [ ] Answer SSH secret prompts (password, passphrase). Expected: they appear and are accepted as before the main split (#176).

## 3. Installed build

- [ ] Install the build and open it. Expected: it opens and updates itself with the electron fuses set (Node options variable and CLI inspect arguments off, only load from asar on, `runAsNode` on) (#182).
- [ ] Run an intervention through the relay in an installed build. Expected: the relay (`ELECTRON_RUN_AS_NODE=1` with the asar's `ops-relay.js`) starts and the run works (#182, #177).
- [ ] Run an intervention through `--ops-mcp`. Expected: it works, and no IPC handlers are registered in that mode (#177).
- [ ] Receive a real notification hook, relay and show modes. Expected: the notification appears and the process exits cleanly (#177, #176).
- [ ] Start a second instance with `--toggle`. Expected: it toggles the running window and exits (#176).
- [ ] Use every way out: tray Quit, close with the tray, close without the tray, install an update, the relaunch after a profile import, and a system shutdown. Expected: each behaves as before the split, and shutdown ends runs without asking (#176, #142).
- [ ] Use the companion and assistant shortcuts, voice, and watch the terminal's busy state. Expected: all work as before the split (#177).

## 4. Chats and the app window

- [ ] Delete a running or waiting chat, with the mouse and with the keyboard. Expected: an in-row confirmation ("Keep" / "Stop and delete") appears, Escape cancels, focus lands sensibly afterwards, and idle chats are deleted at once (#166).
- [ ] Walk the chat list with the keyboard across collapsed groups, "show more" and search results. Expected: Arrow, Home, End move, Enter opens, F2 renames, Delete deletes, and there is a single tab stop (#166).
- [ ] Read a chat row with a screen reader. Expected: name, state (running, waiting for approval, stopped, unread) and unread are read (#166).
- [ ] Drag a chat row into split view. Expected: it still works (#166, #181).
- [ ] Start with real chats and accounts, then switch accounts and providers. Expected: everything loads and switches as before (#179).
- [ ] Pop a chat out, close it, delete it, and pop it back. Expected: each works with no stale window (#179, #181).
- [ ] Let approvals arrive and use keyboard shortcuts and the collapsed chat list. Expected: all work as before (#179).
- [ ] Use a Codex and an Antigravity chat after a busy terminal. Expected: the thread links to its conversation (#179).
- [ ] Change font size, density and language with chats open. Expected: the open chats follow (#181).
- [ ] Drag a chat into the panes. Expected: it lands in the pane (#181).
- [ ] Click the Chat button on the rail. Expected: the list shows and hides (#181).
- [ ] Click tray, overlay and notification entries, and the assistant cards. Expected: each opens its target (#181).
- [ ] On a machine without agy, start the first Antigravity chat. Expected: a dialog shows the exact command and where it downloads from, with not installing as the default. Refusing shows the hint, agreeing installs and is remembered (#145).
- [ ] On Windows, start a local chat of each CLI, a WSL chat, a login window, the container list and a CLI update. Expected: all still start, now resolved by absolute path (#146).
- [ ] Launch Antigravity (agy was not installed where #146 was written). Expected: it starts (#146).
- [ ] Open a chat where `claude` or `codex` is absent, on Windows, WSL and over SSH. Expected: the terminal names the CLI and the command that installs it, and for Antigravity points to Accounts. Check the shell's real first output in each case (#163).
- [ ] Read onboarding without Claude Code installed. Expected: it says to install Claude Code first, with the command, then sign in and check again (#163).
- [ ] Read "Servers" and "Intervenções" on the tab and the page, in both languages. Expected: one term per thing, no retired term (#167).
- [ ] Read the cost sentences in pt-PT. Expected: "US$" reads well inside them (#167).
- [ ] Check dollars, compact counts and byte sizes in Usage, the session peek, the assistant views, the profile export, the SFTP browser and the file editor, in both languages. Expected: they follow the app's language (#167).

## 5. Profile export and import

- [ ] Make a real team export and import it on a profile whose servers have saved logins. Expected: the logins are still there, and a new server arrives with an empty login (#164).
- [ ] Open the export and import sheets. Expected: they read and look right (who the file is for, nothing ticked, the counted refusals) (#164).
- [ ] Export with and without a passphrase, and import each file back. Expected: the ledger arrives only from the one with a passphrase, and the sheet says so when it is left out (#148).
- [ ] Import a `.argos` file exported before the import changes. Expected: servers, chats and settings arrive, and the preview lists every folder the file carries (#147).

## 6. Planner, usage, WSL, performance

- [ ] Run a real Sprint backfill against the forge. Expected: issues and merge requests are listed and opened (#140).
- [ ] Damage a sprint file, a planner week file, and `~/.claude.json` (on a copy), and open Sprints, Planner week and the MCP view. Expected: each shows its error with Retry, the board shows a banner naming the skipped files, saving is disabled over a damaged week, and adding or removing an MCP server over a damaged file is refused. Check the look of the strips and banners (#162).
- [ ] Run a command with heavy output (a large `cat`, a build log) in a terminal. Expected: the terminal stays responsive and nothing is lost or duplicated (#165).
- [ ] Type in a terminal with the 12 ms output hold. Expected: typing feels normal (#165).
- [ ] Reattach to a terminal while it is printing. Expected: no duplicated tail (#165).
- [ ] With a WSL distro stopped and Argos open, wait. Expected: the distro stays stopped (#158).
- [ ] Run chats inside a started distro. Expected: they still show as live (#158).
- [ ] On a non-English Windows, list running distros. Expected: they show as running (#158).
- [ ] Open Usage with a large transcript set. Expected: the stored report shows at once with its time, and only the refresh button starts a sweep (#156).
- [ ] Open many chats, including transcripts inside a stopped WSL distro, and watch sync. Expected: unread marks and names behave as before, with no repeated parsing (#161).
- [ ] Open Home with the app running while tests run in several chats. Expected: no console windows appear, the list refreshes about once a minute, and a row keeps its last answer while the new one is read (#133).

## 7. Linux

- [ ] After a first start, list the secret files and their folders. Expected: files 0600, folders 0700 (#144).
- [ ] Start with no keyring. Expected: onboarding and Settings say the store is not encrypted and name the keyring to install (#144).
- [ ] With nvm installed, start Argos from the desktop launcher and open a chat of each CLI. Expected: each CLI is found (#153).
- [ ] Repeat from an autostart entry and from the AppImage. Expected: the same (#153).
- [ ] Repeat with fish as the login shell. Expected: the same (#153).
- [ ] Start with a slow rc file. Expected: startup waits at most 4 s for the environment read, which is not retried (#153).

## 8. macOS

- [ ] After a first start, list the secret files and their folders. Expected: files 0600, folders 0700 (#144).
- [ ] Open the macOS build. Expected: it opens with fuses flipped before the ad-hoc signature (not built where #182 was written) (#182).
- [ ] Quit with Cmd+Q while an intervention runs or a chat works. Expected: it asks first (#142).

## 9. Release pipeline

- [ ] Push the next real tag. Expected: this is the first run of the gate, which refuses a tag whose commit is not an ancestor of main, that does not match `package.json`, or whose commit lacks a passing typecheck, test and build (waiting for a run in progress) (#137).
- [ ] After that tag, look at the release. Expected: it is a draft the updater cannot see until it is published by hand (step 5 of the release process) (#137).
- [ ] Read the README. Expected: it says the Windows installer is not code-signed (#137).
- [ ] Read the first `test-linux` run. Expected: the suite runs on Linux for the first time, with the Europe/Lisbon time zone pinned (#154).

## Known limits, not checks

What the pull requests declare as not covered.

- Command output is recorded as it came: a verbose client can echo a header. A written file's content is kept as is, and older ledger days are not rewritten (#160).
- Logs (`tail`, `grep`, `journalctl`, container logs, file reads) still reach the model unmasked. Process command lines, the Redis slow log and what the operator pastes are not masked. A masked query can still be used to infer values through counts and plan estimates (#170).
- Masking and the operator-request check do not read inline interpreter code or script contents. Some harmless lines are refused, such as an unknown wrapper or a command word that is an expansion. A quoted password with spaces in free text is masked up to the first space (#183).
- The injection eval is deterministic and calls no model, so it does not show whether a real model obeys injected text. One of its `todo` cases is still open after #183 (#180).
- Gemini and Codex have no per-tool gate in the backfill, and the WSL run still loads the distro's own settings and servers (#140).
- An existing remote file written in place can still be left empty or incomplete if the link drops mid-write. The editor takes no backup and tells the user to save again (#151).
- The ledger detects accidents, not a rewrite by whoever owns the folder (#149).
- A reveal is refused for any script whose policy entry does not declare `"reveal": true` (#170).
- The IPC contract test does not cover payload shapes, return types, or whether main really sends each event (#178).
- Terminal output is not routed only to the window that shows the terminal: every window still receives every terminal's output (#165).
- Contrast: the accent as small body text stays at 3:1, input and toggle borders are not raised, and about twelve components still use `var(--bg-0)` on accent fills instead of `--on-accent` (#159).
- Sidebar and server panes are not memoised. Known defects seen during the App split (stale callbacks in the command palette, missing translation dependencies on Home, a fixed English label) are left for their own pull requests (#181, #179).
- The chat sync still reads each transcript in full, and an active chat is read in full on each change (#161).
- `mcp.ts`, `cli-updates.ts`, `tags-sweep.ts` and the profile transfer still list WSL distros in the waking way (#158).
- Onboarding does not detect whether a CLI is installed, and a Codex-only user cannot finish onboarding without skipping (#163).
- Team export choices taken on the cautious side: a server that logs in through a credential arrives with no user, notes, tunnels, VPNs, sprints and the planner stay out, and ticked chats travel unencrypted. A build that knows only versions 2 and 3 refuses team files, as intended (#164).
- Version 3 personal exports are refused by older builds (#148).
- `approval.modal.verbRemoteRun` keeps "remote run", old changelog entries keep their wording, and percentages and the container stats line are unchanged (#167).
- Home's uncommitted-work list refreshes once a minute, and Usage no longer refreshes by itself on a report over a minute old (#133, #156).
- The assistant's `week_plan` tool and the planner card now fail on a damaged week instead of treating it as new (#162).
- Asar integrity validation, cookie encryption and the file protocol fuse were left as they were (#182).
- The `test-linux` job is not a required check yet (#154).
- The launch lines typed into the user's shells are unchanged by the absolute-path change (#146).
- With the experimental switch off, credentials, gateways, VPNs, favourites, tags and notes stay hidden, and main refuses VPN up and down, Send password and Elevate (#172, #173, #174).
