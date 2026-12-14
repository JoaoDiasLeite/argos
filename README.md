# Argos

A desktop workspace for coding-agent CLIs. Argos runs **Claude Code**, **Codex** and
**Antigravity** in embedded terminals, on this machine, inside WSL distros or on SSH servers,
and keeps the sessions, projects, sprints, usage and server interventions around them in one
window.

Argos does not reimplement the agents: every chat is the real CLI in a terminal, with
its own login, its own `/model` and its own tool prompts. Argos adds the workspace.

## What it does

- **Home** shows the day: the current plan window, what needs you, what is running and
  what is uncommitted, plus the chats to pick up and recent projects. Each repo's
  uncommitted files expand in place with their line counts, and every diff opens beside
  the column.
- **Chats** are CLI terminals. Several can run at once in a split layout, side by side or
  stacked (drag a pane by its header to move or swap it), pop out into a window of their
  own, and keep running in the background while you are elsewhere. When a CLI exits, the
  terminal says so and offers Resume.
- **Accounts**: keep several Claude Code and Codex logins side by side (Work and
  Personal, say) and pick which one a chat starts under. Antigravity has a single
  login for the whole machine.
- **Agent CLIs**: Settings → General → Agent CLIs has a switch for each CLI. Claude Code
  and Codex are on by default, Antigravity (`agy`) is off until turned on. Any of them can
  be turned off, Claude Code included, as long as one stays on. A CLI that is off is hidden
  when starting a chat, in the account pickers, in Accounts and among the models. Its
  existing chats still open and its logins are kept.
- **Updates**: with "Update them when Argos opens" on (same place in Settings, off by
  default), the CLIs that are on are updated in the background at each launch, on this
  machine and in each WSL distro Argos reads chats from. Claude Code, Codex and
  Antigravity update themselves (`claude update`, `codex update`, `agy update`); the
  Gemini CLI is reinstalled with npm, only when npm installed it. SSH servers are never updated. A row
  in Settings shows what the last run did and has an "Update now" button.
- **Projects** lists the real sessions on disk, local and in every WSL distro, grouped by
  project, with full-text search and resume.
- **Planner** is a sprint board with progress, burndown and a daily standup.
- **Usage** shows tokens, estimated cost and plan limits per account.
- **Servers** holds SSH servers (password, key or agent, encrypted at rest) and WSL
  distros, with remote terminals and an SFTP file browser that follows the shell's `cd`.
  A server whose key changed is refused until you compare the two fingerprints and
  choose to replace the key; the SSH keys screen lists the trusted keys and can forget one.
  **MCP** lists and edits the configured MCP servers.
- **Interventions** run an agent against servers over SSH, with nothing installed on
  them, under a runbook: a folder with `RUNBOOK.md`, a `policy.json` that says which
  commands, scripts (pinned by sha256) and paths each group of servers allows (and which paths,
  such as secrets, nothing may reach), and the scripts themselves. Every call is checked
  against the policy, asks for approval where the policy says so, lands in a hash-chained
  audit ledger and in the server's syslog (`journalctl -t argos`), with the common forms of
  a secret in a command masked in both. When an intervention that tried to change
  something closes, Argos writes the sanitised report for the client on its own, with no
  commands, paths, addresses or server names, as `<date>-<runId>-cliente.md` in the reports
  folder (a read-only diagnosis gets none, and an existing file is never overwritten);
  turning it into a document is done outside the app. Interventions run the CLI with only
  the tools they need and your plugins switched off, and quitting Argos while one is
  running asks first.
  - **Diagnosis** mode needs no runbook: a read-only runbook built into Argos checks the
    system, processes, services, logs, network, the app and PostgreSQL on any stored
    server, and never restarts, kills or writes. The activity column tracks the
    hypotheses being tested, and a command the agent may not run is handed to you to run
    in your own session and paste back. Commands that reach the network ask you first. It ends in a handover report (summary, timeline,
    root cause, what was ruled out, actions, the exact commands run), and once a fix is
    found it hands over to a runbook intervention on the same server and ticket.
  - **Runbook library**: point Argos at a runbooks folder (a git checkout, say) and every
    runbook in it is listed, read in place on each visit. Report and handover folders are
    set in Settings → Interventions.
- **Argos the dog**: a pixel-art companion on the desktop for todos, notes and reminders.
  Ctrl+Alt+A opens a speech bubble where "ligar à Câmara amanhã às 14h" becomes a todo
  with a reminder, read locally in Portuguese or English; Ctrl+Alt+S dictates with a local
  Whisper model, so audio never leaves the machine. Missed reminders arrive together on the
  next launch, quiet mode holds them, a todo can be promoted to the active sprint, and notes
  can also be written to an Obsidian vault. Hidden from screen shares by default.
