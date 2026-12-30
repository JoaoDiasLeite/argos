import { useRef } from 'react'
import { useModalA11y } from '../hooks/useModalA11y'
import { backdropClose } from '../lib/backdrop-close'
import './ChangelogModal.css'
import { useLanguage, useT } from '../i18n'
import type { MessageKey } from '../../../shared/i18n'
import { sectionsToShow } from '../lib/changelog-pure'
import { CHANGELOG_PT } from './changelog-pt'

interface Props {
  onClose: () => void
}

interface Entry {
  version: string
  date: string
  tag?: 'latest' | 'new'
  sections: { title: string; items: string[] }[]
}

const CHANGELOG: Entry[] = [
  {
    version: '3.23.0',
    date: '2026-12-30',
    tag: 'new',
    sections: [
      {
        title: 'Chats',
        items: [
          'A chat that needs you says why: it asks for your permission, has a question, needs you to sign in or stopped on an error. Home lists it under Needs you, and the chat list, the bar of pending chats and the companion say the same.',
        ],
      },
      {
        title: 'Settings',
        items: [
          'Report a problem, at the foot of the Settings menu, opens a filled-in issue on GitHub with the versions and the last errors. What looks private is taken out, and you see and can change all of it before anything is sent.',
        ],
      },
    ],
  },
  {
    version: '3.22.1',
    date: '2026-12-30',
    tag: 'latest',
    sections: [
      {
        title: 'Security',
        items: [
          'The library that reads the update information (js-yaml) is updated to 4.3.3, which fixes a flaw that let a malicious file use up the memory and close the app.',
        ],
      },
    ],
  },
  {
    version: '3.22.0',
    date: '2026-12-30',
    sections: [
      {
        title: 'Projects',
        items: [
          'Projects has two entries above the project list: Sessions, with the sessions of every project, and Artifacts, with every artifact they made. Each row says which project it came from.',
          'Switching between Active and Archived while a project is loading no longer leaves it loading forever.',
        ],
      },
      {
        title: 'Servers',
        items: [
          'The Containers pane of a Proxmox node lists its own containers (LXC), with a shell, start, stop and restart. A user who is not root needs sudo without a password for pct.',
          'The refresh button of the server panes shows a spinner while it reads.',
        ],
      },
    ],
  },
  {
    version: '3.21.1',
    date: '2026-12-27',
    sections: [
      {
        title: 'Usage',
        items: [
          'Usage has an All tools tab, which adds up Claude, Codex and Antigravity: the cost, the chart, the models and the projects, and what each tool cost. The page opens on it when more than one tool is on.',
          'Usage no longer loads forever when the history of Claude cannot be read: it says so.',
        ],
      },
    ],
  },
  {
    version: '3.21.0',
    date: '2026-12-27',
    sections: [
      {
        title: 'Usage',
        items: [
          'The estimated cost of Claude is right: each model is charged at its own list price, cache included, and a model with no known price says so. What subagents ran now counts too, in the history and in the budgets, so past totals change.',
          'Codex shows its projects, its models and an estimated cost.',
          'Costs can be shown in euros, at the European Central Bank\'s latest rate: Settings, General, Currency. Budgets are still set in dollars.',
          'Model prices and new Claude models arrive once a day, without waiting for a new version of Argos.',
        ],
      },
      {
        title: 'Chats',
        items: [
          'Drag a chat out of the main window, from the list or by its header, to open it in its own window.',
          'A chat\'s own window has a single bar, with its state, its menu and a button back to the main window. When an answer arrives, or the CLI starts waiting for you, while you are elsewhere, a notice says so.',
          'With several panes open, a dropped chat lands on the edge you dropped it on, and the other panes keep their order. With three open, a drop on a side now makes a 2×2 instead of replacing a chat.',
        ],
      },
    ],
  },
  {
    version: '3.20.0',
    date: '2026-12-26',
    sections: [
      {
        title: 'Usage',
        items: [
          'The history in Usage has a tab for each tool. Antigravity shows its estimated cost by day, model and project, from the conversations on this computer and at Google\'s list prices; a model with no known price says so. Codex shows its tokens by day, without a cost, because it gives only the total.',
        ],
      },
    ],
  },
  {
    version: '3.19.1',
    date: '2026-12-26',
    sections: [
      {
        title: 'Usage',
        items: [
          'Usage says when a limit could not be read, puts every warning in words and names the account that has room. Refresh shows the new cost without waiting for the slowest tool.',
        ],
      },
      {
        title: 'Settings',
        items: [
          'A Codex account that is not signed in no longer shows as signed in.',
        ],
      },
    ],
  },
  {
    version: '3.19.0',
    date: '2026-12-26',
    sections: [
      {
        title: 'Terminal',
        items: [
          'Antigravity: a click in the prompt puts the cursor there, and on Windows a paste of several lines arrives whole. Before, only the arrow keys moved the cursor, and the first line of a paste was sent on its own.',
        ],
      },
      {
        title: 'Projects',
        items: [
          'A project lists the claude.ai artifacts its Claude Code sessions created or updated: switch from Sessions to Artifacts to search them, open one in the browser, copy its link, or go back to the session it came from.',
        ],
      },
      {
        title: 'Usage',
        items: [
          'Usage shows the real limits of Claude, Codex and Antigravity side by side, a card for each one you have on: how much of every window is used, when it resets and, at the pace so far, whether it lasts until then. A line at the top names the limit that needs attention and the tools with room to spare. Claude\'s estimated cost, with its own account filter and the budgets, comes below.',
        ],
      },
    ],
  },
  {
    version: '3.18.1',
    date: '2026-12-18',
    sections: [
      {
        title: 'Servers',
        items: [
          'A server whose shell writes text when it starts, or that offers no file transfer, connects again: before, the terminal, the sheet and the containers failed with the files. The Files pane now says why it is empty and what to change on the server, and files come back without reconnecting once that is done.',
          'The server sheet (experimental features) scrolls again in the side pane when it is taller than the pane, instead of squeezing its sections. At full width, the sections share the whole width in rows, up to 1400 px, with the specifications\' button beside them.',
          'A server\'s session (experimental features) has a button for each CLI with a path saved on the server: claude, codex and agy. It opens a new tab on that server with the CLI running in its login shell, from the server\'s project folder when it has one. The server\'s form takes a path for Codex and for Antigravity beside the Claude one.',
        ],
      },
    ],
  },
  {
    version: '3.18.0',
    date: '2026-12-17',
    sections: [
      {
        title: 'Servers',
        items: [
          'Generate key in the SSH keys sheet takes an optional passphrase, with a confirmation, to encrypt the new private key. Save it in the server\'s form so Argos can connect with the key.',
          'A chat on a server waits for you to answer what ssh asks (a passphrase, a password, a code) before it starts the CLI, and shows the question at once. The start line no longer lands on that question.',
          'A server sheet (experimental features) takes the place of the Status pane in a server\'s session: large figures for load, memory, the fullest filesystem and uptime, the warnings of that reading, and sections for resources, services and access that open and close and stay as you leave them.',
          'A server opens in a window of its own (experimental features), from a button in its session: the shell, the files, the containers and the sheet, to keep on another screen. The window starts a shell of its own, and works on that server only; tunnels, saved passwords and approvals stay in the main window.',
          'The server sheet (experimental features) reads a server\'s specifications when you ask: system, disks and filesystems, addresses, listening ports and installed packages with a search, plus CPU and network use for the figures on top. It runs fixed read-only commands without sudo, and Argos keeps the last reading of each server, with its time, until it closes.',
          'The server sheet (experimental features) has an Activity view: charts of CPU, memory, load, network and disk for today and yesterday, drawn from what the server\'s own sysstat recorded, and the latest boots, service changes and package changes. It is read from the server each time with fixed read-only commands, without sudo, and Argos keeps none of it.',
          'The server sheet (experimental features) can take the whole width of a server\'s session: a button in the session\'s header puts a summary of the server on the left and the sections in columns beside it, with the shell still running underneath and one press away.',
        ],
      },
      {
        title: 'Performance',
        items: [
          'Searching your conversations skips the ones that cannot contain what you typed, using a small saved index that holds none of their text, so searches for specific words, and any search inside a project, are much faster.',
        ],
      },
      {
        title: 'Settings',
        items: [
          'The side menu entries in Settings stay on one line down to the narrowest window, with their label above them. Drag an entry to move it, as before.',
        ],
      },
      {
        title: 'Interface',
        items: [
          'Copying or saving is confirmed the same way everywhere: a check appears beside "Copied" or "Saved" for a moment, then the button goes back. Before, each place swapped its label on its own, and one never went back.',
          'Small buttons are easier to hit: the close on a server tab or a pending run, the removers in chips, the row buttons in the file browser and the like now take a click anywhere in a 28 px area around them. They look the same.',
        ],
      },
      {
        title: 'Security',
        items: [
          'Interventions answer only the main window: the approvals toast, the pet, the assistant and popped-out chats can no longer start, stop or read an intervention, save its reports or open its files.',
        ],
      },
    ],
  },
  {
    version: '3.17.0',
    date: '2026-12-15',
    sections: [
      {
        title: 'Servers',
        items: [
          'Connecting a server through another saved server (a gateway) no longer needs the Alpha menu: the "Connect through" choice is in every server and group form.',
          'The side panel of a server session has a row of tabs of its own (Files, History, Containers, Status), and each panel keeps its buttons in a bar under it, so none is cut off in a narrow panel. In Files the path sits between Up and Refresh.',
          'Container projects start closed. The ones you open, and the "Running only" choice, are remembered for this computer and for each server.',
        ],
      },
      {
        title: 'Interventions',
        items: [
          'The interventions history now reaches back as far as the ledger goes: “Load older interventions” reads the next page, and a server’s history shows more than its latest 15.',
          'When a server stops answering in the middle of an intervention (a dropped VPN, a server down), the workspace says so above the terminal, names the command whose outcome is unknown, and lets you check the connection again.'
        ]
      },
      {
        title: 'Planner',
        items: [
          'Closing the Planner’s help drawer or the backlog import stops the model run it started. A reflection still finishes and is saved to its week.',
          'Stopping a model run on Codex or Gemini also ends, on Windows, the processes it started, on cancel and on timeout.'
        ]
      },
      {
        title: 'Performance',
        items: [
          'Opening a project after restarting Argos no longer reads every transcript again: what the session list shows is kept, privately, for transcripts that have not changed (Claude Code and Codex).',
          'Very large WSL folders in the file browser now draw only the rows in view, like remote folders.',
          'WSL: opening Projects asks every distro at once, and a distro that does not answer no longer holds up each refresh twice.'
        ]
      },
      {
        title: 'Language and first run',
        items: [
          'First run: pick the language on the first screen, and a new step shows where interventions start, where runbooks come from and how to turn on session notifications.',
          'Errors from remote files, a damaged week plan or Claude Code’s settings file now show in Portuguese when the app is in Portuguese.',
          'Linux and macOS: microphone, shortcut, local port and import messages no longer point at Windows settings or Windows limits.',
          'Usage: in a narrow window the chart no longer drops the label of the day next to the highlighted one.'
        ]
      },
      {
        title: 'Security',
        items: [
          'An intervention terminal starts only with the configuration Argos wrote for it, and adding an MCP server, uploading files and saving the Planner accept only well-formed requests from the window that shows them.',
          'Releases are built with a pinned npm and carry a build provenance attestation; the installer no longer ships the terminal and markdown libraries twice.'
        ]
      },
      {
        title: 'Under the hood',
        items: [
          'Argos now runs on Electron 45 (Chromium 156, Node 24).'
        ]
      }
    ]
  },
  {
    version: '3.16.0',
    date: '2026-12-12',
    sections: [
      {
        title: 'Interventions',
        items: [
          'When an intervention that changed something closes, Argos writes the client report on its own, as a file in the reports folder named <date>-<runId>-cliente.md. A read-only diagnosis, a run still open and a run interrupted at startup get none, and an existing file is never overwritten.',
          'Interventions start the CLI with only the tools they need, and a CLI that cannot do that is refused with a clear sentence instead of being started.',
          'Commands that reach the network, such as a TLS check or a name lookup, ask you first, even during a read-only diagnosis.',
          'Secrets in a command (passwords, tokens, keys, credentials in URLs) are masked in the server’s syslog line and in the ledger. Both carry a short hash so the two records still match.',
          'The scripts that read a database or the environment show the model only the shape of what they find: column names and a row count, whether a variable is set, queries without their values. Seeing the real values always asks you first, whatever the runbook says.',
          'A masked database query reports its rows as a band (0, 1, 2 to 10, 11 to 100, more than 100) and a masked variable its length as a band; the exact values come only with an approved reveal.',
          'A command you approved runs once: the sudo password is asked for only when sudo refused before running anything.',
          'A command the agent proposes for you to run is checked as the command it really runs, through wrappers and shells, and one that hides what it runs is refused.',
          'Passwords on the command line of more database, directory and registry clients are masked in the syslog line and in the ledger.',
          'Allowing a command works the same on every approval surface: it waits a moment after the request appears and ignores a held key, while refusing is always immediate.',
          'The ledger keeps a per-day manifest, reports interrupted writes, and refuses to run a command whose decision could not be recorded.',
          'Files written to a server are safer: a new file appears only when complete, an existing one is written in place and keeps its owner, mode and SELinux label, a failed write names the backup to restore, and every SFTP call has a timeout and ends on Stop.',
          'The Interventions start screen no longer logs in to every saved server when it opens. A server is checked when you choose it or press Check, and the result is remembered for a short time.',
          'If Argos is closed, updated or quit while an intervention is running, it asks first; a confirmed quit ends the runs cleanly, and runs left open by a previous session are closed in the ledger as interrupted.',
          'What a server returns (command and script output, files read) is masked before the model and the ledger see it, unless you approved a reveal. Plan estimates in a masked query come in bands.',
          'A colleague’s ledger for a day you already have is kept beside yours on import. A run records who ran it. A server that stops answering notifies you, and a refused sudo password is asked again in other words, but not a third time.',
          'The “?” explanation of a command runs with no tools, or says why it cannot.',
          'Stopping an intervention and removing an MCP server ask for a second click.',
          '“Send password” asks before typing a secret at a generic prompt.',
          'Reloading the window during an intervention brings its tab back, attached to the same run, with any pending approval, question or password prompt.',
          'A command the agent hands you to run now has “Run on the server”, which opens your own terminal on that server beside the intervention with the command typed on the line, not sent (experimental features).'
        ]
      },
      {
        title: 'Servers',
        items: [
          'Server groups and the PROD marker are no longer experimental: group your servers per client and mark production ones.',
          'Port forwards are no longer experimental: start a tunnel from a server’s session, and the ones set to start automatically open when it connects.',
          'Container logs, live CPU and memory, and start, stop and restart (one container or a compose project) are no longer experimental.',
          'A server’s session has a Status pane beside Files, History and Containers: load and uptime, memory and swap, disks with a warning from 80% and an alert from 90%, failed systemd units and the services you watch. It reads when opened and on Refresh, and a section the server could not answer says so. The server form has the list of services to watch.',
          'A gateway can be a Windows VM (experimental): a VPN of the new type “Custom commands (Windows, PowerShell)” runs your own up, down and status lines in Windows PowerShell on the gateway, with no sh and no sudo.',
          'A server whose key changed can now be dealt with in Argos: the dialog shows the trusted and the presented fingerprint side by side, refuses by default, and can replace the key. The SSH keys screen lists every trusted server key and can forget one.',
          'A server’s SSH connection stays up while anything still uses it, such as an intervention running a command after you close the last Remote Session tab.',
          'A failed SSH connection is explained in a sentence with a next step (refused, server not found, timeout, authentication, unreadable key and others).',
        ]
      },
      {
        title: 'Chats',
        items: [
          'The chat list can be used with the keyboard: arrow keys, Home and End move between chats, Enter opens, F2 renames and Delete deletes. Each row also states its state in words for screen readers.',
          'Deleting a chat that is running or waiting on an approval asks first.',
          'The command palette, deleting a chat and closing server tabs act on what is on screen now, and an approval already answered no longer comes back after a reload.',
          'When the CLI a chat needs is not installed, the terminal names it and shows the command that installs it.',
          'Antigravity asks before running its installer, showing the exact command, and remembers your answer if you agree.',
          'Opening Home no longer piles up git processes or blank console windows on Windows.',
          'A prompt or folder with unusual characters reaches the CLI as written, or the launch is refused.'
        ]
      },
      {
        title: 'Profile export',
        items: [
          'The export sheet asks who the file is for. A team file carries the servers and groups and the chats you tick, with no keys, secrets, credentials, accounts, settings or ledger, and needs no passphrase.',
          'In a personal export the ledger now travels only inside the passphrase-protected part; without a passphrase it is left out, and the sheet says so.',
          'Importing a file is stricter: settings are merged one by one, folders on network paths are refused and listed, and servers, server keys and chat ids the file could not have earned are left out and counted in the result.',
          'An import that would decompress past a limit is refused.'
        ]
      },
      {
        title: 'Accessibility and language',
        items: [
          'Secondary text and, in the light theme, the status colours and the primary button now reach WCAG AA contrast in every palette, and keyboard focus is visible everywhere.',
          'Each thing has one name across the app: Servers and Interventions in English, Servidores and Intervenções in Portuguese. Money, counts and file sizes follow the app’s language.',
          'A planner, sprint, MCP or servers list that cannot be read now says so, with the cause and a retry, and Argos never saves over a file it could not read. A damaged sprint file is skipped and named while the others load.',
          'Keyboard and screen readers: a navigation landmark, announced badges and toasts, cards and the file tree operable by keyboard, and motion reduced when the system asks.',
          'Terminals now work with screen readers: screen-reader mode turns on automatically when the system reports one running, and can be forced on or off in Settings > Appearance.',
          'Tidier at small sizes: one 11 px label size, flat assistant tiles and window corners that follow the shape rules, untinted side-menu chips, shortcut problems shown beside their label, Usage tables that stack in a narrow window, and no stray horizontal scrollbar in Settings.',
          'What’s new is in Portuguese when the app is, from this version on; older versions stay in English.'
        ]
      },
      {
        title: 'Performance',
        items: [
          'Terminal output reaches the window in batches, so a busy terminal is smoother.',
          'Chat syncing reuses an unchanged transcript and runs one pass at a time.',
          'Usage shows the stored report with the time it was made, and only the refresh button starts a new sweep.',
          'Background checks never wake a stopped WSL distro and do nothing while no window is on screen.',
          'Startup shows your saved chats at once, without waiting for the CLI login checks.',
          'Search cancels the one before it, the label manager counts in one pass, and exporting a large profile uses far less memory.',
          'Startup does less before the window appears: the quick launcher is created on first use, the approvals toast shortly after the main window, and the model catalog runs one discovery pass instead of two.',
          'Usage: the last hour, 5-hour session and 7-day budget figures are now recomputed on every visit (at most 30 s behind), instead of coming from the 12-hour history cache.',
          'Remote files: a server folder with more than a thousand entries opens and scrolls smoothly, as only the rows in view are drawn.'
        ]
      },
      {
        title: 'Linux and security',
        items: [
          'On Linux, Argos finds CLIs installed through your shell’s rc files (nvm, fnm, volta, asdf), even when started from a launcher or an AppImage.',
          'Saved servers, credentials, keys and the ledger are stored with private file modes, and Linux without a keyring is reported as not encrypted, with the keyring to install.',
          'Git, the agent CLIs and other programs Argos starts are resolved from PATH or System32 only, never from the current folder.',
          'Sprint backfill and the standup run with only the forge’s read tools on every provider and in WSL. With Codex or Antigravity as the provider they run on Claude Code and say so, or are refused when that is not possible. The Planner’s assist, standup and backfill give up after a timeout.',
          'The Planner’s help, the standup draft and the backlog import can now be cancelled while they run; cancelling stops the model and saves nothing.',
          'CLI updates through npm now install an exact version that has been public for at least three days, never the newest publish straight away, and never downgrade a CLI updated by hand.',
          'Terminals on SSH servers ignore clipboard writes sent by the server.',
          'Approvals, sudo passwords and operator answers are accepted only from the window that shows them.',
          'Errors in the main process are written to logs/main.log, and settings written by a newer version survive being opened by this one.',
          'Releases carry a SHA256SUMS file.'
        ]
      }
    ]
  },
  {
    version: '3.15.1',
    date: '2026-12-02',
    sections: [
      {
        title: 'Fixes',
        items: [
          'Only the title bar moves the window. A double click on the empty space of a view (Settings, Home, the side menu and others) no longer maximises or restores it.',
          'Controls that lay over those areas answer the mouse again: some switches could only be reached with the keyboard.'
        ]
      }
    ]
  },
  {
    version: '3.15.0',
    date: '2026-12-02',
    sections: [
      {
        title: 'Settings',
        items: [
          'One kind of control for each kind of choice: a switch for on and off, a segmented control for two to four options, a list for the rest, all the same width and aligned on the right. Buttons in the rows are one small style with a verb; one that removes something is red and comes last.',
          'The version at the bottom of the Settings menu is one line: the version, whether it is up to date, and buttons to check for updates and see the changes. The author and the licence moved to the foot of the changes.',
          'Pages are regrouped: Language sits with the model and accounts in General, System has a group for the operating system, Companion has its own Dictation group, and Ops shows each folder’s path under its name.'
        ]
      },
      {
        title: 'Chats',
        items: [
          'The bar of running chats at the top of the window keeps to one line. Chats waiting on you come first, then the ones working; what does not fit goes behind a “+N” that lists the rest.',
          'Finished chats fold into one “N finished” pill: it lists them, opens one with a click, and has Mark all as read. Only chats that finished since Argos opened appear there, so they no longer pile up across restarts; the dot in the sidebar still marks every unread chat.',
          'A chat waiting on an approval stays on the bar until you answer it, and hiding it no longer marks it read.',
          'Old WSL chats are no longer marked unread when a read of their transcript fails part-way.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'The tasks Argos runs in the background (the Planner’s assist, the standup, the sprint backfill, the Companion’s reading of dates and the explanation of a command) no longer attach the connectors of your claude.ai account, and leave no session among your Claude Code conversations.'
        ]
      }
    ]
  },
  {
    version: '3.14.0',
    date: '2026-11-30',
    sections: [
      {
        title: 'Agent CLIs',
        items: [
          'Antigravity is back, as an option. Settings → General has a switch for each agent CLI: Claude Code and Codex are on, Antigravity (Google’s agentic CLI for Gemini models, launched with agy) is off until you turn it on.',
          'Any of the three can be turned off, Claude Code included, as long as one stays on. A CLI that is off no longer appears when starting a chat, in the account pickers, in Accounts or among the models; its chats still open and its logins stay. If it was the default, the default moves to a CLI that is on.',
          'Argos can keep the CLIs up to date. With “Update them when Argos opens” on (Settings → General), the CLIs that are on are updated in the background at each launch, on this machine and in each WSL distro Argos reads chats from. Claude Code, Codex and Antigravity update themselves; the Gemini CLI is reinstalled with npm when npm installed it. The row below it shows what the last run did and has an Update now button. SSH hosts are left alone.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'Home fits a narrow window again: the recent chats and the recent projects shrink with it instead of the projects list being cut off under the right column.'
        ]
      }
    ]
  },
  {
    version: '3.13.0',
    date: '2026-11-28',
    sections: [
      {
        title: 'Settings',
        items: [
          'Settings has five sections instead of eight: Interventions and Ops audit are one Ops section, accounts moved to General, and the version, updates and changelog sit at the bottom of the Settings menu.',
          'A search box finds a setting by its name or its explanation and takes you to it. The command palette lists each section, and Settings reopens on the section you left.',
          'Rows are one line tall: the explanation is behind the “i” next to each name. Appearance fits its colours, typefaces and sizes on one row each, each theme has a Reset theme button, and Density moved there.',
          'Companion’s options are grouped, and a global shortcut that is already taken now says so and shows the one in use.',
          'Ops can open the audit folder and verify the last seven days in one go.'
        ]
      },
      {
        title: 'Navigation',
        items: [
          'The side menu can hide entries and reorder them (Settings → General): click a chip to show or hide, drag it or press Alt+← / Alt+→ to move it. Hidden entries stay in the command palette, which now lists Home too.',
          'Argos can open on Home, Chat or where you left off.'
        ]
      }
    ]
  },
  {
    version: '3.12.0',
    date: '2026-11-27',
    sections: [
      {
        title: 'Remote',
        items: [
          'Container rows have a small toolbar of icon buttons: the Shell text button is now a >_ icon, still shown on running containers only.',
          'Remote terminals and container shells have a find button in their bar, with next, previous and Esc to close.'
        ]
      }
    ]
  },
  {
    version: '3.11.0',
    date: '2026-11-25',
    sections: [
      {
        title: 'macOS',
        items: [
          'Argos the dog perches on and lands on other apps’ windows on a Mac, and he, his bubble, the quick launcher and the toasts stay above every window, on every Space and over full-screen apps, without bringing Argos forward.',
          'Opened from Finder or the Dock, Argos reads the PATH of your login shell, so claude, codex, agy and npx are found, and local terminals start as login shells. Account logins open in Terminal without asking for Automation access.',
          'The window has the native traffic lights; closing it hides Argos (⌘Q quits), the Dock badge says when something needs you, and Claude hooks no longer bounce a Dock icon. The menu bar shows a monochrome icon.',
          'Shortcuts read ⌃⌥⇧⌘, ⌘Z, ⇧⌘Z and ⌘C work in fields and selected text, replace in the file editor is ⌥⌘F, and the companion asks for the microphone through macOS, with a button to its settings if it was refused.',
          'Plan usage reads the Claude Code login from the Keychain; macOS asks once for access.'
        ]
      },
      {
        title: 'Security',
        items: [
          'The headless claude run inside a WSL distro now really quotes its model and tool names: since 3.8.0 a name with a quote still escaped the quoting and the rest ran as a command.'
        ]
      }
    ]
  },
  {
    version: '3.10.0',
    date: '2026-11-24',
    sections: [
      {
        title: 'Features',
        items: [
          'Argos runs on macOS: each release now ships a dmg for Macs with Apple Silicon. The app is not signed with an Apple Developer ID, so the first launch needs Open Anyway in System Settings → Privacy & Security, and it does not install its own updates: when a new version is out it says so once and opens the download page.'
        ]
      }
    ]
  },
  {
    version: '3.9.0',
    date: '2026-11-24',
    sections: [
      {
        title: 'Features',
        items: [
          'Remote session: the side pane with Files, History and Containers can be resized by dragging the divider (or with the arrow keys; double-click resets it) and hidden with a button in the header, giving the terminal the whole width. Its tabs now look like the Servers sub-navigation.',
          'Containers are grouped by compose project, like Docker Desktop: one collapsible group per project with its running count, then the containers outside any project. Each row shows the service, image, status with its health and the published ports, and a Running only switch hides the stopped ones.',
          'Remote & WSL lists the containers of this computer too (Docker or Podman), with a Docker filter when a runtime is installed. Shell opens a tab inside a local container, and a stopped Docker Desktop is reported as such instead of an error.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'The terminal of a remote chat starts again on machines whose user folder has an accented letter: ssh.exe is found by its full path instead of being left for the terminal to look up.'
        ]
      }
    ]
  },
  {
    version: '3.8.0',
    date: '2026-11-20',
    sections: [
      {
        title: 'Features',
        items: [
          'Containers in a remote session: a third pane next to Files and History lists the Docker containers of the server, or Podman ones when there is no Docker, running ones first. Shell opens a tab inside a running container, one group of tabs per container; exit ends the tab and Reconnect goes back in. When the login user cannot reach the socket, the list and the shells go through sudo, without asking for a password.'
        ]
      },
      {
        title: 'Security',
        items: [
          'Every page of the app carries a content security policy: scripts and styles load only from the app itself, and images from the app or embedded data. A remote image in rendered text is no longer fetched.',
          'A saved server whose user or address starts with a dash, or holds a space or a control character, is refused: it could be read by ssh as an option. The path to claude on a server is quoted, so a path with a space or a shell character runs as one word.',
          'The headless claude run inside a WSL distro quotes its model and tool names. The name of an MCP server comes from the configuration of the distro, and one with a ; ran as a command.',
          'The speech models downloaded on first use are checked against a fixed SHA-256 before they are installed. A file that does not match is deleted and the install fails.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'Changes: files with spaces, accents or an arrow in their name, and renamed files, are listed and diffed correctly. A git call that hangs, or waits for a password, is given up on instead of leaving the panel loading.',
          'The usage poll no longer wakes a sleeping WSL distro just to read its login, gives up on a request after 15 seconds, and keeps the last reading of an account whose distro is asleep.',
          'The list of conversations opens faster in large projects: a transcript that has not changed is not read again.',
          'Search in Projects and the remote file browser no longer show the results of an earlier, slower request over the current one. Several panels that could stay on Loading after an error now come back.',
          'The companion closes the microphone when its bubble closes, and dictation is read in the language of the interface instead of always Portuguese. He reads "at 3 in the afternoon", "half past nine" and hours written as words.',
          'Ops: sending a script to a server stops after 30 seconds and obeys Stop. Each call removes the script it sent, and the ~/.argos-ops folder when it is left empty.',
          'Ledger days that arrive in a .argos file are kept apart from the ones written on this machine and never replace them. Verifying one says it was imported: the chain is consistent, its origin cannot be proven.',
          'Uninstalling removes the Explorer menu entries, the start-with-Windows entry and the argos:// link handler. An update keeps them.'
        ]
      }
    ]
  },
  {
    version: '3.7.0',
    date: '2026-11-12',
    sections: [
      {
        title: 'Features',
        items: [
          'The diagnosis and the base intervention read more of Docker: disk use, networks and volumes, processes, ports, changed files and stats of a named container, logs within a time window, and the state of a Compose project. docker inspect answers only for fields that carry no secrets (state, mounts, network settings, limits, restart policy, ports); the environment, labels and command of a container stay refused.'
        ]
      },
      {
        title: 'Security',
        items: [
          'The one-off model calls Argos makes on its own (explaining a command, the companion reading a date, the backlog backfill) could reach every tool of the CLI. They now load none, or only the file-reading ones where a question needs them.',
          'Importing a .argos file can no longer create files outside the projects folder: a project whose folder name is not a single plain name is refused.',
          'The database query script of the diagnosis and the base intervention refuses Unicode-escaped names and the functions that run SQL given as text, which got around its list of forbidden functions.',
          'systemctl show only answers for the listed properties, also in a comma list (Environment got through), and application*.yml and anything under secrets/ are refused for reading.',
          'A command the model asks you to run yourself is refused when it has hidden characters or is on the list no runbook can allow.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'A call the CLI gave up on (Esc, or its timeout) no longer waits at the approval prompt: the prompt goes away, nothing runs, and the calls behind it go on. Before, a late Allow ran the command with nobody reading the result.',
          'The intervention record says "not answered" when a run was stopped or a call withdrawn, instead of saying you denied it.',
          'sudo: an error of the command itself that mentions a password is no longer taken for sudo asking for one, and a password kept for the run is only sent after sudo asks.',
          'The approval toast offers Allow only for what it shows in full. For a plan, or a command or path longer than it can show, it offers Open Argos and Deny.',
          'Allow and Deny ignore clicks for a moment after a request appears, so a double click cannot answer the next one in the queue unread. The command on the approval card is quoted the way a shell reads it.',
          'Settings, accounts, sprints and the planner are written in one step, so a crash while saving no longer leaves a broken file. A file that cannot be read is kept as a .corrupt copy instead of being overwritten with defaults.',
          'Planner and sprint edits made just before leaving the view are saved, editing one sprint no longer drops the save of another, and a save that fails is shown.',
          'Removing an account asks first, and says its login on this machine goes with it.',
          'The companion no longer replaces the whole to-do list with one item when the file is locked for a moment.',
          'The hooks and permissions forms keep what you typed when saving fails, and Add host cannot be submitted twice.'
        ]
      }
    ]
  },
  {
    version: '3.6.0',
    date: '2026-11-10',
    sections: [
      {
        title: 'Features',
        items: [
          'A base intervention ships with Argos: everything the diagnosis reads plus the Jarvis commands that change a server (restart, reload, backups, permissions, the platform update step by step), each change asking you first. The start screen offers Despiste, Intervenção and Runbook.',
          'A runbook of yours can be added to the base intervention ("Somar à intervenção base", on by default per runbook), so it only needs what is specific to it. The base applies only on the hosts the runbook covers, and a resume adds it again.',
          'Handing a diagnosis over now offers the base intervention first, and each recommended action in the diagnosis says whether the base covers it.',
          'After a run with a runbook that allows more than the base, Argos asks whether it should join the base and opens a prefilled GitHub issue with only the rules: never the server, the client or the run.',
          'The diagnosis reads more: root-only nginx logs, the /var/www layout, Ruby, Node, OpenSSL and PM2 versions, certificate dates, SELinux, packages, disks, firewall and Docker state, and the Jarvis commands that change nothing.',
          'Every command, script and file write in an intervention now comes with one sentence from the model saying what it is for, shown above the exact command when Argos asks you and kept with the call in the timeline.',
          'A "?" next to a command Argos asks you about explains it word by word and says what it changes on the server. The explanation comes from a separate model call that sees only the command, never the run, so it does not just repeat what the intervention wants.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'When Argos runs after you to another screen and the floor ends before he gets there, he now stays where the run stopped instead of jumping to the other screen.'
        ]
      }
    ]
  },
  {
    version: '3.5.0',
    date: '2026-11-10',
    sections: [
      {
        title: 'Features',
        items: [
          'Home folds the chats and interventions that finished today under "Earlier today · N finished": a chat row opens the session, a run row opens that server on the operations start screen. The "Pick up where you left off" rows now show the last turn of each chat.',
          'A popped-out chat keeps up with the main window: a rename reaches its title and header, the title carries a dot while the CLI works and a mark while it waits on you, and a chat that is out no longer keeps an unread dot. A chat finishing in a focused pop-out neither barks nor toasts.',
          'The host form can remove a saved password or passphrase, and switching the auth type drops the secret the new one does not use.',
          'On a machine without a keyring (Linux without a secret service), the host form and Settings → Connection say that passwords are stored unencrypted; nothing refuses to save.',
          'Moving to another machine: the .argos file now carries the names of Codex chats, and Codex chats kept inside a WSL distro, which are also listed read-only in Projects as "Codex · <distro>".',
          'The Claude Code check of a WSL distro shows the version and the logged-in account.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'Reloading the window (Ctrl+R, a crash) no longer loses an intervention’s pending approvals, sudo prompts and "Para correres tu" cards: they come back from the main process.',
          'A new terminal on a stored host now checks the server against the key Argos already trusts, instead of accepting whatever it saw first: an unknown server goes through the usual trust prompt, and a refused one is an error rather than a terminal that opens anyway.',
          'Editing a host’s address, port, user, auth or secret (or deleting it) closes its pooled SSH connection, so the next shell or run uses the new values.',
          'The connection and Claude Code checks of an SSH host give up after 20 s instead of spinning forever when the remote command hangs.'
        ]
      }
    ]
  },
  {
    version: '3.4.0',
    date: '2026-11-06',
    sections: [
      {
        title: 'Fixes',
        items: [
          'Argos no longer disappears when you drag him to the top of the screen. Let go over a maximised window, he sat on its top edge, which is the top of the screen, and ended up out of sight; now he falls to the floor instead, and does the same if the window he sits on is maximised or moved to the top.',
          'Argos stands on the taskbar and sits on windows, instead of hovering a little above them, and reaches the sides and the top of the screen when he leans in a corner. With the interface set to a smaller text size he was also drawn smaller than his window, which left a gap under his paws and made his speech bubble the wrong size.'
        ]
      }
    ]
  },
  {
    version: '3.3.0',
    date: '2026-11-06',
    sections: [
      {
        title: 'Features',
        items: [
          'Argos can be a ferret: Settings → Companion → Companion picks the animal, and the one on your desktop changes on the spot. The dog stays the default. The ferret has its own sitting, walking, talking, thinking, listening, alert, wag, doze and quiet poses; for the rest (running, leaning, perching, the day’s routine) it borrows its nearest pose until it gets its own.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'Argos keeps his size when you drag him. On a screen scaled to 125% his invisible window grew a little with every move, until it was several times the dog: he then sat in mid-air or halfway down a window after a drop, and clicks on him went through to the desktop.'
        ]
      }
    ]
  },
  {
    version: '3.2.0',
    date: '2026-11-06',
    sections: [
      {
        title: 'Features',
        items: [
          'Let go high up, Argos falls until something catches him: the top edge of the first window below, where he sits and rides along with it, or else the floor. A window in front of another hides that one’s edge, and Argos’s own window counts. Let go near a side edge he still leans on it, and a drop on a dragged-out lean no longer snaps him back to the wall.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'Argos no longer sits in mid-air after a drop. Windows keeps a few windows it never draws (the touch keyboard host, Game Bar, apps on another desktop) and could call one of them the window in front; let go at the height of its invisible top edge, Argos perched on it. Those windows no longer count.'
        ]
      }
    ]
  },
  {
    version: '3.1.0',
    date: '2026-11-05',
    sections: [
      {
        title: 'Features',
        items: [
          'Repeating todos for Argos: "standup todos os dias às 9h30", "relatório todas as sextas às 17h", "de segunda a sexta", "renda todos os meses dia 1" (or "every day", "every friday"). Ticking one done adds the next; unticking it takes that one back. The panel shows a loop on the row and a Repeat picker in the detail.',
          'Argos tells you when a chat finishes or needs you: with him on screen and Argos’s window in the background, a chat whose turn ended or that waits on an approval comes up in his bubble, with Open to jump to it. Claude Code’s hook notifications go there too instead of a toast. Settings → Companion can switch it off.',
          'Argos says when a plan window passes 85% or 95%: with him on screen, the warning the app already gave as a notification comes up in his bubble instead, with See usage. Settings → Companion can switch it off.',
          'Argos walks more often, slower and with a step, stands up before a walk, and a drop near the bottom of the screen puts him on the floor.',
          'The Companion panel reads the day at a glance: Argos, one sentence on what today holds and what comes next, the week with a count per day, and Quiet for 1 h and Stay on screen right there. Notes sit beside the tasks on a wide window, only groups with rows are listed, and an empty list offers lines he understands to click into the box.',
          'Argos dozes off after a minute and a half with nothing going on, and sits up when the cursor comes near. Let go in the lower third of the screen he sits on the floor there; higher up he docks to the nearer side as before. Hold the pointer on him for a moment and he wags. A reminder snoozed five times offers a new day instead of another +10 min. His window is now just his size, Settings → Companion can make him small or large, and a monitor unplugged or rescaled under him puts him back on one that is there.',
          'Argos walks across every screen whose floor lines up with his, drops onto a lower one and turns around at a higher one or a gap. He can run, and with "Follow me between screens" on in Settings he runs to the monitor you have been working on for a while. Right-click him for Throw the ball: he fetches it and brings it back. Let go near a side edge he leans on it; let go over a window\'s title bar he sits on that window and moves with it, dropping to the floor when it goes.',
          'Argos has a day: a stretch at the morning hour, a yawn at six, and at night he sleeps instead of dozing. He turns to look at the cursor when it comes near, scratches now and then, and with "Quiet with Focus Assist" on he keeps quiet during Focus Assist, a full-screen app or a presentation, where reminders arrive as notifications instead.',
          'New lines Argos understands: "foca 25" (quiet for 25 minutes, and a word when time is up), "timer 5 min" and "guarda isto" (the clipboard becomes a note). A reminder snoozed five times offers a new day instead of another +10 min. On Friday from five he says how the week went, with Copy for the standup, and an ops intervention\'s terminal is named as one when it finishes or needs you.',
          'Chat comes back the way you left it: going to Home, Projects or Usage and pressing Chat again shows the same panes, split, sizes and focus. Switching account still clears them, landing on the welcome pane.'
        ]
      }
    ]
  },
  {
    version: '3.0.0',
    date: '2026-11-04',
    sections: [
      {
        title: 'Features',
        items: [
          'Meet Argos, a pixel-art dog on your desktop for todos, notes and reminders. Ctrl+Alt+A (or a click on him) opens a speech bubble: type "ligar à Câmara amanhã às 14h" and it is saved with its time, "nota: …" keeps a note, and "o que tenho hoje?" lists the day. Dates are read locally in Portuguese and English ("próxima sexta", "daqui a 2 horas", "dia 15 às 9h"); when the line is unclear, only that line can go to your account’s model, which Settings can switch off.',
          'Reminders come from Argos himself, ten minutes before a timed todo or at the morning hour for one with only a day, with Done, +10 min, tomorrow morning or another time. Reminders missed while Argos was closed, asleep or quiet arrive together in one bubble on the next launch.',
          'Voice dictation: Ctrl+Alt+S or the microphone in the bubble records, and a local Whisper model transcribes on this machine into the input for you to review. Nothing is sent anywhere. The model is shared with the meeting-notes plugin when it is installed, and downloaded once otherwise.',
          'The Companion panel in the main window lists todos by Today, Tomorrow, Later and No date, plus notes, with editing, done and delete. A todo can be promoted to the active sprint, which then owns it.',
          'Quiet mode: "shh 1h" in the bubble, the tray or Argos’s right-click menu holds reminders until it ends, and then they arrive together.',
          'Settings → Companion: the summon and dictation shortcuts, staying on screen all day (with a short walk along the bottom now and then) or only when called, the reminder lead time, the morning hour, hiding Argos from screen shares (on by default), and exporting notes to an Obsidian vault as Markdown files.',
          'The profile export now carries Argos’s todos and notes; importing adds the ones the machine does not have.',
          'Resume an intervention: Resume on a past run (or on the exited terminal) opens a new run that continues it. When the Claude conversation is still on this machine it carries on from there; otherwise the run starts from a briefing of the earlier one. Either way the plan is approved again.',
          'Refer to earlier interventions: pick related ones on a server’s history, point the model at one mid-run from "+ Refer an earlier one" (searchable, titled by what each run found), and the model can look up earlier interventions on the same server itself through a read-only tool. Each lookup shows in the activity panel and in the report.'
        ]
      },
      {
        title: 'Changes',
        items: [
          'New start screen for operations: servers on the left with their connection and latest intervention. With no server picked you see what is running now and the recent interventions, one row per problem however many times it was resumed, with what it found, a filter, and Resume and Handover on each row. Picking a server shows its header, start buttons and history as a timeline.',
          'The intervention workspace is quieter: the header keeps only Stop (Resume once the run is over) and the side panel toggle, and the terminal sits right under it. The side panel folds into Progress (plan, hypotheses as a checklist, findings), Context and Activity, newest call on top sliding in as it arrives, with Handover and the hand over at its foot.',
          'A stopped intervention now reads "closed", not "stopped" in red, and an unreachable server shows a grey ring with the word rather than a red dot. Resume stays visible but greyed out while the server cannot be reached.',
          'The run report shows the handover only; task, ticket and client are no longer asked on the start screen, and a new intervention is always on one server.'
        ]
      }
    ]
  },
  {
    version: '2.9.1',
    date: '2026-10-27',
    sections: [
      {
        title: 'Features',
        items: [
          'Launching Argos with --toggle shows or hides the main window: a window already in front of you goes away, and one hidden in the tray, minimized or behind another window comes forward. Point a keyboard shortcut at the exe with the flag to summon Argos from anywhere.'
        ]
      }
    ]
  },
  {
    version: '2.9.0',
    date: '2026-10-22',
    sections: [
      {
        title: 'Features',
        items: [
          'New interventions start in Diagnosis mode: a read-only runbook built into Argos, so looking into a server no longer needs a runbook written for the case. It runs system, process, service, log, network, app and PostgreSQL checks, nine read-only scripts among them, on any stored server; it never restarts, kills or writes, and keeps secrets out of reach. Runbook intervention is the other mode, as before. Reports of a diagnosis are saved to ~/argos/reports.',
          'A read-only runbook, the built-in Diagnosis among them, no longer waits for an approved plan: every call is still checked against the policy and logged.',
          'During a run the activity column lists the hypotheses the model is testing, each marked open, confirmed or ruled out with its evidence, and the findings so far.',
          'When the model needs a command it may not run, a "Para correres tu" card shows it with the reason: copy it, run it in your own SSH session and paste the output back, or decline. The run waits for your answer, and both the command and the output go into the ops history.',
          'Run reports have a third kind, Handover, laid out like an incident handover: summary, timeline, root cause, what was ruled out, findings, recommended actions, open points and the exact commands run, by Argos and by you. It is the default for a diagnosis and is saved as INC-<date>-<client>-<topic>.md.',
          'Settings → Interventions chooses where reports and handovers are saved (by default ~/argos/reports and ~/argos/interventions) and opens either folder. Reports are no longer saved inside the runbook folder.',
          'Runbook library: pick a runbooks folder and every subfolder with a RUNBOOK.md or policy.json is listed when you start an intervention, read again on every visit, so a git pull brings new runbooks in. Single runbook folders can still be added on their own. Nothing is copied: Argos reads the runbooks where they are. Both are managed in Settings → Interventions, and the runbooks you used before are carried over as single folders.',
          'Hand over to a runbook: once a diagnosis finds a fix that has a procedure, the button in its header picks the runbook and carries on as a runbook intervention on the same server, for the same client and ticket, with the task filled in from the diagnosis’s summary, cause and actions. The diagnosis ends as finished and both runs’ reports name each other.',
          'A runbook’s policy.json can list read.deny paths that no read, list, command or script argument may reach, whatever its read paths and allow rules say. Use it to keep secrets such as .env files, database.yml and keys out of a runbook that otherwise reads an application folder.'
        ]
      },
      {
        title: 'Changes',
        items: [
          'Interventions run Claude Code with your plugins switched off, so a plugin’s hooks no longer run local commands outside the ops gate or print their errors into every reply. Your own hooks and your status line stay.',
          'Interventions are named by their server, with a tag for the mode: Diagnosis for the built-in runbook, the runbook’s name otherwise, in amber when it changes the server. The header adds the client, the ticket and the start of the task, and two tabs on the same server are told apart by ticket or number.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'When a chat’s CLI ends, the terminal now says which CLI exited and offers Resume, instead of “The shell exited” and Reconnect.',
          'A WSL or SSH chat no longer drops you at the shell when the CLI ends or after a Restart: the shell closes with it and the terminal shows that the CLI exited, with Relaunch, as a local chat does.',
          'An intervention’s first message is submitted again when Claude Code leaves it in its input box instead of sending it.',
          'A chat you had already read no longer gets its unread dot back every minute. A Claude Code status line that refreshes on a timer repaints the terminal whenever its text changes, and each repaint was taken for a turn that had just finished. Output that starts on its own now has to keep going before it counts as work.'
        ]
      }
    ]
  },
  {
    version: '2.8.0',
    date: '2026-10-19',
    sections: [
      {
        title: 'Features',
        items: [
          'Settings → System → Move to another machine exports your profile and chats to one .argos file and imports it on another machine. You pick which projects’ chats travel; preferences, accounts, sprints, servers and the ops history always come along. Account logins never travel, so you log in again on the new machine, and server passwords and the API key travel only when you set a passphrase, encrypted with it. Importing keeps the chats already on the machine, replaces the preferences after backing up the current profile, and restarts Argos.'
        ]
      },
      {
        title: 'Changes',
        items: [
          'The list of earlier runs in the ops activity column no longer shows each run’s cost.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'Ctrl+Z in a chat terminal undoes the last edit in Claude Code’s prompt instead of suspending the CLI.',
          'An ops run in a runbook folder Claude Code had not seen before no longer dies on the folder trust question: the prompt waits until the question is answered.',
          'Ops runs no longer deny MultiEdit, which current Claude Code warned about on every run.',
          'The ops activity column scrolls when a run’s scripts crowd it, instead of pushing the rest off screen.'
        ]
      }
    ]
  },
  {
    version: '2.7.0',
    date: '2026-10-14',
    sections: [
      {
        title: 'Features',
        items: [
          'Home shows what is waiting to be committed. The "{n} files" chip under Uncommitted work now expands the file list in place, with each file’s status, path and added/removed line counts. See changes opens every file’s diff: in a dialog in comfortable density, or in a panel beside the column in compact density, with Copy diff and a button to open a terminal in that repo.',
          'Two chats can be stacked one above the other. Drop a chat on the top or bottom of a lone pane and it becomes a vertical split; drop another beside the stack and it takes the full-height column. Closing the big pane of a three-pane layout leaves the stack.'
        ]
      },
      {
        title: 'Changes',
        items: [
          'Every chat pane has one header: the chat’s name (cut at 25 characters, full name on hover), its folder, a ⋯ menu and one close button. Restart, the text size, pop out and Close terminal live in the menu; the text size is a single − 13 + row that keeps the menu open while you nudge it. In a split the × closes the pane and Close terminal moves into the menu, so a split no longer shows two close buttons.',
          'A terminal started without a folder now opens in an "argos" folder inside your home folder, created on first use. Claude Code never remembers trust for the home folder itself, so a chat started there met the trust question on every launch; a folder one level down is trusted once.',
          'The welcome screen and the onboarding dialog show the Argos mark instead of a generic plus sign.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'Restart on a WSL or SSH chat relaunches the CLI with its conversation, behind the same loader as the first open, instead of dropping to a bare shell.',
          'The loader no longer lifts on the shell’s echo of the launch command, so you no longer watch "claude --resume …" scroll past before the CLI paints.',
          'Development builds: the Sync with Argos button says why a sync failed, in its tooltip and in the log, and a resync is no longer refused because the running app had already written a fresh config back.'
        ]
      }
    ]
  },
  {
    version: '2.6.0',
    date: '2026-10-13',
    sections: [
      {
        title: 'Changes',
        items: [
          'A server session’s file pane follows the shell: cd in the terminal and the pane moves to that folder, on SSH and WSL alike, with nothing installed on the server (it reads the folder the shell already reports in its prompt). Browsing the pane still never moves the shell; the terminal button on a folder row does that.',
          'Both halves of a session start in the login user’s home. The WSL shell used to open on the Windows side (/mnt/c/Users/…) and the file pane on /home; the SSH file pane used to open on the host’s configured working folder.',
          'The session screen is tidier: the header names the target only, the Files / History switch and the browser’s buttons share one bar that mirrors the terminal’s, and the folder you are on is typed on its own line. The WSL browser gains the up-to-parent button the SSH one had, and the terminal’s close button, which only went back to the list while the session stayed open, is gone.',
          'The floating status pill is gone. It popped up over every other app whenever a terminal was working and Argos was hidden or minimized, and the taskbar progress bar and the success badge already say the same thing. The tray, the taskbar and the approval toast carry on as before.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'Leaving a server session for another screen and coming back no longer wipes its terminal. The hidden terminal was being shrunk to a few rows and grown back on return, and that round trip threw the scrollback away; a hidden terminal is now left exactly as it was. Chats in the background were exposed to the same thing.',
          'SSH connections now send keepalives (every 15 s, giving up after a minute of silence), so a session left idle in the background is no longer the first thing a VPN gateway or a NAT drops, taking whatever was running in it down.',
          'The browser’s toolbar icons were squeezed to 6 px wide by the button’s own padding; they are readable again.',
          'On a machine without the WSL feature enabled, the Remote & WSL list no longer shows wsl.exe’s help text as a set of distros.'
        ]
      }
    ]
  },
  {
    version: '2.5.0',
    date: '2026-10-09',
    sections: [
      {
        title: 'Features',
        items: [
          'Argos speaks Portuguese. Settings → General → Language switches every menu, label and message between English and Português (Portugal), in all windows and in the tray, with no restart. English stays the default.'
        ]
      },
      {
        title: 'Changes',
        items: [
          'A runbook’s platform in policy.json is now the product’s name, written exactly as the client report should print it (for example "*Acme Portal*"), instead of one of a fixed list of product codes. A runbook that still uses an old code keeps working, but its report prints the code as is until you change it.',
          'Argos is published under the MIT License, and Settings → About now says who made it.'
        ]
      }
    ]
  },
  {
    version: '2.4.0',
    date: '2026-10-07',
    sections: [
      {
        title: 'Changes',
        items: [
          'A popped-out chat has a button to return to the main window, next to Restart. Closing the window still does the same.',
          'The app icon is inverted: the dog now sits in white on the accent, instead of the accent on a dark square.',
          'The sprint board’s three lanes are separated by full-height hairlines, in both themes. In the light theme they used to blur into one plane, and an empty board was three headings floating on the page.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'On a narrow window the board no longer crushes its lanes into slivers: the progress and standup column moves under the board when there is no room for both. The New intervention screen does the same with its "What this runbook allows" panel, which used to be squeezed until its numbers overlapped.',
          'Restarting an intervention’s terminal mid-run now records that run as stopped in the audit log and the report, instead of claiming it finished ok.',
          'Skipping a plan step that has no concrete command is honoured: the step leaves the approved plan, the model is told not to run it and the audit log records the skip. Before, the skip was silently ignored and the step ran anyway.',
          'A hosts file the app cannot read (a failed decrypt, a corrupt file) no longer looks like an empty list: saving or deleting a host refuses to overwrite it and says why, instead of silently destroying every saved server and its secrets. The file also survives the system keyring appearing or disappearing between launches, and an interrupted save can no longer truncate it.',
          'Opening a server tab no longer dials up to three SSH connections to the same host and keeps the spares open forever; everything shares one. Closing a remote terminal while it is still connecting no longer leaves its shell running invisibly on the server.',
          'Deleting a chat that lives in its own window closes that window too. Closing it by hand used to bring back an empty pane for the deleted chat.'
        ]
      }
    ]
  },
  {
    version: '2.3.0',
    date: '2026-10-06',
    sections: [
      {
        title: 'Changes',
        items: [
          'Everything an intervention runs on a server now leaves its own trace in that server’s syslog, under the tag argos, since commands run over SSH never reach its shell history. Each command, script and file write logs a line before it runs and one after, with the exit code and how long it took (or that it timed out), plus who ran it, from which runbook, whether you approved it and what exactly ran; scripts also log their upload and removal. Passwords and written file contents never go into these lines. A server without logger still runs everything, and the report says its syslog has no record. Read them on the server with journalctl -t argos.',
          'An intervention’s activity column is a history of what ran: steps the run has not reached are no longer listed ahead of time.',
          'A chat can open in a window of its own, to sit on another monitor: the arrow button in its terminal bar pops it out, attached to the same running terminal. While it is out its pane leaves the layout, and picking the chat anywhere brings its window forward; closing the window puts the pane back. The window remembers where it was.',
          'A pane in split view can be moved: drag it by its header onto another pane’s edge to put it there, beside, above or below, or onto its centre to swap the two.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'An intervention’s calls land under the plan step they ran for when the plan runs a script step by step. Every script call used to pile up under the first step, the rest read “not started” and the counter stayed at 0. Those steps also keep their own titles instead of all repeating the script’s.',
          'Home’s Running list names a running intervention by its runbook, as its tab does, instead of printing the runbook’s whole Windows path. The Chats, Servers and Interventions labels sit tighter over their rows.'
        ]
      }
    ]
  },
  {
    version: '2.2.4',
    date: '2026-10-06',
    sections: [
      {
        title: 'Changes',
        items: [
          'An intervention’s calls sit under the plan step they belong to, one folded line per step with its count and anything that went wrong. The step running now is open; when the run moves on, that one folds and the next opens. Calls made before the plan have their own group.',
          'Home’s Running list is split by kind: Chats, Servers with a live session, and Interventions still running, each under its own quiet label and left out when empty. A server or an intervention opens with a click, and an intervention waiting for you shows an amber dot.',
          'Sheets and dialogs close when you click outside them: Accounts, Hooks, Permissions, labels, the changelog, a password prompt and the file editor, which still asks before throwing away unsaved changes.',
          'The script viewer in an intervention has a back arrow at the top and closes when you click beside it.',
          'Run on one of an intervention’s scripts now asks Claude Code to run it, so the model sees the output and explains it, instead of running it beside the model.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'An intervention’s step counter counts steps again. It counted finished calls, so a long step read “8 of 8 steps” while the run was still on step 2.',
          'An intervention’s calls no longer flag an expected answer as a failure: pgrep finding no process, grep finding no line, or systemctl reporting a unit inactive or missing now reads as that, in grey, instead of an amber exit code.',
          'Minimizing Argos mid-run no longer brings up a status pill with a stale tick and no name ("✓ Working…"). The pill now says what is actually working, and closes on its own when that finishes.',
          'A plan waiting for approval shows each command and each reason in full, one command per line, instead of cutting them off with an ellipsis.'
        ]
      }
    ]
  },
  {
    version: '2.2.3',
    date: '2026-10-06',
    sections: [
      {
        title: 'Changes',
        items: [
          'Model lists are current again: Opus 5.5, Sonnet 5.5, Fable 5.1 and GPT-6 Astra, Sol and Luna, with their prices. The 4.x Opus and Sonnet models and GPT-5.4 are gone from the pickers.',
          'Antigravity is hidden for now: it no longer appears when starting a chat, in the account pickers, in Accounts or among the models. Chats already on it still open.',
          'Dragging a chat into split view is easier to read: the drop zone is clearly tinted and outlined even over a terminal, glides between halves, and says where the chat will land on an accent pill; the chat itself travels as a small pill with its name.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'Codex models the installed CLI knows about show up in the pickers again. Argos was asking the CLI with a flag it does not accept, so the lookup always came back empty.',
          'Dropping a chat on the top or bottom half of the left pane of two now splits that pane, as the highlight shows: the new chat stacks above or below it and the right pane stays whole. It used to take the whole left column, or land at the top right.',
          'Density: Compact tightens the lists again (chats in the sidebar, Home, Servers and their files, an intervention’s calls, the planner). Its rules still pointed at rows the redesign had replaced, so the setting changed almost nothing.'
        ]
      }
    ]
  },
  {
    version: '2.2.2',
    date: '2026-10-06',
    sections: [
      {
        title: 'Fixes',
        items: [
          'The first message Argos types into a new terminal (an intervention’s “Read RUNBOOK.md…”, a task from Home) is now submitted, not left sitting in Claude Code’s input box.'
        ]
      },
      {
        title: 'Changes',
        items: [
          'Stop now leaves you on the intervention with its terminal and activity still on screen: the run is stopped and its CLI closed at once, the rail count drops, and its tab stays, greyed, until you leave. The × on its terminal or on its tab still ends it and closes it.',
          'On a server’s card, the button that opens the intervention screen is called New intervention, and SSH hosts no longer show the Claude Code check (WSL distros keep it).'
        ]
      }
    ]
  },
  {
    version: '2.2.1',
    date: '2026-10-06',
    sections: [
      {
        title: 'Changes',
        items: [
          'Several interventions running at once show as tabs, like the Remote/WSL sessions: in the Servers header, and under a workspace’s header to switch between them. Ops is now called Operations.',
          'Stop in an intervention, the × on its terminal and the × on its tab now end it: the run is stopped, its Claude Code is closed and you are back on the Ops screen, so the intervention no longer shows in the Servers header or as a number on the rail. Stop also works after the run has already ended, while the CLI is still open.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'An ops call to a server that is down or unreachable (connection refused or reset, handshake timeout, a dropped link) now tells the model to stop and report it, instead of moving on to the next step.',
          'The small status flyout (the name of the folder, then a tick) no longer pops up over other apps each time a CLI starts working while Argos is on screen but not focused. It shows only when Argos is hidden to the tray or minimized, as intended.',
          'A terminal chat whose conversation Claude Code never titles is named from your first message right away, the name Projects gives it, instead of staying “New chat” until you reopen it from Projects or restart Argos. A title Claude Code writes later still replaces it.',
          'A server whose port accepts and then closes before SSH is ready (a VirtualBox forward with the VM off) no longer leaves the ops call hanging with every later call queued behind it.'
        ]
      }
    ]
  },
  {
    version: '2.2.0',
    date: '2026-10-03',
    sections: [
      {
        title: 'Features',
        items: [
          'Ops scripts, one click away: the activity column lists the runbook’s scripts, folded to one line each. Click one and a confirm row asks before it runs (with a picker for the server or the arguments when the script needs them). Your click replaces the plan the model has to propose; the policy, the approvals, the pinned hash and the ledger apply exactly as for the model.',
          'The eye on a script opens a drawer beside the terminal with its source, line by line, and the sha256 Argos checked against the policy’s pin. A script that prints “== title ==” before each check shows its result as one folded section per check, with an Expand all.',
          'A refused call says why: “sudo rule missing”, “bad script args”, “script not pinned”, “wrong host”, “path not allowed”, “not a simple command” or “never allowed”, instead of “not in runbook” for every refusal.'
        ]
      },
      {
        title: 'Changes',
        items: [
          'The ops agent is told what it cannot do: it has no way to edit files or run local commands, policy.json and RUNBOOK.md belong to the operator, and a command must be spelled as the policy allows it, sudo included. It proposes changes as text instead of offering edits it cannot make.',
          'The changelog now lives in Settings > About, and the Shortcuts button is gone from the rail (Ctrl+/ still opens the sheet).'
        ]
      }
    ]
  },
  {
    version: '2.1.0',
    date: '2026-10-03',
    sections: [
      {
        title: 'Features',
        items: [
          'An intervention left running shows from anywhere: a pip on the Servers entry in the rail (a count when there are several, amber while an approval waits for you), and on the Servers screens a chip with the runbook and the task that takes you back to its workspace. Leaving the workspace never stopped the CLI; there was just no sign of it and no way back.',
          'A halo on the running dot in the sidebar and a thin activity line in the title bar while any chat is working.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'A server saved with a trailing space or an invisible character in its address no longer fails with “getaddrinfo ENOTFOUND” on a perfectly good IP. The name, address, user and paths are trimmed when you save; passwords and passphrases are left exactly as typed. Servers already saved that way work again once you open them and save.'
        ]
      }
    ]
  },
  {
    version: '2.0.0',
    date: '2026-10-02',
    sections: [
      {
        title: 'New look',
        items: [
          'Every screen follows one design: rounded corners only on what you can press, flat surfaces with no card inside a card, colour only where it says something (green ran, amber waits for you, red failed), one primary button per screen, and the thing that needs you at the top of a column on the right, as the only highlighted block.',
          'Editors that need room open as a sheet from the right instead of a modal: adding or editing a host, Permissions, Hooks, Session notifications, Accounts, Labels, the sprint and item editors, the file editor. A sheet closes with its own button or Esc, never by a stray click beside it.',
          'Home is the day: the account’s 5-hour window at the top of the column, then what needs you, what is running and what is uncommitted; on the left the start box, the chats to pick up and the recent projects side by side.',
          'Servers lists hosts and WSL distros on the left; clicking one opens a column with everything the old “More” menu hid: connect, new terminal, Ops, test the connection, check Claude Code, edit, delete or hide. Projects works the same way for a session. Both columns slide open on selection and shut on a click outside them.',
          'The sprint board has the progress, the burndown, today’s standup and whatever is blocked in one column beside it, instead of three tabs. Usage keeps the history on the page and the plan limits in the column, with All or one account; the limit closest to its ceiling is the only tinted block.',
          'Settings is one centred column of rows; the appearance page has a single preview of the theme you are editing. The setup pane for a new terminal no longer asks for the CLI: the account chosen at the top of the sidebar decides it.',
          'A new mark: a dog’s head, Argos, in the title bar and as the app icon.'
        ]
      },
      {
        title: 'Changed',
        items: [
          'Argos is terminal-only. The chat composer and transcript are gone: every chat is the CLI (Claude Code, Codex or Gemini) in an embedded terminal, started from the sidebar, the quick launcher, Home, Planner tasks, the standup and the remote and WSL hosts. The CLI prompts for its own tools, so Argos no longer asks a second time.',
          'Chats from before 2.0 are kept. The original file is saved untouched, the transcript is exported to Markdown, and the chat reopens at the setup pane with a link to both; a Claude chat offers “Resume in terminal”. Settings → General says how many were saved.',
          'The setup pane chooses the CLI, which replaces the model picker. The model is the CLI’s own /model. The default model in Settings is now named for what it still does: background tasks.',
          'Planner opens on the Sprint board. The weekly planner is still there, behind Settings → General → “Show the weekly planner”, off by default.',
          'Ops is organised as interventions. Servers → Ops opens on one screen: the server (one host, locked for the whole run, or any server the runbook allows, where the first use of each host asks you once), the runbook, what you are going to do, and optionally the ticket and the client. The screen says in plain words what the runbook allows before anything starts and lists earlier interventions on that server. The task becomes Claude Code’s first message and the client report’s subject.',
          'The workspace is the terminal and one activity column: a compact run header with Report and Stop, whatever is waiting for you as the only highlighted block with Allow and Deny right there (a plan, where you can skip individual steps; a command; a host), one line per call with its result, and earlier runs folded to a line each. Ops approvals no longer open a modal. The run report is a sheet that reads like a document.'
        ]
      },
      {
        title: 'Removed',
        items: [
          'Live: it listed Claude processes running outside Argos and could take one over, and nothing opened it any more.',
          'Agents and Rooms: custom agent definitions and the room board were only reachable from the command palette and were not used. Saved agents stay on disk.',
          'Planner · Backlog and the memory diagnostic: neither was used. Your repository’s BACKLOG files are untouched.',
          'Routines and the scheduler: scheduled prompts were never used, and Home’s “Next up” went with them. Saved routines stay on disk, never run.',
          'The Git modal, the Review panel, Checkpoints and file authorship: git is done in the terminal, and without the old chat’s tool events there was nothing to record authorship from.',
          'The CLAUDE.md editor: its only entry point was the old chat’s menu.',
          'Home’s “Plan & spend”: it repeated Usage and the sidebar badge.',
          'Quick chat and light mode: both belonged to the old chat. The quick launcher now starts a terminal.',
          'The headless SSH and WSL chats that ran Claude on the host: remote and WSL chats are terminals on the host now.',
          'Budget alerts: they were counted from the old chat’s runs.',
          'The worktree and add-dir toggles in the pre-launch bar: they never reached the terminal.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'An ops runbook picked in a terminal chat started a CLI with no gate, in the home folder. Ops runs now start only from the Ops workspace, where every call goes through the gate.',
          'The ops timeline’s Stop did nothing for a terminal run. It now ends the run and revokes its session.',
          'The pill, the taskbar progress bar and the success flag now follow terminal activity.',
          'Planner showed an empty screen since it became a single entry in the rail; it renders again.'
        ]
      }
    ]
  },
  {
    version: '1.17.0',
    date: '2026-10-02',
    sections: [
      {
        title: 'New',
        items: [
          'Ops chats: operate servers from a runbook, with Claude running here and nothing installed on the server. Pick a runbook folder (RUNBOOK.md, policy.json, scripts/) in the chat’s environment menu; the chat then loses every local tool and gains five that reach the runbook’s hosts over the existing SSH connection: run, script, read, list, write. Every call is parsed into one simple command, checked against a denylist no policy can override, matched to the runbook’s rules, and written to an audit ledger before it runs. A read runs on its own; anything else asks, showing the host, the exact command and the rule that matched. Nothing runs before you approve the model’s plan, which opens as a side sheet that says, step by step, what will run on its own, what will ask you first and what is not allowed.',
          'The ops timeline beside an ops chat shows each call as it happens: host, command, class, decision, exit code and duration, with the output a click away, and the chat’s earlier runs after a restart. When a run ends, Report renders it twice: an internal version with every command, and a client version in formal European Portuguese with commands, paths and addresses removed, which can be saved beside the runbook.',
          'Ops works from the terminal too, and with any CLI. Servers → Ops lists your runbooks; open one and choose Terminal or Chat. In Terminal mode the CLI starts with a small relay that forwards every ops tool call to Argos, where the same gate, approval modal and ledger apply. With Claude Code the CLI’s own Bash, Edit and Write are also switched off; Codex and Gemini get the gated tools but keep their own shell, and the workspace says which guarantee is in force.',
          'A sudo command that needs a password asks for it once per host and run, keeps it in memory only, and never writes it to the ledger.',
          'Settings → Ops audit shows where the ledger lives and verifies a day’s hash chain.'
        ]
      },
      {
        title: 'Improvements',
        items: [
          'A chat set to ask before acting now asks for every tool that is not plainly read-only. Until now only five tools asked (Edit, Write, MultiEdit, NotebookEdit, Bash); MCP servers, web fetches, subagents and process kills ran unprompted, and so would any tool added later. The list is now the other way round: Read, Grep, Glob and the CLI’s own bookkeeping pass, everything else asks.',
          'On an SSH host, the menu item that starts a chat on the host’s own Claude Code says so, and the session view’s “Run log” is now “Typed here” — it only ever held what was typed in the quick-run box.'
        ]
      }
    ]
  },
  {
    version: '1.16.3',
    date: '2026-09-29',
    sections: [
      {
        title: 'Fixes',
        items: [
          'Chats no longer show up as “finished” in the pending bar just because the mouse passed over them. Claude Code tracks every mouse movement, and each one was taken for typing — so the next repaint counted as a turn, even when you never touched the keyboard.',
          'Moving the mouse over a chat waiting on an approval no longer clears its mark; clicking an option still does.'
        ]
      }
    ]
  },
  {
    version: '1.16.2',
    date: '2026-09-25',
    sections: [
      {
        title: 'Fixes',
        items: [
          'Chats no longer show up as “finished” in the pending bar when nothing ran. Opening a chat, or leaving it, told its CLI the terminal had gained or lost focus, and the redraw that followed was taken for a turn — so a notification you had just opened could come straight back.',
          'Clicking into a blank new chat no longer counts as using it, so an untouched draft can still be reused instead of staying in the sidebar.'
        ]
      }
    ]
  },
  {
    version: '1.16.1',
    date: '2026-09-24',
    sections: [
      {
        title: 'Improvements',
        items: [
          'Updates keep a log. Every check, download and install — and every error, with its full message — is written to `logs/updater.log` in Argos’s data folder (`%APPDATA%\\argos` on Windows, `~/.config/argos` on Linux). Until now a failed update left no trace outside the one-line status in Settings.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'Shift+Enter in a terminal chat starts a new line instead of sending the message. The terminal sent the same keystroke for Enter and Shift+Enter, so the CLI could not tell them apart.'
        ]
      }
    ]
  },
  {
    version: '1.16.0',
    date: '2026-09-24',
    sections: [
      {
        title: 'Features',
        items: [
          'The SSH file browser takes drag and drop: files and folders dragged in from Explorer upload into the folder you are looking at, or into a folder row you drop them on, and a row dragged onto another folder moves there.',
          'An up arrow in the SSH file browser’s toolbar goes to the parent folder — and takes a drop too, to move or upload one level up.',
          'Linux builds: every release now ships an AppImage alongside the Windows installer, and it updates itself the same way.',
          'On Linux, signing in to an account opens your own terminal — whatever `xdg-terminal-exec` or `$TERMINAL` names, or the first common emulator installed — instead of one only Debian ships; Argos finds claude, codex and gemini in `~/.local/bin` and mise’s shims even when started from the app launcher; and “Open at login” writes an autostart entry that actually takes effect.'
        ]
      }
    ]
  },
  {
    version: '1.15.3',
    date: '2026-09-24',
    sections: [
      {
        title: 'Fixes',
        items: [
          'Ctrl+click on a link in a terminal opens it in your browser. A URL printed as plain text was never recognised as a link at all, and one the CLI marked up as a link answered a click with a blocking confirmation dialog. A plain click is still the CLI’s, as it is in VS Code and Windows Terminal.',
          'Files copied in Explorer paste into a terminal as their paths, and files dragged onto a terminal land the same way — before, both did nothing. In a WSL chat the distro itself is asked what to call the file, so the path is right even for one that mounts its drives somewhere other than `/mnt`; over SSH nothing is typed, since the file is not on that machine.'
        ]
      }
    ]
  },
  {
    version: '1.15.2',
    date: '2026-09-22',
    sections: [
      {
        title: 'Fixes',
        items: [
          'Chats no longer report a finished turn just for having been reopened. The previous version stopped counting a CLI’s own repaint as work, but bounded it by the terminal falling quiet — and a CLI starting up does not oblige: on a chat being resumed the first pieces of its screen arrive within a second and the next only two and a half seconds later, so the burst was taken for over and the rest of the start-up screen read as a turn. Reopening the app is where that showed: every chat you had open relaunches its CLI at once, none of them on screen, and the bar of pending chats duly announced each one as having finished something. A CLI nobody has typed into has nothing to be working on — resuming a chat replays it, it does not carry on with it — so a terminal that has just been launched now stays out of the running list until something is actually typed into it, however long its screen takes to paint and in however many pieces.'
        ]
      }
    ]
  },
  {
    version: '1.15.1',
    date: '2026-09-22',
    sections: [
      {
        title: 'Fixes',
        items: [
          'A chat you only open and leave no longer turns up in the bar of pending chats as one that finished. Argos reads a terminal chat as working from what its terminal prints, and two of those bursts are its own doing: the whole start-up screen of a CLI when the chat’s terminal is spawned, and the full redraw a terminal app does whenever it is resized — which includes the size nudge Argos itself sends on reattach, precisely so the CLI repaints what you are coming back to. Both raised and dropped the working mark, and a mark dropping while the chat is off screen is exactly what that bar reports as a turn having ended, so walking in and out of a WSL chat was enough to be told two of them had finished. Those repaints are now recognised as Argos’s own and end when the terminal falls quiet, however long that takes coming back from a WSL distro or a box over SSH; a chat that really is working stays marked across a resize, and whatever the CLI paints after a keystroke of yours still counts as the answer to it.'
        ]
      }
    ]
  },
  {
    version: '1.15.0',
    date: '2026-09-21',
    sections: [
      {
        title: 'Changes',
        items: [
          'The Git panel can be reached from a chat run in the terminal. It only ever opened from the floating ⋯ menu over the transcript, and that menu is hidden for as long as the embedded terminal is up — it would otherwise sit over the terminal’s own surface — so a chat driven from the terminal, which is most of them, had no way to it at all: not the menu, not the palette, not a key. The terminal’s bar now carries a Git button beside Restart, that bar being the only chrome on screen in terminal mode. A terminal that is nobody’s chat — the Remote Session pane, a tile in the Live view — does not offer one, having no repository to point at. Review joins it there, and all three are in the command palette too, which answers in either mode and costs no room on screen — the Review entry names the direction it will take you, the panel usually being off-screen behind the palette when you ask for it. The review panel had always been able to sit beside a terminal — it is a column of its own, and a chat that had it open before switching kept showing it — there was just nothing left on screen to turn it on with.',
          'Ctrl+/ opens a list of every keyboard shortcut Argos answers to, grouped by where it applies and narrowed by typing; the nav rail and the command palette reach it as well. The keys were spread across the window, the terminal and each dialog, and nothing in the app had ever named them, so the only way to learn one was to be told. The quick launcher’s line reports the chord that actually got registered when Argos started rather than the one it asked for — Alt+Space is often already owned by another launcher, and what you have to press is whatever it fell back to.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'A Codex chat stops being marked as waiting on you the moment you answer it, instead of some way into the turn that follows — or never. The mark used to come off when the terminal looked busy again, and Codex keeps its elapsed-time line ticking underneath an approval prompt: the terminal never falls quiet, so answering the prompt changed nothing Argos could read, and the chat sat there amber in the list and in the bar of pending chats while the terminal beside it said it was working. Argos now takes the keystroke you answer with as the answer — it is the one that carries it to the CLI — and still watches for work resuming, which covers an approval that times out or is answered somewhere Argos is not the one typing. A window opened while a chat is already parked on a prompt now shows that too: the notification behind the mark is sent once, and anything not listening at that moment used to miss it.'
        ]
      }
    ]
  },
  {
    version: '1.14.0',
    date: '2026-09-21',
    sections: [
      {
        title: 'Changes',
        items: [
          'The Git panel groups a chat’s changes by which chat wrote them — this chat, another chat, or nobody — with each group staged in one press, and it says outright in the header when the tree holds work that is not this chat’s. Argos now keeps a record of which chat wrote which file: it used to keep one only in memory, only for chats run from its own composer, and only until the app closed, which left out every chat driven from the terminal and every run that went out to WSL or SSH. A chat older than the record is read back from its checkpoints and, for Claude Code, from the transcript its own CLI wrote; a file nobody claims is shown as unclaimed rather than pinned on somebody.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'A Codex chat waiting on you to approve a command is marked as waiting, in the chat list and in the bar of pending chats, instead of looking like a chat that had finished. That prompt is drawn inside the terminal and never reaches Argos’s own approval queue, so the two states were indistinguishable from the outside — both were simply a terminal that had gone quiet, and the one needing you to act was the one shown as dealt with. Argos now asks the Codex it launches to announce itself through the terminal’s own notification sequence, and reads that back out of the terminal: structured, so it does not break the day a prompt is reworded. The mark clears by itself when the CLI starts working again, which is what answering the prompt does.',
          'A Codex chat driven from the embedded terminal takes the name of the conversation it started, instead of staying “New chat” for good. A Claude chat names its session before its CLI launches and hands it over with --session-id, so Argos can always find the transcript it will write; the Codex CLI accepts no such flag, so the conversation got an id Argos was never told and there was nothing to look up. Argos now asks Codex what it has — through the CLI’s own app-server, so it does not matter which of the two stores that install keeps its history in — and claims the conversation recorded in the chat’s folder just after that chat’s terminal came up. The claim is made as narrowly as the facts allow: same folder, not before the terminal, not already taken by another chat, and oldest first, so two chats opened in one folder take their own. Where it cannot be sure it claims nothing and the chat keeps the name it had. Only a chat still called “New chat” is renamed.',
          'A chat driven from the embedded terminal shows that it is working whichever CLI it is running. The dot in the chat list, and the bar of pending chats above it, both read Claude Code’s own record of which of its sessions are busy — so a Codex or Antigravity chat, which has no such record, and which in Codex’s case cannot even be handed a session id to keep one under, sat there looking idle for the whole of every turn. Argos now also watches what the terminal itself puts out: a CLI part-way through a turn streams continuously, and one waiting at its prompt says nothing at all, which tells the two apart without depending on anything a particular CLI chooses to publish. What a keystroke echoes back is discounted, so typing into an idle chat does not light it up, and where Claude Code does publish its status that is still what is believed.',
          'An image pasted into a WSL chat is attached to the conversation, the way it already was locally, instead of arriving as a file path typed at the prompt. Argos took it that a CLI inside a distro could never reach the Windows clipboard, so it always wrote the picture into the distro’s /tmp and typed where it had put it. Claude Code there reads the clipboard through Windows itself whenever the distro has interop, which most do. Argos now asks the distro once, when the terminal opens: where the answer is yes the paste is handed to the CLI and shows up as “[Image #1]”, and where it is no — no wl-clipboard, no xclip, no interop — the file and its path are still what you get. A terminal running a plain shell rather than a CLI gets the path too, that being the only form it can do anything with.'
        ]
      }
    ]
  },
  {
    version: '1.13.0',
    date: '2026-09-18',
    sections: [
      {
        title: 'Changes',
        items: [
          'A hidden chat list leaves a small tab on the edge of the rail, where the list used to be — press it to bring the list back. Pressing Chat in the rail still does the same, but nothing on screen said so.',
          'The bar of pending chats shows each chat’s state on the pill itself instead of in small print beside it. A chat still working has an arc of accent running round its border, one waiting on you turns amber with an alert icon, and a finished one keeps its green tick. “finished” and “needs approval” were easy to miss, and a chat that was still working had no mark at all. The bar’s label counts each state, and hovering a pill spells it out. A long chat name now shortens with an ellipsis instead of pushing the account chip out of the pill.'
        ]
      }
    ]
  },
  {
    version: '1.12.0',
    date: '2026-09-18',
    sections: [
      {
        title: 'Fixes',
        items: [
          'Clicking a notification opens the conversation it is about, in the chat. It used to land on the Projects list with the conversation in a reading panel beside it — and when the conversation could not be matched against that list, it stopped there and opened nothing, which is how a click came to do nothing at all. A conversation already open in Argos is brought forward rather than resumed a second time, and one only on disk is resumed into a chat, archived transcripts included. Projects is still where a conversation that is nowhere to be found leaves you, because that is somewhere to go looking.',
          'A chat started in a WSL folder from a project group’s “+” knows it runs in WSL. It was handed the folder in the only spelling a plain Windows program can use — the \\\\wsl.localhost\\… share — and nothing recorded which distro that was. The terminal went into the distro anyway, correctly, so the CLI and its transcript lived there while the chat still called itself local with a Windows path. Everything here that keys off the distro then looked in the wrong place: the visible symptom was a terminal chat stuck on “New chat”, never picking up the conversation’s name or its messages, and its environment chip and account were wrong for the same reason. Chats already created this way repair themselves.',
          'A notification answers the click it was shown for. The object holding that click was released as soon as the toast was on screen, so it could be collected while the notification was still sitting there — and a collected one does nothing when pressed. It happened often enough to look like the notifications were not wired up at all, and rarely enough to look random. Note that a toast left unanswered for a minute still stops responding by design: the process behind it does not wait around, and by then the app itself is the better place to answer.',
          'Switching accounts no longer carries off a terminal chat that is still running. An empty chat follows the account you pick, and “empty” was judged by messages alone — which a terminal chat has none of until its transcript catches up, often not before the run is over. So the chat you were watching was moved onto the other account mid-run, vanishing from the list you were on. A chat you have used in the terminal now stays where it is.',
          'The bar of pending chats names an account only when the chat is not on the one you are using. It used to name every account as soon as the bar held chats from more than one place, so a WSL chat beside a local one put your own account’s name on the local chat — while a lone chat on your default account went unlabelled even when you were looking at another one. WSL and remote chats still always say where they run.'
        ]
      },
      {
        title: 'Changes',
        items: [
          'The chat list can be folded away to give the panes its width: use the button beside the account at the top of the list, and press Chat in the rail — while already in Chat — to bring it back, or to hide it again. It stays the way you left it the next time Argos opens.',
          'A chat in the bar at the top of the window can be dragged onto the panes, just like a row from the chat list, to open it beside the one you are in — or in its place, dropped in the middle. That includes chats on another account, which the chat list does not show while you are on this one; the account you are typing in is still the one the sidebar follows.',
          'A chat that finishes while you are somewhere else stays in the bar at the top of the window, marked finished, until you open it. The bar used to list only chats still working, so the moment one was done it vanished — and with the notification already gone, the only way to find out what it had to say was to go looking in the chat list, possibly under another account. Open it from there, or press × to mark it read. Being on Home or Projects now counts as not looking at a chat, even one still sitting in a pane behind them.',
          'New terminal no longer guesses which folder to open in. It used to inherit one from whichever chat happened to be open, which a terminal — a CLI process that starts where it is told and cannot be moved afterwards — leaves you to discover only once it is up. It now asks first, on the same short setup screen a terminal gets when it has no folder at all. A folder that was actually named still skips the question: a project group’s “+”, “Open with Argos”, or the start box on Home. In Chat mode nothing changes, because there the folder is on show under the composer and repointing it costs nothing.'
        ]
      }
    ]
  },
  {
    version: '1.11.0',
    date: '2026-09-18',
    sections: [
      {
        title: 'Features',
        items: [
          'A new terminal asks where it should run before it starts. The row that picks the environment, folder, worktree and extra working directories only ever existed under the chat composer, which Terminal mode hides outright — so a terminal started with no chat open to inherit a folder from opened in your home directory, filed under “No folder”, with nowhere to point it. A terminal that does not know where it runs now opens on a short setup screen instead, and the CLI starts when you press Start terminal. One that already knows — a project group’s “+”, “Open with Argos”, the start box on Home, a WSL distro or a remote host — starts straight away, as before.'
        ]
      }
    ]
  },
  {
    version: '1.10.1',
    date: '2026-09-17',
    sections: [
      {
        title: 'Fixes',
        items: [
          'The terminal opens again in a chat that runs inside a WSL distro. It failed with “File not found (wsl.exe)” whenever Argos had been started by Windows at login: the terminal library resolves a bare program name itself, and hands back nothing at all when that name also happens to sit in the directory Argos was started from — which, for a program started at login, is the very directory wsl.exe lives in. Argos now gives it the full path. PowerShell chats were never affected, which is what made it look like a WSL problem.',
          'A chat that runs inside a WSL distro or on a remote host is listed under the account it was created with again, instead of under every account. It runs against the login that lives there rather than the account it carries, which is why it had been let through, but a chat started while working on one account turning up in another’s list reads as a leak between them. Opening one moves the sidebar onto its account like any other chat, and its row still says where it runs.'
        ]
      }
    ]
  },
  {
    version: '1.10.0',
    date: '2026-09-16',
    sections: [
      {
        title: 'Features',
        items: [
          'Two to four chats or terminals side by side. Drag a conversation out of the sidebar and onto the workspace: drop against the outer third of a pane to open it beside that pane, drop in the middle to open it in place. The highlight covers exactly where it will land, so the choice is visible before letting go, and a conversation already open somewhere lights that pane instead — a drop just moves focus there, because two terminals sharing one process would fight over its size forever.',
          'Dropping high or low in a pane asks for a grid instead of a column: three panes become one large pane with two stacked beside it, four become a 2×2. The vertical zones sit inside the middle band so the side zones keep the hit area they had — columns are the common case, and a grid spends the height a CLI needs for its transcript, so it is somewhere you aim rather than somewhere you land by accident. With a single pane on screen the vertical zones do not exist at all.',
          'The boundary between panes can be dragged, on both axes, and the widths are remembered. A pane cannot be squeezed below 15%. Changing how many panes there are throws the old fractions away rather than rescaling them, which would hand you widths you never chose.',
          'Ctrl/Cmd+1 to 3 focus a pane and Ctrl/Cmd+Shift+W drops the focused one from the layout. Closing a pane only removes it from the layout: the CLI keeps running and the chat stays in the sidebar, which is a different and deliberately gentler thing than the close button inside a terminal.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'Copying from a CLI running inside a WSL distro now reaches the Windows clipboard. A distro without Windows interop has no clip.exe, powershell.exe, wl-copy or xclip to reach a clipboard through, so Claude Code falls back to asking the terminal to copy for it — and that request was being parsed and dropped. It reported the text as copied, correctly from where it stood, and nothing arrived. Terminals over SSH had the same gap. Requests to READ the clipboard are still refused, because that direction would let anything printing to a terminal pull your clipboard into the session.',
          'Switching model from the command palette applies to the chat you are looking at. The palette builds its entries once and keeps them, so “Use <model>” carried whichever chat was open when the list was last built and could set the model on one you had already left.',
          'The Review panel stops being forgotten. Every pane kept its own copy of which chats have it open and wrote the whole thing back on each toggle, so with two panes open one would quietly drop the other’s entry. It survived in memory until a restart, which is what made it look random.',
          'Widths dragged in a grid layout survive a restart. They were validated against the number of panes, but they belong to tracks — four panes share two columns in a 2×2 — so every fraction a grid had saved was discarded on the way back in and the dividers reset to equal.'
        ]
      },
      {
        title: 'Changes',
        items: [
          'Terminals in the workspace panes paint on the GPU. Four CLIs streaming at once is far more work than the previous renderer was meant for. The Live view keeps the old renderer on purpose: it mounts one terminal per running process with no ceiling, and the browser caps how many GPU contexts a window may hold, so accelerating everything would start evicting them. If a context is lost anyway — a laptop waking, a GPU switching — the terminal drops back to the old renderer with its scrollback and session intact.',
          'Opening CLAUDE.md, Checkpoints or Git from a pane acts on that pane’s chat. They used to act on whichever chat was focused, which is the same thing until two are on screen.'
        ]
      }
    ]
  },
  {
    version: '1.9.5',
    date: '2026-09-16',
    sections: [
      {
        title: 'Features',
        items: [
          'A Codex conversation can be renamed, archived, moved and deleted like any other. Every one of those actions used to fail with “this conversation is no longer on disk” — the file was there, Argos simply refused to touch a transcript Codex had written. Each now goes through Codex’s own mechanism, so the CLI sees it too: the name lands in Codex’s session index, archiving moves the transcript into its archive directory, and deleting removes it. Moving is the one that works differently: Codex files a conversation by the folder recorded inside it, so moving rewrites that folder and resuming starts there — the panel says so before you confirm.',
          'Tags on a Codex conversation. They are kept by Argos rather than written into the transcript, because a Codex transcript is read back strictly and a line Argos invented could break the conversation itself — so the Codex CLI does not see them, but renaming, merging or deleting a label still reaches every conversation carrying it.',
          'The terminal has a close button in Terminal mode. There was no way out of it: closing meant picking another chat. Closing ends the terminal and drops back to the welcome pane; the chat stays in the sidebar and opening it again starts a fresh terminal.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'A project reached through a mapped WSL drive is one project again. A folder opened as X:\\home\\me\\proj and as \\\\wsl.localhost\\Ubuntu\\home\\me\\proj is the same folder, and the sidebar and Home already knew that — the Projects list did not, so it showed the same project twice, with its conversations split between the two rows.',
          'Pressing Chat in Terminal mode opens the welcome pane instead of dropping you back into a terminal left running. A terminal is a live CLI process, and landing on it at whatever prompt or half-typed command it sits on is not what the rail entry asks for. The terminal keeps running and stays one click away in the sidebar.'
        ]
      },
      {
        title: 'Changes',
        items: [
          'The Chat/Terminal switch now lives only in Settings. It sat above the Chats/Files tabs as well — the surface it was easiest to hit by accident, on a choice that decides what every chat in the app is.',
          'Connection no longer offers a Claude Code vs API key choice. Chats run under the accounts managed in Accounts, which is where that decision has actually been made for some time.'
        ]
      }
    ]
  },
  {
    version: '1.9.4',
    date: '2026-09-15',
    sections: [
      {
        title: 'Fixes',
        items: [
          'A plan limit warning fires once per window instead of on every refresh. Near or past a limit, the same “Plan limit warning” arrived every ten minutes, and in pairs once past 95% — one per threshold, word for word the same. Each window now warns once at 85% and once at 95%, a jump straight to the limit sends a single warning, and a new window starts over.',
          'Closing a chat no longer switches you to another account. The open chat decides which account the sidebar is on, and closing it opened whichever chat was first in the list — often one on a different account, so the whole sidebar moved with it. It now opens the next chat on the same account, or the welcome pane when there is none. Switching accounts only ever happens when you pick one.'
        ]
      }
    ]
  },
  {
    version: '1.9.3',
    date: '2026-09-15',
    sections: [
      {
        title: 'Features',
        items: [
          'A chat whose terminal started Claude Code without the chat’s own session id finds its way back to it. When the launch fell through to a bare claude — a CLI too old for --session-id, or a terminal started by an older build — the CLI picked an id Argos was never told, and the chat lost its title, transcript and running dot for good. Argos now matches the claude process running under that chat’s terminal and adopts its id. Local shells only, and when two sessions share one terminal it adopts neither rather than guess.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'Entering the chat view no longer creates a chat. In Terminal mode a chat is a CLI process starting in some folder, so merely passing through the view spawned a terminal nobody asked for and filled the sidebar with chats never started on purpose. A chat is created when New chat is pressed; arriving at the view shows the chat you were in, or the welcome pane. Picking an account follows the same rule.',
          'A new chat names its Claude Code session before its terminal starts. The id used to arrive a moment after the CLI had already been launched without one, so the chat could never be matched back to its session — no title, no transcript, no running dot.',
          'A new chat’s terminal no longer opens with a red “No conversation found with session ID”. The launch tried to resume the chat’s session before creating it, and a brand-new chat has nothing to resume; it now creates first and still falls back to resuming.',
          'A chat driven from the terminal shows in Home’s running list. The list only knew Argos’s own runs and dropped the matching CLI row as a duplicate, so a busy terminal chat appeared in neither half.'
        ]
      }
    ]
  },
  {
    version: '1.9.2',
    date: '2026-09-15',
    sections: [
      {
        title: 'Features',
        items: [
          'Argos works in one of two modes: Chat or Terminal. Until now “open new chats in” only chose which panel a new chat landed in, and every chat carried its own toggle on top of that — so a terminal user still had a composer, a model picker and a Quick chat the CLI decides for itself, and could be dropped back into a transcript by opening a chat from anywhere else. The switch sits above the Chats/Files tabs, and in Settings. In Terminal every chat is the CLI, with no composer and no way to flip a single chat back; in Chat the embedded terminal is not offered at all. A config that already said Terminal carries over.',
          'A prompt started outside the chat view lands in the terminal when that is the mode. Home’s start box, the tray and the quick launcher all used to post a message into a transcript and let Argos drive the run — which, in Terminal mode, meant it landed nowhere. The chat is created exactly as before, with the folder, model and account you chose, and the prompt is typed into the CLI once it is up. Once per terminal: restarting one does not silently re-run the task.',
          'The bar of chats still working says which account each is on. With runs on more than one account, or a single run on something other than the account you are using, the name was missing from the one place that lists them all.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'The bar of chats still working counts chats driven from the embedded terminal. It only knew about runs Argos itself had started, so a terminal chat was missing from exactly the strip you use to find your way back to it — even while the rail badge and the sidebar dot showed it working.',
          'A chat that runs inside a WSL distro, or on a remote host, is labelled by where it runs instead of by an account it never used. Every chat is created carrying an account id, but one running against a CLI login inside a distro is not on that account at all, and both the working-chats bar and the chat list were naming it.',
          'The chat list no longer hides a WSL or SSH chat behind the account picker. Filing those chats under the account they merely carry cut both ways: the chat vanished from every account’s list but one, and opening it dragged the whole sidebar onto that account — hiding the local chats of the account you were actually working in, on nothing more than which chat you last clicked.'
        ]
      }
    ]
  },
  {
    version: '1.9.1',
    date: '2026-09-15',
    sections: [
      {
        title: 'Fixes',
        items: [
          'The Projects list shows a project’s name and nothing else. Projects that shared a name had started arriving with a parent folder in front of it — Ubuntu/jdl, Ubuntu-DevOps/wm-project, X:/infra-automations — which made the list harder to read than the ambiguity it was solving. The distro badge beside the name, and the full path on hover, still tell two projects of the same name apart.'
        ]
      }
    ]
  },
  {
    version: '1.9.0',
    date: '2026-09-15',
    sections: [
      {
        title: 'Features',
        items: [
          'Sprints can be closed. “Complete sprint” sits in the sprint’s ⋯ menu and opens on the numbers — points and items done, what is left — then asks the only question closing a sprint really poses: where the unfinished work goes. Hand it to a sprint already on the board, roll it into a new one that starts the day after this one ended, or leave it on the record. The closed sprint keeps a Completed badge, its board turns read-only until you reopen it, and it drops to a Completed group at the bottom of the sprint switcher instead of sitting above the sprint you are actually working in.',
          'The sprint importer also fetches pending merge requests. It is now “Import from GitLab” (or GitHub) in the sprint’s ⋯ menu, with a picker for issues, merge requests, or both — pending meaning open: not yet merged or closed, drafts included. Each merge request arrives with its reference, its source → target branches, whether it is a draft, and whether it is still waiting on review, so a sprint can hold the work that is finished-but-not-landed and not only the work not started. A mixed list tags which rows are which.',
          'Imported items carry their forge reference. The card shows #481 or !49 next to the points, and the item opens with its kind, its reference and a link straight to the issue or merge request — before, the number was buried in the notes text and there was no way back to GitLab. Items imported earlier still show theirs: the reference is read back out of the notes when the field is missing.',
          'The sprint importer speaks GitHub as well as GitLab. Which one a sprint talks to comes from the project’s own git remote — including self-hosted installs on their own domains — and the forge with an MCP configured decides the rest; with both configured, the remote breaks the tie. Every noun follows: pull requests on GitHub, merge requests on GitLab, in the picker, the buttons and the item detail. One caveat the app now handles rather than hides: GitHub numbers issues and pull requests in one sequence, so a bare #49 there cannot say which it points at — imported rows have to state their kind, and one that doesn’t is kept rather than filed under a guess.',
          'Wording that said “Claude” where any provider could be running no longer does. Routines execute under whichever model you pick — Claude, Codex or Antigravity — and so do agent suggestions and the sprint board’s standup and import, but the copy and the error messages still named one of the three. The week planner’s assist keeps saying Claude, because it genuinely is Claude-only.',
          'The start box on Home offers every provider, not just Claude. It was filtered to the default provider’s models with a Claude-only account list beside them — a restriction with nothing behind it, since a chat started there runs through the same engine lookup as any other. The model pill now groups Claude, Codex and Antigravity, the account pill follows whichever provider you pick rather than offering a login that cannot run the model, and a Codex or Antigravity prompt no longer refuses to start on a signed-out Claude. Settings says which logins live where too: Connection is the Anthropic one, Accounts covers all three.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'Home stops leaving a column-wide gap down the left of the window. The columns were fixed tracks, so one with nothing in it kept its share of the width — and with nothing waiting on you and nothing running, which is the ordinary state of the view rather than a rare one, the first column was blank and everything else sat squeezed to the right of it. A column with no sections is no longer drawn, and the ones left divide the width between however many turned up.'
        ]
      }
    ]
  },
  {
    version: '1.8.0',
    date: '2026-09-14',
    sections: [
      {
        title: 'Features',
        items: [
          'Argos opens on Home. It answers the question you actually arrive with — what needs me now — across every chat at once: approvals waiting on you, chats and CLI sessions running, projects with uncommitted work, how much of the plan is left, and the last few conversations with their closing line. The chat you were in is one click away in the rail, where it always was.',
          'A place to type on the landing screen. Write the prompt and press Start; the three pills under it choose where it lands — project, model, account. The project list offers projects already opened here, plus one entry that picks a new folder.',
          'The counters in the Home header are buttons. Each jumps to the section it counts and flashes it, and says the whole sentence on hover, rather than being a number with no way through.',
          'Codex conversations appear in Projects, beside the Claude Code ones. A folder worked on with both CLIs showed half its history and hid the other half. They share the same path encoding, so one folder is one row whichever CLI wrote the transcript.',
          'Filter Projects by account. Chats from a work login, a personal one and Codex sat mixed together with nothing to tell them apart. The filter is by account, not by machine — the local machine and two WSL distros under one login are one entry — and each session says which account it came from when that tells you something.',
          'A project is called what you call it: the name you gave it, then the repository’s own name, then the folder’s. The folder here is claude-gui and the repository is argos, and until now every list said claude-gui. The Sidebar, Projects and Home all ask the same place, so a rename in one shows up in the others.',
          'The Review panel remembers being open. Whether the diff sits beside the transcript is a working preference, and reopening it on every launch was the kind of friction that teaches people not to use a feature.',
          'The Review panel says what a restore point holds. It named a checkpoint and nothing else; it now says when it was taken, how many files it covers, and answers the only question worth asking before restoring — how many files would actually change — without leaving the panel.',
          'Checks that are running are separated from checks that finished. One list showing the command running now among the last five that already ran made the live one hard to find.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'One row per project in the Projects list. The same folder was listed several times over — Claude-GUI twice, jdl three times — because a Windows path, its Git Bash spelling and the three ways to address a WSL directory all counted as different projects. The chat list had already been taught this; the project list had not.',
          'Move and delete reach every directory a project is recorded under, so “delete project” no longer leaves the project on screen. With an account filter on they reach that account’s directories and not the ones the filter is hiding.',
          'Unarchiving a project works when it is recorded more than once. Unarchiving one directory while a sibling stayed archived left the project in the Archived tab, looking like the click did nothing.',
          'A Codex session cannot be resumed by the Claude Code CLI, and Argos no longer pretends otherwise: double-click, Enter and the Resume button open the transcript for reading, and the button says why.',
          'One slow repository no longer holds every row of Home’s project list in its spinner. They resolved together or not at all, so a WSL path or a drive that had gone away left the whole list looking broken rather than partly late.',
          'Today’s spend is today’s. The daily totals were keyed off UTC, so between local midnight and UTC midnight the figure was yesterday’s.'
        ]
      }
    ]
  },
  {
    version: '1.7.1',
    date: '2026-09-09',
    sections: [
      {
        title: 'Changes',
        items: [
          'Live and Agents are not in the rail for now. Nothing about either was removed — the views are still there, still work, and the command palette still opens them — they are just not taking up a place in the rail while they are being worked on.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'One folder is one project again, this time for a folder inside WSL. The same directory reaches the sidebar three ways — `/home/me/proj` from a chat running in the distro, `\\\\wsl.localhost\\Ubuntu\\home\\me\\proj` from the Windows side, and `Z:\\home\\me\\proj` when that root is mapped to a drive letter — and every spelling opened a heading of its own, all with the same name. They fold onto the UNC one now, chosen because it is the spelling both sides can use: Windows opens it directly, and anything launched inside the distro translates it back first. So the group’s “+” gives you a chat with a working directory that exists, whichever kind of chat sat in the group before it.',
          'A chat that recorded a bare POSIX path and no distro of its own still joins its group, on the evidence of another chat in the same folder that named one. A path two distros both claim is left where it is rather than guessed at — merging two folders that are not the same folder is the worse mistake.',
          'A folder opened from inside a distro as `/mnt/c/dev/proj` now groups with the Windows chats working in `C:\\dev\\proj`, because that is the same folder — the distro is only looking at it through a mount. Two distros mounting the same drive land in the one group rather than one each. A path has to be known to be inside WSL for this: on a Linux host reached over SSH, `/mnt/c` is an ordinary mount point and is left alone.',
          'The Git Bash spelling of a Windows path joins its folder too: a chat that recorded `/c/Users/me/proj` sits with the ones that call it `C:\\Users\\me\\proj`. Only where the path says `Users` or `Windows`, which is what makes it safe to read as a drive at all — `/c/dev` could be a real directory on a real Linux machine, so it is left as one.'
        ]
      }
    ]
  },
  {
    version: '1.7.0',
    date: '2026-09-09',
    sections: [
      {
        title: 'Features',
        items: [
          'Rename a conversation from the chat list — double-click its name, or use the pencil. A chat was named once, from its first prompt, and after that you were stuck with it. When the chat has a Claude Code conversation behind it the same title is written there too, so the two never disagree.',
          'A chat that is working now says so from across the room: an accent border travels around its row in the list, amber when it is waiting on you. It reads the same registry Live sessions does, so a chat busy in its terminal — never something Argos itself was running — finally looks different from one sitting idle.',
          'A chat that answered while you were elsewhere says so: its name goes bold and an accent dot sits at the end of the row until you open it. A finished run and an idle chat used to be the same row, so the only way to find out whether the thing you walked away from had replied was to click it.',
          'The Chat entry in the rail carries a count of the chats currently running, the same badge Servers already had. It counts the ones the live registry reports busy too, so a chat working away in its terminal is included rather than only the runs Argos started itself.',
          'Name a project whatever you call it. Double-click a project heading in the chat list, or use the pencil — the folder stays claude-gui and the heading says Argos. The name is filed with the project, so it survives moving the folder and is forgotten when you forget the project.',
          'Notifications can be switched on from the panel that explains them. It used to hand you a block of JSON and leave the edit to you, which is why most people reading that panel still had no notifications. The block is still there for the WSL case and for anyone who would rather paste it, but the button writes it through the same validating merge the Hooks panel uses.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'A chat you drive from the embedded terminal is a real chat now. It used to be a ghost: the CLI invented a session id inside the pty and told nobody, so the chat stayed called “New chat” forever, none of the conversation reached Argos, and reopening it started a stranger instead of resuming. Argos now decides that id before the CLI launches, then reads the conversation back — the title Claude Code gave it, and the whole transcript, so closing the terminal leaves you looking at what was said.',
          'Live sessions stops listing sessions that ended months ago. A WSL row was shown on the strength of its registry file alone — and those files outlive the process that wrote them, so one distro here contributed forty-one rows for one running claude. Each is now checked against that distro’s own /proc, matching the recorded start time exactly so a recycled pid cannot pass for the session that used to hold it.',
          'One folder is one project again. The chat list keyed its groups by the exact path string a session recorded, so the same folder reached as claude-gui by one session and Claude-GUI by another split into two headings with the same name — on a filesystem where those are the same directory.',
          'Saving a hook no longer quietly drops the parts of it this app does not model. Anything beyond the command itself — a timeout, or whatever a later Claude Code adds — was rebuilt away every time the Hooks panel wrote, deleting settings you had put there by hand.',
          'The chat you are already looking at stops running its border animation. The travelling edge exists to catch your eye from across the list, which is not a job that needs doing on the one row already on screen.'
        ]
      }
    ]
  },
  {
    version: '1.6.0',
    date: '2026-09-09',
    sections: [
      {
        title: 'Features',
        items: [
          'Settings is a screen now, not one long modal. A list of sections down the left — Appearance, General, Connection, System, About — and Back to app returns you to whatever you were looking at, not to a new chat.',
          'A light theme and a dark theme, chosen separately. Picking Gruvbox for the evening no longer means Gruvbox at ten in the morning: each side keeps its own palette, and Mode decides which one is showing — or hands that decision to Windows.',
          'Sixteen more palettes, so thirty in all: GitHub, Codex, Catppuccin, Everforest, Gruvbox, Linear, Notion, One, Proof, Raycast, Rose Pine, Solarized, Vercel, VS Code Plus, Xcode and Absolutely. Every one of them was checked against the contrast standard in both modes rather than eyeballed, and four had their muted text darkened because it failed.',
          'Override a palette instead of settling for it. Accent, background and foreground each sit at Default until you say otherwise, and everything else follows: set a background and the whole ladder of surfaces, borders and hovers is derived from it; set a foreground and the two muted text steps come with it.',
          'A contrast slider, for a palette you like except for how close its surfaces sit. It works on a preset you have not otherwise touched, which is the whole point of it.',
          'Choose the interface font, the reading font for messages, and the font for code, each from what is actually installed — the list is filtered by measuring text, so it cannot offer you a font your machine would silently replace. Interface and code sizes are sliders in px.',
          'Both themes are previewed side by side while you edit them, in a small mock of the app itself, down to a diff in a code block. The preview of the theme you are not currently using is real: it is computed with the same maths that paints the app, not borrowed from the theme on screen.',
          'A translucent sidebar, if you want one. Be told what it is: the panel goes partly transparent over the app’s own window, which is not the Windows acrylic effect — that needs a different kind of window and may follow.',
          'When Mode follows the system, the app now actually follows it. Windows switching to dark at dusk repaints the main window, the quick launcher, the toast and the status pill — those three used to read the theme once when they opened and never look again.',
          'A Review panel in a chat, behind the ⋯ menu: what the working tree has changed, the commands this session ran and how they ended, and the restore timeline — next to the conversation they are about, and visible while a run is going. Each of those was a separate modal you could not have open at the same time as anything else.',
          'A routine that came due while Argos was closed can now run when you reopen it, instead of always being skipped. Per routine, because a five-minute poll and a daily report do not want the same answer.',
          'A remote or WSL run asks once, up front, showing the machine, the folder and the fact that per-tool approvals do not exist on that transport. Approvals for the chat you are looking at now appear inside it rather than as a window over it — including when the terminal panel is open, which is where they used to be unreachable.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'A conversation over SSH, and every remote file browse, now verifies the machine it is talking to. There was no host-key check at all: whatever answered the address was trusted, and the credentials went to it. First contact shows you the fingerprint in the same form ssh-keygen prints; a key that changes afterwards is refused outright rather than offered as a choice you could click past.',
          'Restore points stop overwriting each other. Their ids came from a counter that restarted with the app, so the first checkpoint of today took the place of the first checkpoint of yesterday.',
          'A restore can no longer delete a file it never managed to read. An unreadable file was recorded as one that did not exist, which is the same thing a snapshot says about a file you had not created yet — and restoring then acted on it. Snapshots now say which of the two it was, keep binaries intact, and a restore shows you exactly what it would write, delete or leave alone before it does anything. If the files moved under it since that preview, it asks again instead of proceeding.',
          'A scheduled run whose project folder is missing now stops and says so. It used to fall back to your home directory and run there — an unattended agent with write access, pointed somewhere nobody chose.',
          'Choosing WSL or an SSH host no longer turns off your approval prompts behind your back. The reason it did was real — those transports cannot pause at each tool — but silently flipping a permission you set is not the way to say so.',
          'A crash mid-answer no longer takes the answer with it. The transcript is written as it streams rather than at the end of a turn, each write lands whole instead of possibly truncated, and a conversation that was running when the app died reopens as interrupted rather than pretending to still be live. A save that fails now says so in the chat instead of being dropped.',
          'A terminal that fails to start says why, and which shell and folder it was trying. “Failed to start terminal.” was the entire message, whether the shell was missing, the folder was unreachable, or the saved server had been deleted.'
        ]
      }
    ]
  },
  {
    version: '1.5.0',
    date: '2026-08-31',
    sections: [
      {
        title: 'Features',
        items: [
          'A question Claude asked you mid-task, and what you picked, now read as your decision instead of as tool output. The transcript records the exchange as a tool call and its result, so it used to appear as grey machine text with nobody’s name on it — it is now a turn of yours, showing what you chose, and what you turned down one click away.',
          'If the format of those answers ever changes, the conversation falls back to the tool bubbles it showed before rather than drawing a block it half understood.',
          'Search inside a project. The box above the session list searches only the project you have open, and only prose — what you and Claude actually said. Matching every file path Claude ever touched buries the conversation you are looking for.',
          'Search across everything still reads tool calls and their output, and now says so: a hit is labelled when it came from a command, from a tool’s output, or from text the CLI injected, and the matched words are highlighted in place.',
          'Searching for a decision you made now finds the conversation you made it in. Your answer was recorded as tool output, which the narrower search excludes by design — both depths now agree that a choice of yours is yours.',
          'Tidy the project list itself. Archive a project you are done with and it drops out of the list without touching a single conversation inside it — it is a preference, not a move, and an Active / Archived switch appears once there is something in there. Delete only works on a project holding nothing at all, and it rechecks the folder at the moment you press it rather than trusting the count the list drew a moment earlier.',
          'Change a project’s folder, and its history goes with it. Nine checks run before anything is written, both renames roll back together if the second fails, and everything that named the old path is re-keyed: pins, filing, rooms, saved chats, scheduled runs, sprints, and Claude Code’s own project map. A destination on another drive is refused rather than quietly turned into a copy — half a copied project tree is worse than being told no.',
          'A project holding only archived conversations, or nothing at all, now shows up at all. The list skipped any folder with no active transcript, which is exactly the folder you would want to clear out.',
          'See which Claude Code sessions are running on this machine, including ones you never started here. The new Live view reads Claude Code’s own registry: what each session is called, the folder it is in, whether it is busy or idle, how long it has been up. A session that has not reported its state reads as unknown rather than idle, because those are different answers when you are deciding whether to interrupt it.',
          'Take over a session running outside Argos, so you can carry it on here. One conversation can only have one live claude — two on the same id interleave turns and fork the transcript. Argos asks the process to exit, never forces it, and only after proving the process is the one the registry names: same pid space, still running, and started at the exact moment recorded for it. A session inside a WSL distro is listed but never signalled, because that pid number belongs to an unrelated process on this side.',
          'A Terminals tab in the same view shows the terminals Argos is holding, several at a time.',
          'Right-click now works in the app’s own text fields — cut, copy, paste, select all — and over selected text anywhere, so a passage of a conversation can be copied out. Electron ships no such menu; the app simply never had one.',
          'Images you paste into a chat stay in the conversation. They were sent to the model and then vanished from the transcript, which had nowhere to keep one. A thumbnail is stored rather than the original, for the same reason attached files keep only their names: the session file is rewritten on every message.'
        ]
      },
      {
        title: 'Fixes',
        items: [
          'Ctrl+V works again — everywhere. It had stopped working in every field in the app: the composer, settings, every filter box. The application menu deliberately carries no Edit entries, because the paste one also binds Ctrl+V and fired a second paste on top of the terminal’s own — and nobody noticed those entries were the only thing making the key work anywhere else. Ctrl+A, Ctrl+C and Ctrl+X had gone the same way and are back too.',
          'Paste into a terminal, by keyboard or right-click, once. It had been arriving twice on Windows, for a reason that turned out to have nothing to do with Argos: the CLI running inside the terminal answers a right-click by pasting the clipboard itself, so both of us did it. It looked like a Windows-only problem only because the WSL distro it was compared against could not reach the Windows clipboard at all, so the CLI’s half failed silently there.',
          'Pasting text into a local terminal no longer arrives wrapped in stray markers. Those markers are what stop a multi-line paste being run line by line, and a real shell needs them — but a local Windows terminal does not consume them, so they came back out as input.',
          'Paste an image into a chat from a file, not just from a screenshot. A .png copied in Explorer arrives with no type attached, and was being sent down the text path where the extension list rejected it as binary — in a box that offers to take images. And a paste that cannot be used now says so instead of doing nothing at all, which is what made this take so long to spot.',
          'Paste an image into a WSL chat with Alt+V. Inside a distro the CLI cannot reach the Windows clipboard, so Argos writes the image into the distro itself and hands the CLI the path.',
          'The colour palettes in Settings are now checked against the stylesheet that defines them, so a swatch cannot drift from the palette it names, and a palette added to the app cannot go missing from the picker. There are fourteen of them, which is the argument for testing it.'
        ]
      }
    ]
  },
  {
    version: '1.4.0',
    date: '2026-08-27',
    sections: [
      {
        title: 'Features',
        items: [
          'Any Claude Code session on this machine can now notify you, not just the ones started here. Wire up Claude Code’s Notification hook and a session waiting on a permission — in a console, in an editor, anywhere — says so by name: [project] conversation. Clicking the notification opens that conversation in Argos, and starts the app if it was closed.',
          'Settings → Session notifications shows the block to paste into ~/.claude/settings.json, with a copy button and a variant for sessions running inside WSL. Argos shows it and never writes it: that file is yours, and it holds far more than this one hook.',
          'Claude Opus 5 is in the model picker, and new chats now start on Sonnet 5 instead of Sonnet 4.6. Chats you already have keep whatever model you picked for them.',
          'The model list keeps itself current. On launch the app asks Anthropic\'s own model endpoint and the installed Codex CLI what exists, so a model released after this build shows up on its own — with its real name and context window, marked "new" because prices are not something either source publishes.',
          'Discovery no longer needs an API key. It uses whatever credentials you are already signed in with, which previously meant anyone logged in the normal way got no discovery at all.',
          'What discovery finds is remembered between launches, so opening the app offline still lists everything you saw last time instead of quietly falling back to the models baked into the build.',
          'A price you set yourself in models.json is now used for cost, not just for the label in the picker.',
          'Chats run with Claude Code\'s own instructions again, in the form that stays cached. They were running on tool definitions alone, and the working-directory and git-status lines that used to sit inside the cached prompt now travel outside it — so editing a file no longer throws away part of the cache and makes the next turn re-send it.',
          'Cost is no longer understated. Cached context is written with a one-hour lifetime, which costs twice the input rate rather than the 1.25× the app was charging it at, so every figure in Usage was low by about a third.',
          'Fixed: the close button on a chat in the sidebar sat in the middle of the row instead of at its right edge, and the model badge with it. The new sessions list in Projects had claimed a CSS class name the sidebar already used, which turned every chat row into a five-column grid.',
          'Archive, rename, move and delete a conversation, from the preview panel. Archiving moves the transcript into an archived folder inside the project, and an Active / Archived switch shows what is in there — it is where the file sits, not a flag, so it survives the app. Deleting is behind a confirmation that names the conversation and how many messages go with it.',
          'Renaming writes the same line that /rename writes in Claude Code, so a name set here shows up there and one set there shows up here. Argos was ignoring names set in the CLI until now.',
          'Moving a conversation to another project is filing only. Where it ran is recorded inside the transcript and is never rewritten, so resuming still lands in the right folder.',
          'What a conversation "started with" is now what you typed, not what the CLI put in your channel. A loaded skill records its whole body as if you had written it, and that was showing up as the opening line of the conversation — as were pasted images and background-task notices.',
          'Clicking a conversation now shows you what it was, instead of reopening it. A panel on the right gives the model, length, cost and tags, what the conversation started with, and — the part that actually decides it — where it left off. Resume is a button in that panel, or Enter; arrow keys walk the list with the panel following it.',
          'The project sidebar is two lines per project instead of four. The folder path and the account moved into the tooltip: repeated down twenty rows they were the loudest thing in the column. Pin the projects you live in with the star and they stay at the top, and there is a filter box for the rest.',
          'The sessions list is a list again. A grid of cards suits a dozen conversations; these projects run to fifty and more, where the title is the signal and everything else is a column you compare down. Rows put the model, the length and the age in alignment, so which one is long and what ran on which model read without reading each item.',
          'Conversations are banded by date — Today, Yesterday, Last 7 days, and so on — and you can order them by newest, by title, or longest first. The ordering is remembered.',
          'Renaming or tagging a conversation no longer floats it to the top of the list. The list is ordered by when the conversation last had a message in it, not by when the file was last written, and both of those write a line to the file.',
          'Session titles and previews no longer show the plumbing of the CLI. A conversation that opened with a slash command used to be titled with the markup of that command — <local-command-caveat> and friends, on 14 of 52 sessions in one real project. The wrappers are stripped and the first thing you actually typed is shown instead.',
          'A preview that tells you nothing is now hidden. If the same opening line appears on three or more conversations in a project it is a command being re-run, not a subject — in one project that was 33 of 52 cards all reading "Review this change for security vulnerabilities". Previews that only restate the title go too, punctuation and a leading "lets" included.',
          'Tag your conversations. Each session takes coloured tags, and the sessions list filters by them with an ANY/ALL switch. A tag is stored inside the conversation itself — the same place the CLI keeps a renamed title — so it stays with the conversation, is visible to Claude Code, and nothing is ever overwritten to save one.',
          'A Labels button in Projects manages the vocabulary: pick a colour, rename a label everywhere at once, merge two that mean the same thing, or remove one from every conversation. Anything destructive tells you how many conversations it touches first, and renaming onto a name that already exists offers a merge rather than quietly doing one.',
          'Big conversations no longer freeze the window. Opening Projects, searching, or loading Usage used to read each transcript into memory in one go — on a long conversation that stalled everything, the sidebar and the terminal included. They are now read a line at a time, and working out which folder a project belongs to stops at the first line that says so instead of reading the whole file.',
        ],
      },
    ]
  },
  {
    version: '1.3.0',
    date: '2026-08-12',
    sections: [
      {
        title: 'Features',
        items: [
          'Remote & WSL has been rebuilt. Every distro and host is one line instead of a tall card, in a column that no longer stretches its buttons to the far edge of a wide window. There is a filter box and an All / WSL / SSH switch, hidden distros collapse to a single line rather than a card each, and clicking anywhere on a row connects to it.',
          'Each target carries a live status dot: green with a halo while a session on it is connected, plain green when it is running or has answered, and a neutral dot when it simply is not up — connecting will start it. Only something that actually failed turns it red.',
          'Test is now two separate things. "Test connection" answers whether the box is up — it opens an SSH connection, or starts the distro, and tells you how long that took. "Check Claude Code" is the old probe, and it no longer colours the status dot: a missing CLI says nothing about whether the machine is reachable.',
          'Several sessions on the same server or distro at once. Connect opens another one every time you press it; the tab strip folds them into a single tab carrying the host name and a count, with the sessions themselves in a dropdown, so the strip never grows as you pile them up.',
          'Open sessions are visible from anywhere. The tab strip now also appears on the Remote & WSL and MCP screens, and the Servers icon in the sidebar carries a badge with how many sessions you have running.',
          'Terminals have proper colour. All sixteen ANSI colours are now set instead of falling back to xterm\'s washed-out defaults, so build logs, `ls` and deprecation warnings read the way they do in Windows Terminal — on the app\'s own warm background rather than a cold black one.',
          'Right-click in a terminal pastes, or copies when there is a selection. Shift+right-click opens a menu with Copy, Paste, Select all and Clear.',
          'A New file button in the file browser for both SSH and WSL sessions. It refuses to overwrite something that is already there, and drops you into the editor once the file exists.',
          'SSH keys have moved off the Remote & WSL screen to their own page behind the key button in the header, and the long `authorized_keys` command that used to fill each row is now "Copy install command" in the row\'s menu.',
        ],
      },
      {
        title: 'Fixes',
        items: [
          'Pasting into a terminal no longer duplicates or garbles what you pasted. Ctrl+V was being handled three times over — once by the app, once by the terminal itself, and once by an invisible Edit menu — which arrived as the same text twice, one copy raw and one bracketed.',
          'Testing an SSH host with no Claude Code installed used to report success, with "command not found" as the message. It now says the CLI is missing and gives you the command to install it.',
        ],
      },
    ],
  },
  {
    version: '1.2.0',
    date: '2026-08-11',
    sections: [
      {
        title: 'Features',
        items: [
          'The chat screen is a lot calmer. The header bar is gone — the chat\'s name now sits at the top of the conversation and scrolls with it, and the terminal and ⋯ buttons float quietly over the transcript until you reach for them.',
          'Everything about how a chat runs now lives in one row under the composer: environment, folder, branch, worktree, extra directories, model, and the approve and light-mode toggles. Cost and context are stated once, at the bottom right, instead of in three places at once.',
          'Chats in the sidebar are grouped by project. Each group has a "+" that starts a chat already pointed at that folder, groups remember whether you left them open, and a long project stops at five chats behind a "Show more" so it cannot crowd out everything else.',
          'New chat and Quick chat are proper labelled rows at the top of the sidebar rather than two unlabelled icons, and landing on a new chat sweeps a band of light across the composer and puts the caret in it, so the jump has somewhere to look.',
          'The file editor grew up: line numbers, syntax highlighting, find and replace (Ctrl+F / Ctrl+H) with a match count and wraparound, a word-wrap toggle it remembers, and a status bar showing line and column, language, size and whether there are unsaved changes. Ctrl+S saves, and Tab now indents instead of jumping out of the file.',
        ],
      },
      {
        title: 'Fixes',
        items: [
          'Pressing New chat repeatedly no longer leaves a stack of identical empty chats in the sidebar. An untouched chat is the new chat, so it gets reused — and pointed at whichever project you started it from.',
          'A chat that opens on the terminal pane is no longer counted as used the moment it appears. It counts once you actually type into the terminal, which is also what keeps it out of the sidebar until then.',
          'The file editor no longer throws away unsaved edits when you click outside it. It asks first.',
          'Where a chat runs is now visible for the whole conversation. The folder, branch, worktree and extra directories used to vanish the moment you sent your first message, leaving no way to see or change them.',
          'The composer no longer says "Message Claude" when the chat is running on Codex or Gemini.',
        ],
      },
    ],
  },
  {
    version: '1.1.0',
    date: '2026-07-28',
    sections: [
      {
        title: 'Fixes',
        items: [
          'Opening a new chat that defaults to the terminal no longer flashes the folder/project picker screen first — it now lands straight on the terminal.',
          'Updates now install silently in the background instead of popping up the NSIS installer window.',
        ],
      },
    ],
  },
  {
    version: '1.0.0',
    date: '2026-07-25',
    sections: [
      {
        title: 'Features',
        items: [
          'The app is now called Argos. Your chats, account logins, SSH hosts, sprints and checkpoints are imported automatically on first launch — nothing to move by hand. The previous data is left untouched, so the old build still works if you need to go back.',
          'Set up a new chat before you send — a config row above the composer lets you pick the environment (Local, a WSL distro, or an SSH host), choose the project folder, see the git branch, and add extra working directories, all in one place.',
          'Run a chat in a throwaway git worktree — flip "Worktree" on a local repo and the chat works inside a fresh `claude/…` branch checked out beside your repo, so its edits never touch your current branch.',
          'Extra working directories — add folders beyond the project root and the engine can read and write across all of them (Claude Code `--add-dir`).',
          'Pick a folder for WSL and remote chats too — WSL opens the native picker straight into the distro\'s filesystem, and SSH hosts take a typed working directory that overrides the host default.',
          'Remote hosts: Connect opens a full SFTP file browser, interactive terminal, and command history for any SSH host.',
          'Servers: Remote & WSL is now the default tab; open remote/WSL sessions stay connected in the background and can be run several at once via tabs.',
          'Chats keep working in the background — leave a chat mid-task, switch to another one or to another view, and its request and terminal carry on. Coming back reattaches to the live terminal and repaints everything it printed while you were away.',
          'Pending requests bar — a strip at the top of the window lists the chats still working, with a click to jump straight to one (and a mark when it is waiting on your approval). Dismiss any entry you would rather not see; it only hides the entry, the chat keeps running and reappears on its next request.',
          'Open project files in the Files tab — clicking a file in the sidebar opens it in the same editor the remote sessions use, so you can read and edit it without leaving the app.',
          'Leaving and returning to Chat, or picking a different account, now lands on a new chat instead of reopening whatever was last active.',
        ],
      },
      {
        title: 'Fixes',
        items: [
          'Chats run under a non-default account now show up in Projects and Resume — their transcripts live under the account\'s own config dir and were previously invisible even though they were on disk.',
          'A chat driven entirely from the embedded terminal (no messages sent through the composer) now stays in the sidebar and is saved to disk, instead of being treated as a blank draft and dropped.',
          'WSL chats now start in the folder you picked — the `\\\\wsl.localhost\\…` path from the picker is translated to the distro\'s Linux path before the run, instead of silently falling back to your home directory.',
        ],
      },
    ],
  },
  {
    version: '0.6.1',
    date: '2026-07-24',
    sections: [
      {
        title: 'Features',
        items: [
          'Choose the account and model for the sprint\'s AI actions — a "Run with" picker in the standup header spans Claude, Codex and Antigravity; Generate and the GitLab backfill now run under the account you pick (previously they were locked to the Claude default).',
        ],
      },
      {
        title: 'Fixes',
        items: [
          'WSL distros no longer disappear from Projects and Usage — a distro\'s home is now resolved without running its login shell, which on some setups hung on a sudo password prompt from service-start scripts. All of a distro\'s Claude Code sessions are counted again, not just a handful.',
          'The terminal loader now stays up until the CLI has actually drawn its interface, instead of briefly flashing a black screen during the CLI\'s cold start.',
          'Generated standups are now grounded in your git commits rather than the sprint board — on days with nothing in progress on the board they describe what you actually worked on instead of saying the board is empty.',
          'The standup "Today" button sits to the left of the date arrows, so stepping through days no longer nudges the arrows around.',
        ],
      },
    ],
  },
  {
    version: '0.6.0',
    date: '2026-07-23',
    sections: [
      {
        title: 'Features',
        items: [
          'Multiple Codex accounts — add, name, rename and remove separate Codex logins just like Claude ones. Each account gets its own isolated CODEX_HOME, so switching accounts switches the login used by chats, the embedded terminal, and MCP-enabled runs.',
          'The sidebar account picker now spans all three providers — Claude, Codex and Gemini accounts are grouped in one menu. Picking an account switches the whole sidebar onto it — its chat history and usage — and opens your most recent chat there (or a fresh one), also switching the default model to that provider so new chats use it.',
          'The chat list is scoped to the selected provider and account, so each login gets its own history. "Explore all chats" jumps to Projects to browse everything across accounts.',
          'Per-account plan usage — the usage badge tracks the account you have selected. Every Claude account shows its own 5h-window percentage inside the picker, and Codex accounts now show theirs too, read live from the Codex CLI.',
          'Gemini runs through Antigravity, managed from its own section in the accounts modal.',
          'Model catalog is now built at launch: bundled defaults, a user-writable models.json override, and best-effort discovery from the installed Codex CLI (and, when an API key is present, the Anthropic models API). Models found by discovery show a "new" badge instead of invented pricing. Sonnet 5 is now in the catalog.',
          'New chats can open straight into the terminal panel — Settings → Appearance → "Open new chats in".',
          'The project instructions editor follows the chat\'s provider, opening AGENTS.md for Codex and GEMINI.md for Gemini instead of always CLAUDE.md.',
        ],
      },
      {
        title: 'Improvements',
        items: [
          'The embedded terminal shows a loader while the CLI starts up, with the shell banner, launch command, and any resume handling kept hidden — so you only ever see the CLI itself. Local chats launch the CLI directly (no shell in between); inline font-size controls remain.',
          'Quick chat now picks the cheapest model of whichever provider you are on, rather than always Haiku.',
          'The account menu is rendered in a portal, so the sidebar\'s overflow and the nav rail can no longer clip it.',
          'Tightened spacing throughout the accounts modal and removed its stray leading divider.',
          'Faster cold start — the renderer bundle is split so the initial load is much lighter, with heavier views fetched on demand.',
        ],
      },
      {
        title: 'Fixes',
        items: [
          'Command text in the approval popup was nearly invisible on light palettes — it hardcoded a pale green on a near-white background. It now uses theme tokens, has proper padding, and wraps long commands instead of overflowing.',
          'Chat terminal no longer flashes a spurious "process exited" line and a bare shell on open — a duplicate pty spawned by React\'s dev double-mount is now reused instead of being killed and recreated.',
          'The embedded terminal now opens the shell that matches the chat\'s environment — local, WSL, or an interactive SSH session for remote chats — and launches the right provider CLI inside it, with a clear message if a CLI can\'t be found instead of a bare shell.',
          'Codex chats that never had an account set now run on — and are listed under — the Codex account you have selected, instead of silently falling back to the machine default.',
          'When a Claude session can\'t be resumed, the terminal quietly starts a fresh session in the same folder instead of erroring out.',
        ],
      },
    ],
  },
  {
    version: '0.5.0',
    date: '2026-07-20',
    sections: [
      {
        title: 'Features',
        items: [
          'Sprint mode in the Planner — a Week/Sprint toggle adds a Scrum board with a drag-and-drop To do / In progress / Done kanban, story points, a points burndown chart, and a daily standup log Claude can draft from your recent git commits and board.',
          'Backfill a sprint backlog from GitLab — the board reads open issues through your project’s configured GitLab MCP (local or inside WSL), first showing which project it’s attributed to, then letting you pick which issues to import as backlog items.',
          'Discuss or schedule your standup — talk through the day in a light, tools-off chat seeded with the standup and board, or one-click create a daily standup routine (read-only, starts disabled) from the sprint.',
          'Sprint board interactions — item checkboxes step through To do → In progress → Done (un-checking Done restores the previous state), each column has a check-all to advance its items, and the GitLab backfill caches its last result so re-opening is instant and only surfaces issues not already on the board.',
          'Conversation branching — fork a chat from any message into a new session; copied history stays visible and context carries over automatically.',
          'Attach any text file to a message via drag-and-drop or the attach button (up to 5 files, 200 KB each); contents ride along with the prompt.',
          'SSH key management in Remote & WSL — discover keys in ~/.ssh, copy public keys with a ready authorized_keys one-liner, generate ed25519 keys, and pick a key per host.',
          'Rooms can be renamed inline and reordered, with layout persisted across restarts.',
          'Context indicator under the chat input shows the real token footprint re-sent each turn, with amber/red escalation as it grows.',
        ],
      },
      {
        title: 'Improvements',
        items: [
          'The long-session warning now triggers on the actual context size (~120k tokens) instead of message count.',
          'Chats no longer load global plugin/skill marketplaces into context — only project settings and per-project permission allowlists; light mode is fully isolated.',
          'Background utility calls (compact, planner assist, agent suggestions) run with no settings tiers at all, cutting their token overhead.',
          'Startup window color follows the configured theme, removing the dark flash on launch for light-theme users.',
          'Plan-usage badge refreshes immediately after switching the default account.',
        ],
      },
      {
        title: 'Fixes',
        items: [
          'Component stylesheets no longer leak into each other — shared primitives (modals, buttons, inputs, toggles) moved to one canonical stylesheet and all accidental class-name collisions were removed.',
        ],
      },
    ],
  },
  {
    version: '0.4.0',
    date: '2026-07-09',
    sections: [
      {
        title: 'Features',
        items: [
          'Account selection is now app-wide — switching an account sets the default for all new chats; existing sessions stay bound to the account that created them.',
          'Sidebar status row doubles as the default-account picker when multiple accounts are connected (chevron + dropdown, keyboard & outside-click dismiss).',
          'Nav rail consolidated — Agents, Planner and Servers are each grouped under a single rail entry with a segmented sub-nav.',
          'One-click restart button appears in the status bar once an update has been downloaded.',
        ],
      },
      {
        title: 'Improvements',
        items: [
          'Chat toolbar decluttered — tool calls collapsed into a single summary chip; model picker moved to a compact toggle group.',
          'Chat transcript and input aligned to a fixed 820 px reading column.',
          'Flat opaque surfaces replace the acrylic glass aesthetic for better contrast and readability.',
          'Session cards, activity log and corner radii polished throughout.',
          'Plan session badge on the sidebar now tracks the default account rather than a hardcoded primary key.',
        ],
      },
      {
        title: 'Fixes',
        items: [
          'Account pill shows the account name only; email / plan live in the tooltip so the row never ellipsises.',
          'Sidebar account row CSS class collision with AccountsModal resolved.',
          'JSON files with a UTF-8 BOM are now read correctly.',
          'Usage chip in the chat header counts only input + output tokens.',
        ],
      },
    ],
  },
  {
    version: '0.3.1',
    date: '2026-06-18',
    sections: [
      {
        title: 'Fixes',
        items: [
          'Claude binary path now resolves correctly in packaged (Electron) builds.',
          'Installer artifact renamed with a dash so latest.yml matches the uploaded asset.',
        ],
      },
    ],
  },
  {
    version: '0.3.0',
    date: '2026-06-10',
    sections: [
      {
        title: 'Features',
        items: [
          'Agent Rooms — drag agents onto a shared canvas and deploy them together.',
          'Inline approval reviews — amber chips in Rooms let you approve or reject tool calls without leaving the view.',
          'Agent suggestions — the Agents view surfaces agents found in your recent session history.',
          'Concurrent agent runs with per-session state tracking and status dots in the sidebar.',
          'Chat search — filter sessions by keyword directly in the sidebar.',
          'Markdown export — copy or save any chat as a clean Markdown file.',
          'Rich tool-call rendering — file diffs, bash output and web results get dedicated UI cards.',
          'Explorer context menu, --folder CLI flag and Windows Jump List integration.',
        ],
      },
    ],
  },
  {
    version: '0.2.0',
    date: '2026-05-20',
    sections: [
      {
        title: 'Features',
        items: [
          'Multi-account support — add, rename and remove Claude accounts from the Accounts manager.',
          'Planner view with task board and scheduled runs.',
          'MCP server manager — add and configure Model Context Protocol servers.',
          'Remote execution view for cloud-hosted agent runs.',
          'Git integration modal — commit, diff and branch controls inside the app.',
          'Checkpoints — save and restore session state at any point in a conversation.',
          'Auto-approve toggle for unattended agent runs.',
        ],
      },
    ],
  },
]

