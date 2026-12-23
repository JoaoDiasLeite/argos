# Release 3.16.0: manual checks

Status: a checklist of what the pull requests of 3.16.0 (#133, #135 to #228) say still needs a hand check. None of it has been verified in real use. Tests and the typecheck passed on each pull request; this list covers what only a real server, an installed build or a real machine can confirm.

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
- [ ] Run `tail`, `journalctl`, `ps -ef` and `redis-cli slowlog get` on a real server. Expected: what reaches the model is masked and still legible (#204).
- [ ] Run `pg-query.sh` with `EXPLAIN`, in text and in `FORMAT json`. Expected: estimates show as bands and costs are hidden, and the masking runs on the server's `awk` (#204).
- [ ] Run a command that needs `sudo` on Rocky and CentOS. Expected: a refusal with nothing else in the output still leads to the password prompt. A login file that prints on remote commands turns the prompt off there and shows the "may already have run, do not retry" note instead (#183).
- [ ] Close a real intervention that changed something. Expected: `<date>-<runId>-cliente.md` appears in the reports folder and converts as before (#152).
- [ ] Close a diagnosis. Expected: no client report file (#152).
- [ ] Open an approval of each kind: modal, plan review sheet, toast, activity column. Expected: Allow is disabled for the first 400 ms and then arms; the disabled look is right; focus returns to the plan sheet's approve button once armed; refusing is never delayed (#157).
- [ ] Open Interventions with several saved servers. Expected: no login reaches any of them until one is chosen or Check is pressed (#150).
- [ ] Run an intervention long enough to pass 4000 events. Expected: the list trims in one step and nothing visible is lost (#165).
- [ ] Cut the VPN in the middle of an intervention. Expected: one system notification appears, once (#204).
- [ ] Give a wrong sudo password. Expected: the second prompt says the password was refused, and the third time Argos does not ask (#204).
- [ ] Open the "?" explanation of a command with Codex or Antigravity as the default provider. Expected: it runs on Claude Code or explains why it cannot (#204).
- [ ] Open the internal report of an intervention. Expected: it shows "Run by" (#204).
- [ ] Let the toast ask for an approval of an intervention while the app is minimised, then focus the main window. Expected: the toast approves while the app is minimised and no longer accepts once the main window is focused (#203).
- [ ] Press Stop on an intervention. Expected: the first click arms it and it disarms by itself (#194).
- [ ] With the experimental features on, in an intervention locked to a server, make the agent hand you a command. Expected: the card shows "Run on the server"; with them off, the card is unchanged (#225).
- [ ] Click "Run on the server". Expected: a column opens with the command typed on the line, and nothing runs before Enter (#225).
- [ ] On a server with a login banner, run it. Expected: the command appears once, at the prompt. On a server that drops into a login menu, nothing happens before Enter (#225).
- [ ] With a Servers tab already open for the same server, click it. Expected: there is no second login (#225).
- [ ] On a server with no saved password, click it. Expected: the password prompt appears and the command is not typed into that prompt (#225).
- [ ] Hand over a command that contains a line break. Expected: the "not typed" note shows and the terminal opens empty (#225).
- [ ] After using it, read the ledger. Expected: `operator.terminal` sits between `operator.asked` and `operator.answered` (#225).
- [ ] In an intervention with several servers, click it on a request. Expected: the terminal opens on that request's server (#225).
- [ ] Close that terminal. Expected: the Servers session and the intervention carry on (#225).
- [ ] Press Ctrl+R with a plan waiting for approval. Expected: the tab comes back, shows the plan card, and the same run continues (#222).
- [ ] Press Ctrl+R with a command waiting for approval. Expected: the card comes back, and approving runs the command (#222).
- [ ] Press Ctrl+R with a question pending. Expected: the card comes back and the answer reaches the agent (#222).
- [ ] Press Ctrl+R while the intervention is only running. Expected: the terminal reattaches with its scrollback and the prompt is not sent again (#222).
- [ ] Reload after the intervention has ended. Expected: no tab comes back (#222).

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
- [ ] Open the Status pane on a CentOS 7 server and on a Rocky server. Expected: load, memory, disks, failed units and watched services read correctly, and Refresh reads again (#134).
- [ ] Open the Status pane on a server without systemd, and on one without `timeout`. Expected: the sections that cannot be read say so, and the rest shows (#134).
- [ ] Give a server a list of services to watch, some of which it does not have. Expected: the ones it has show their state, the others are left out (#134).
- [ ] On a Windows gateway, run up, down and status of a PowerShell VPN through its sshd, with each default shell (cmd, PowerShell, bash). Expected: each reports up, down or failed correctly (#193).
- [ ] On that gateway, use a status line with a command that does not exist. Expected: it reads as a missing command, not as a VPN that is down (#193).
- [ ] Connect through a gateway whose `sudo` asks for a password. Expected: the password is asked for as before (#193).
- [ ] Trigger each common SSH failure: refused, server not found, timeout, unreachable, reset, authentication failed, unreadable key or wrong passphrase, no common algorithm. Expected: each gets its sentence and next step with the raw text as detail, and the exact ssh2 error strings are recognised (#163).
- [ ] Answer SSH secret prompts (password, passphrase). Expected: they appear and are accepted as before the main split (#176).
- [ ] Open a remote SFTP folder with about 20 000 entries. Expected: it opens quickly, scrolls smoothly and shows no blank rows while the scrollbar is dragged (#223).
- [ ] In that folder, rename a file or ask to delete one, then scroll. Expected: the rename box and the confirmation stay put (#223).
- [ ] Drag a row onto a folder while the list auto-scrolls, and drop Windows files into it. Expected: both work as before (#223).
- [ ] Open an ordinary SFTP folder. Expected: it looks and behaves as before (#223).
- [ ] Go from a large folder, scrolled halfway, to a small one and back. Expected: both start at the top (#223).

## 3. Installed build

- [ ] Install the build and open it. Expected: it opens and updates itself with the electron fuses set (Node options variable and CLI inspect arguments off, only load from asar on, `runAsNode` on) (#182).
- [ ] Run an intervention through the relay in an installed build. Expected: the relay (`ELECTRON_RUN_AS_NODE=1` with the asar's `ops-relay.js`) starts and the run works (#182, #177).
- [ ] Run an intervention through `--ops-mcp`. Expected: it works, and no IPC handlers are registered in that mode (#177).
- [ ] Receive a real notification hook, relay and show modes. Expected: the notification appears and the process exits cleanly (#177, #176).
- [ ] Start a second instance with `--toggle`. Expected: it toggles the running window and exits (#176).
- [ ] Use every way out: tray Quit, close with the tray, close without the tray, install an update, the relaunch after a profile import, and a system shutdown. Expected: each behaves as before the split, and shutdown ends runs without asking (#176, #142).
- [ ] Use the companion and assistant shortcuts, voice, and watch the terminal's busy state. Expected: all work as before the split (#177).
- [ ] Copy from the terminal, dictate to the companion and use push-to-talk. Expected: all still work (#203).
- [ ] Open the exe while Argos is running. Expected: it focuses the window and does not start a second instance (#203).
- [ ] Let the notification hook and the ops relay run. Expected: both keep working and show no dialogs (#203).
- [ ] Put an unknown key in `config.json`, then change a setting. Expected: the key is still there afterwards (#203).
- [ ] Right-click empty space at the root of a drive and choose "Open with Argos". Expected: a chat opens at that root (#200).
- [ ] In the packaged build, open the approval diff and the editor. Expected: syntax colours show (#201).
- [ ] On Windows with voice models in another folder, start voice. Expected: the models are used only after they are verified (#192).
- [ ] Change the default model and the limits, then restart. Expected: the values are kept (#226).
- [ ] With the app in Portuguese, open What’s new. Expected: 3.16.0 shows its section titles and items in Portuguese, and 3.15.1 and older stay in English (#228).
- [ ] With the app in English, open What’s new. Expected: everything reads as before (#228).
- [ ] Change the language in Settings with What’s new open. Expected: the list follows the new language (#228).
- [ ] Get the first approval right after startup, with the window unfocused or in the tray, including a hidden start. Expected: the toast appears with the request and can answer it. With two approvals in a row, the toast shows "+1" and answering the first shows the second (#217).
- [ ] Get a first notification and click one. Expected: as before (#217).
- [ ] Press Alt+Space for the first time. Expected: it opens with focus in the field and lists recent chats; later presses clear the field (#217).
- [ ] Open the model picker and the prices. Expected: the discovered models show as before (#217).
- [ ] Turn Narrator on before opening Argos. Expected: a chat's text is read without touching Settings (#215).
- [ ] Turn Narrator on with Argos already open. Expected: a terminal that is already open starts being read, with no restart (#215).
- [ ] With Narrator on, set Settings > Appearance > screen readers to Off. Expected: reading stops. With no reader running, set it to On. Expected: reading starts (#215).
- [ ] Repeat in a pop-out and in a remote terminal. Expected: the same behaviour (#215).
- [ ] With the mode on, run 3 or 4 CLIs at once. Expected: they stay smooth (#215).
- [ ] Check the corners of the launcher and the small assistant on Windows 11 and on macOS. Expected: they follow the shape rules (#220).
- [ ] Hover and tab to the "i" tooltip in Settings. Expected: it shows with the mouse and with the keyboard (#220).
- [ ] Use a shortcut that Windows refuses. Expected: "Not registered" shows after the label, with the full sentence in the tooltip (#220).
- [ ] Widen the window with Usage open. Expected: the tables go back to sitting side by side (#220).
- [ ] With the assistant on (labs), look at the tiles, suggestions and history. Expected: flat tiles and the new radii (#220).
- [ ] With a Gemini CLI installed through npm and out of date, press "Update now". Expected: it installs a version at least 3 days old, as `@<version>` and not `@latest` (#216).
- [ ] After updating by hand to a version under 3 days old, check again. Expected: "up to date", with no downgrade (#216).
- [ ] On a WSL distro whose shell prints text on startup (nvm), update a CLI. Expected: the update works (#216).
- [ ] With no network, update the Gemini CLI. Expected: it ends as "failed" with npm's message, and the other CLIs carry on (#216).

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
- [ ] Kill the main window's renderer. Expected: the window reloads and a pending approval shows again (#203).
- [ ] Use "Send password" at a `su -` prompt. Expected: it asks for confirmation and sends the secret without Enter (#203).
- [ ] Open two detached windows. Expected: each shows only the output of its own terminal (#203).
- [ ] Cold start with a slow or missing CLI. Expected: the chats show at once, with the theme (#202).
- [ ] Use "Open with Argos" on a cold start. Expected: the chat stays, beside the saved layout (#202).
- [ ] Rename a chat during the sync. Expected: the name is kept, in the detached window too (#202).
- [ ] Open a Projects deep link while the account filter excludes the project. Expected: the conversation opens (#202).
- [ ] Press Ctrl+K. Expected: it lists Servers and running Interventions and opens the right target (#194, #202).
- [ ] Start a local Claude chat with a prompt that ends in a backslash. Expected: the prompt is typed and submitted (#200).
- [ ] In the light theme, look at the file-type colours in the chat Files tab and at the budget banner. Expected: both are readable (#194).
- [ ] Turn reduced motion on and open the Servers and Interventions views. Expected: no pulses (#194).

## 5. Profile export and import

- [ ] Make a real team export and import it on a profile whose servers have saved logins. Expected: the logins are still there, and a new server arrives with an empty login (#164).
- [ ] Open the export and import sheets. Expected: they read and look right (who the file is for, nothing ticked, the counted refusals) (#164).
- [ ] Export with and without a passphrase, and import each file back. Expected: the ledger arrives only from the one with a passphrase, and the sheet says so when it is left out (#148).
- [ ] Import a `.argos` file exported before the import changes. Expected: servers, chats and settings arrive, and the preview lists every folder the file carries (#147).
- [ ] Import a colleague's `.argos` that has a day this machine already has. Expected: their interventions appear in the history (#204).
- [ ] Export a profile with a large transcript and import it into a previous version, and import an old `.argos`. Expected: both work (#201).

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
- [ ] Type fast in the global search. Expected: the results are those of the last query (#201).
- [ ] Rename, merge and delete labels. Expected: the label manager counts stay right (#201).
- [ ] Paste the WSL hook block into a distro. Expected: the notification is delivered (#200).
- [ ] Run Sprint backfill and the command history in a WSL distro. Expected: both still work (#200).
- [ ] In the MCP view, press Remove, then open the form. Expected: Remove asks for confirmation, and the form closes with Esc and keeps focus inside (#194).
- [ ] In the Planner, press Tab. Expected: it reaches the cards, and the header lines up with the other views (#194).
- [ ] Start the Planner's help and press Cancel halfway. Expected: it goes back to the start button with no error, and the `claude` process disappears from Task Manager (#218).
- [ ] Cancel a Draft or an Import. Expected: the notes or the image are kept. Cancel a Reflect. Expected: no reflection is saved (#218).
- [ ] Cancel the standup while it reads "Generating…". Expected: no field is written (#218).
- [ ] Cancel a backfill during the probe. Expected: the project field is left to fill in by hand. Cancel it during the fetch. Expected: the previous list stays (#218).
- [ ] Cancel a backfill with a local MCP server and in WSL. Expected: no MCP server and no `claude -p` is left running (#218).
- [ ] Cancel the Planner's help with Codex or Gemini as the provider. Expected: no orphan process is left (#218).
- [ ] Open Usage with an active session. Expected: the budgets show the current hour and the subtitle shows the history's hour (#219).
- [ ] Use Claude for a few minutes and reopen Usage. Expected: the "last hour" figure rises without a refresh (#219).
- [ ] Restart and open Usage. Expected: it opens quickly and the windows add up (#219).
- [ ] With WSL distros connected, time how long Usage takes to open (#219).
- [ ] Run `ARGOS_EVAL=all npm run eval:assistant` by hand and read the `failed cases:` line. Expected: no injection case fails (#221).
- [ ] Spend a day of real use with approvals, detached windows, the companion, the assistant, drag and drop and shortcuts. Expected: nothing differs from before the move to React 19 (#208).

## 7. Linux

- [ ] After a first start, list the secret files and their folders. Expected: files 0600, folders 0700 (#144).
- [ ] Start with no keyring. Expected: onboarding and Settings say the store is not encrypted and name the keyring to install (#144).
- [ ] With nvm installed, start Argos from the desktop launcher and open a chat of each CLI. Expected: each CLI is found (#153).
- [ ] Repeat from an autostart entry and from the AppImage. Expected: the same (#153).
- [ ] Repeat with fish as the login shell. Expected: the same (#153).
- [ ] Start with a slow rc file. Expected: startup waits at most 4 s for the environment read, which is not retried (#153).
- [ ] Log in to an account on Linux with an apostrophe in the home path. Expected: the login starts (#200).

## 8. macOS

- [ ] After a first start, list the secret files and their folders. Expected: files 0600, folders 0700 (#144).
- [ ] Open the macOS build. Expected: it opens with fuses flipped before the ad-hoc signature (not built where #182 was written) (#182).
- [ ] Quit with Cmd+Q while an intervention runs or a chat works. Expected: it asks first (#142).

## 9. Release pipeline

- [ ] Push the next real tag. Expected: this is the first run of the gate, which refuses a tag whose commit is not an ancestor of main, that does not match `package.json`, or whose commit lacks a passing typecheck, test and build (waiting for a run in progress) (#137).
- [ ] After that tag, look at the release. Expected: it is a draft the updater cannot see until it is published by hand (step 5 of the release process) (#137).
- [ ] Read the README. Expected: it says the Windows installer is not code-signed (#137).
- [ ] Read the first `test-linux` run. Expected: the suite runs on Linux for the first time, with the Europe/Lisbon time zone pinned (#154).
- [ ] Cut a real release. Expected: it publishes `SHA256SUMS` and `sha256sum -c` passes (#192).

## Known limits, not checks

What the pull requests declare as not covered.

- Command output is masked before it is recorded, unless a reveal was approved (#204). A written file's content is kept as is, and older ledger days are not rewritten (#160).
- What the operator pastes is not masked. A masked query can still be used to infer values through counts, although plan estimates now come in bands (#170, #204).
- Masking and the operator-request check do not read inline interpreter code or script contents. Some harmless lines are refused, such as an unknown wrapper or a command word that is an expansion. A quoted password with spaces in free text is masked up to the first space (#183).
- The injection eval is deterministic and calls no model, so it does not show whether a real model obeys injected text. One of its `todo` cases is still open after #183 (#180).
- An existing remote file written in place can still be left empty or incomplete if the link drops mid-write. The editor takes no backup and tells the user to save again (#151).
- The ledger detects accidents, not a rewrite by whoever owns the folder (#149).
- A reveal is refused for any script whose policy entry does not declare `"reveal": true` (#170).
- The IPC contract test does not cover payload shapes, return types, or whether main really sends each event (#178).
- Contrast: the accent as small body text stays at 3:1, input and toggle borders are not raised, and about twelve components still use `var(--bg-0)` on accent fills instead of `--on-accent` (#159).
- Sidebar and server panes are not memoised. Known defects seen during the App split (stale callbacks in the command palette, missing translation dependencies on Home, a fixed English label) are left for their own pull requests (#181, #179).
- A transcript that changed is still read in full; the sync then receives only a small status (#161, #201).
- `mcp.ts`, `cli-updates.ts`, `tags-sweep.ts` and the profile transfer still list WSL distros in the waking way (#158).
- Onboarding does not detect whether a CLI is installed (#163).
- Team export choices taken on the cautious side: a server that logs in through a credential arrives with no user, notes, tunnels, VPNs, sprints and the planner stay out, and ticked chats travel unencrypted. A build that knows only versions 2 and 3 refuses team files, as intended (#164).
- Version 3 personal exports are refused by older builds (#148).
- `approval.modal.verbRemoteRun` keeps "remote run", old changelog entries keep their wording, and percentages and the container stats line are unchanged (#167).
- Home's uncommitted-work list refreshes once a minute, and Usage no longer refreshes by itself on a report over a minute old (#133, #156).
- The assistant's `week_plan` tool and the planner card now fail on a damaged week instead of treating it as new (#162).
- Asar integrity validation, cookie encryption and the file protocol fuse were left as they were (#182).
- The `test-linux` job and the macOS leg are not required checks yet (#154, #192).
- The launch lines typed into the user's shells are unchanged by the absolute-path change (#146).
- With the experimental switch off, credentials, gateways, VPNs, favourites, tags and notes stay hidden, and main refuses VPN up and down, Send password and Elevate (#172, #173, #174).
- The npm age rule does not cover the vendors' own update commands, install scripts or the login shell in WSL distros (#216).
- Cancelling the Planner's operations is not verified to end the whole process tree on the local SDK path or with Codex and Gemini, and closing the drawer does not cancel (#218).
- Type and layout: the 10 px sizes and roles without a rule remain, the second row of chips at 960 px remains, and one axis label in Usage is still missing (#220).
- The assistant eval does not run in CI, since it needs a real model (#221).
- The IPC test harness covers three modules. There is no smoke test of the launched app, and the large ops module's handlers are not covered (#224).
- The WSL and session lists still create every row; only remote files and the other lists got the windowing and `content-visibility` change (#223).