- **Move to another machine, or share with a team**: export to one `.argos` file and import
  it elsewhere. A personal file carries the profile, chats and servers; logins never travel,
  and server passwords and the intervention ledger travel only encrypted with a passphrase.
  A team file carries the servers (name, address, port, user, gateway) and the chats you
  tick, and never keys, secrets, credentials, accounts, settings or the ledger. An import
  refuses what the file could not have earned, such as a network-path folder or a server key
  that does not match its fingerprint.
- English and European Portuguese, switched live in Settings → General → Language.
- Command palette (Ctrl/Cmd+K), desktop notifications when a chat needs you, tray icon,
  light and dark themes, auto-update from GitHub Releases. Launching Argos with
  `--toggle` (from a hotkey, say) hides the window if it is in front and brings it
  forward otherwise.

## Install

Download the latest installer from
[Releases](https://github.com/JoaoDiasLeite/argos/releases): `Argos-Setup-x.y.z.exe` for
Windows, the `.AppImage` for Linux or `Argos-x.y.z-arm64.dmg` for macOS on Apple Silicon.
Windows and Linux builds update themselves. The test suite runs on Windows and Linux in CI, and on macOS as a non-blocking check; the
macOS build is for Apple Silicon (arm64) only.

The macOS build is not signed with an Apple Developer ID nor notarized. Drag Argos to
Applications, open it once, then allow it in System Settings → Privacy & Security →
**Open Anyway** (or run `xattr -cr /Applications/Argos.app`). It does not install its
own updates: when a new version is out it says so and opens the download page.

The Windows installer is not code-signed either, so SmartScreen may warn on first run
(More info → Run anyway). Updates are downloaded over HTTPS from GitHub Releases and
checked against the sha512 in `latest.yml`, not against a publisher signature.
Each release also lists a `SHA256SUMS` file; check a download with `sha256sum -c SHA256SUMS`. From 3.17.0 on, each file also carries a build provenance attestation, which ties it to the workflow run that built it: `gh attestation verify <file> --repo JoaoDiasLeite/argos`.

**Linux.** Make the AppImage executable (`chmod +x Argos-*.AppImage`) and run it. Some
distributions (Ubuntu 23.10 and later, for one) restrict unprivileged user namespaces, and
then Chromium's sandbox cannot start: the AppImage exits at launch with a message about the
SUID sandbox helper or a namespace error. Argos does not turn the sandbox off for you. Either
allow the AppImage in the distribution's policy (for Ubuntu, an AppArmor profile for the
file that grants `userns`), or, knowing it weakens Argos's isolation, start it once with
`--no-sandbox` to confirm that is the cause.

Argos needs the CLIs it drives: install [Claude Code](https://claude.com/claude-code),
Codex and/or Antigravity (follow Google's instructions for Antigravity) and log in once
in a terminal. For WSL and SSH chats the CLI must be
installed and logged in on that server too. Interventions need only SSH access to the
servers.

## Development

Requires Node.js 22 and npm 11 (`npm install -g npm@11`).

```bash
npm install
npm run dev        # run the app with hot reload
npm test           # vitest
npm run typecheck  # main and renderer
npm run package    # build an installer into release/
```

| Folder | Responsibility |
|--------|----------------|
| `src/main` | Electron main process: terminals (node-pty), SSH and SFTP, sessions, accounts, usage, the ops gate, audit and reports |
| `src/preload` | The IPC bridge (`window.electronAPI`) |
| `src/renderer` | The React UI |

Files ending in `-pure.ts` hold logic with no Electron or I/O dependency and carry most
of the tests.

Releases are cut by pushing a `vX.Y.Z` tag; `.github/workflows/release.yml` builds the
Windows, Linux and macOS installers and publishes them. See `CLAUDE.md` for the full process.

## Maintainer and contributors

Argos was created and is maintained by [João Dias Leite](https://github.com/JoaoDiasLeite),
who reviews and merges every change and cuts the releases.

Contributions arrive by fork and pull request; see [CONTRIBUTING.md](CONTRIBUTING.md).
Everyone whose work is merged keeps authorship of their commits and appears on the
[contributors page](https://github.com/JoaoDiasLeite/argos/graphs/contributors).
Security problems go through [SECURITY.md](SECURITY.md), not the issue tracker.

## License

[MIT](LICENSE) © 2026 João Dias Leite