// The headings that recur in the release notes. From 3.16.0 on, the version in progress is
// translated in full in changelog-pt.ts (its headings included); older notes stay English
// and keep these translated headings only.
const SECTION_TITLES: Record<string, MessageKey> = {
  Fixes: 'settings.changelog.section.fixes',
  Features: 'settings.changelog.section.features',
  Changes: 'settings.changelog.section.changes',
  Improvements: 'settings.changelog.section.improvements',
  Removed: 'settings.changelog.section.removed',
  New: 'settings.changelog.section.new',
  'New look': 'settings.changelog.section.newLook',
  Changed: 'settings.changelog.section.changed'
}

export default function ChangelogModal({ onClose }: Props) {
  const t = useT()
  const { language } = useLanguage()
  const dialogRef = useRef<HTMLDivElement>(null)
  useModalA11y(dialogRef, onClose)

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={t('settings.changelog.ariaLabel')} {...backdropClose(onClose)}>
      <div className="modal changelog-modal" ref={dialogRef}>
        <div className="modal-header">
          <h3>{t('settings.changelog.title')}</h3>
          <button className="icon-btn" onClick={onClose} aria-label={t('settings.changelog.close')}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <div className="modal-body changelog-body">
          {CHANGELOG.map((entry) => (
            <div key={entry.version} className="cl-entry">
              <div className="cl-entry-header">
                <span className="cl-version">v{entry.version}</span>
                {entry.tag && (
                  <span className={`chip ${entry.tag === 'new' ? 'warn' : 'ok'}`}>
                    {entry.tag === 'new' ? t('settings.changelog.unreleased') : t('settings.changelog.latest')}
                  </span>
                )}
                <span className="cl-date">{entry.date}</span>
              </div>

              {sectionsToShow(entry, language, CHANGELOG_PT).map((section) => (
                <div key={section.key} className="cl-section">
                  <div className="cl-section-title">
                    {section.title ?? (SECTION_TITLES[section.key] ? t(SECTION_TITLES[section.key]) : section.key)}
                  </div>
                  <ul className="cl-list">
                    {section.items.map((item, i) => (
                      <li key={i} className="cl-item">{item}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          ))}
        </div>

        {/* Credits and licence: they moved here from the foot of the Settings nav, which is
            one line now (SYSTEM-DESIGN.md §10). */}
        <div className="changelog-credits">
          <span>{t('settings.about.author')}</span>
          <span>{t('settings.about.license')}</span>
        </div>
      </div>
    </div>
  )
}
