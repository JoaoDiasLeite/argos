# Ideas

Features that were discussed and planned but are not all built. One section per idea, with
its phases and where each one stands. Update the status column when a phase lands, and add
the pull request number.

Status values: **Not started**, **In progress**, **Done (#PR)**, **Undecided**, **Dropped**.

## Server sheet (Alpha)

_Planned on 2026-12-16._

A page per server that tells you what the machine is before you work on it: resources,
system, storage, network, services, software. Everything is read over SSH with nothing
installed on the server. It stays behind the experiments switch until it has been used on
real servers.

It is a context sheet, not a monitoring system. Argos is a desktop app and only reads while
it is open, so it does not try to be the place that watches servers.

### Design

Decided on 2026-12-16, after comparing five layouts.

- One page, no Detail and Specifications tabs. The sheet is a column of sections that open
  and close, and Argos remembers which ones are open, as it does for containers.
- A closed section shows its summary on one line, for example "Storage: 3 partitions,
  4 disks, 1.5 TB". Each section says when it was read: resources are from now,
  specifications are from the last slow reading.
- Four large numbers sit above the sections: CPU, memory, the fullest partition, network.
- In the main window a summary of the server stays on the left: state, actions, basic
  facts and how it is reached.
- In the server window the same sheet is one column. The summary moves into the header,
  access becomes a section, and the sheet is a tab beside the shell, the containers and
  the files.
- Tables use alternating rows; warnings use the warning colour and say the limit.
- History is the only separate tab.

Where it lives: a reading needs the session's SSH connection, so the sheet is the Status tab
of a server's session, in the side pane, and takes the one-column shape, in the main window
and in the server window alike. The wide shape with the summary on the left, for the main
window, is not built and not yet given a phase.

Not in the first cut: CPU and network as figures. Both need two samples a second apart, so
they come with the slower reading of phase 3. Until then the four figures are load (with
load per CPU), memory, the fullest filesystem and uptime.

### Phases

Each phase is one pull request, visible only with Alpha on.

| # | Phase | What it gives | Status |
|---|-------|---------------|--------|
| 1 | Sheet with the quick reading | The page itself: summary, the four numbers, and the sections fed by the reading the Status pane already takes (resources with warning limits, services, access). Sections open and close and the choice is remembered. | Done (#277) |
| 2 | Server window | A server opens in a window of its own, like a chat does, with the shell, the sheet, the containers and the files. Approvals and interventions stay in the main window. | Done (#280) |
| 3 | Specification sections | System, storage, network, security (listening ports) and software, with search. A slower reading, taken only on request and kept with its date. It also samples CPU and network use, for the figures on top. | Not started |
| 4 | History on request | A History tab: CPU, memory, disk and network series from `sysstat` when the server has it, plus boots, package changes and service events from the system logs. Read when the tab opens; Argos stores nothing. Also feeds the latest events section of the sheet. | Not started |
| 5 | Stored readings and warnings | Readings kept on the PC, warnings by fixed rules, partition trends. | Undecided, not recommended |

Why phase 5 is not recommended: a warning that only fires while the app is open gives a
false sense of being watched, and tools with an agent on the server already do this well.

What phase 2 does and does not do:

- The button is in the header of a server's session. The tab closes and the window opens.
- A shell cannot move between windows, so the window starts a shell of its own on the same
  connection; what was on screen in the tab is not carried over.
- The window is held to its server in the main process: it is refused any other server's
  files, shell, containers or readings.
- Left to the main window: tunnels, bringing a VPN up, sending a saved password, elevating,
  a container's own shell or logs tab, and every prompt (passwords, approvals).
- While a server is out, its row in the list shows it as open and brings the window forward;
  Connect still opens a tab beside it.
- One window per server. Closing it ends its shell, and the connection goes with it unless a
  tab in the main window still uses that server.

### Out of scope without an agent on the server

- Availability as a percentage, and outages seen from outside.
- Response times by location.
- Continuous metrics while Argos is closed, on servers without `sysstat`.
- Requests per second and queues of the application.

Where a number cannot be read, the sheet says so and names the source of each series. It
never shows an invented percentage.

### Rules for every phase

- Commands are fixed and read-only. Nothing from the screen or from the server reaches a
  command line.
- No `sudo`. What needs root shows as not read.
- What the server returns is treated as text, with size and time limits.
- Readings hold no secrets and stay out of the team export.
- Only the main window and the server's own window may ask for a reading. The server
  window cannot approve anything or start an intervention.

### Open decisions

| Decision | Options | Answer |
|----------|---------|--------|
| Phase 5 | Build it, or drop it | Open |
| Application versions | A command the user sets per server, or leave them out | Open |
| Availability from an existing monitoring source | Later, or never | Open |
| Main window while a server is in its own window | Hide the server there and bring it back on close, as chats do | Taken by default on 2026-12-16: the tab closes when the window opens and does not come back when it closes, because the shell cannot follow. To confirm with use. |

### To check before starting

- How many days of `sysstat` the servers actually keep. About 28 is the usual default; it
  was not confirmed on any server.
