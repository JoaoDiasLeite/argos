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

### Phases

Each phase is one pull request, visible only with Alpha on.

| # | Phase | What it gives | Status |
|---|-------|---------------|--------|
| 1 | Detail tab | The Status pane becomes the first tab of a server sheet: resources now, with warning limits, software, how the server is reached, latest events. | Not started |
| 2 | Server window | A server opens in a window of its own, like a chat does, with the shell, the sheet and the containers. Approvals and interventions stay in the main window. | Not started |
| 3 | Specifications tab | System, storage, network, services, listening ports and software, with search. A slower reading, taken only on request and kept with its date. | Not started |
| 4 | History on request | CPU, memory, disk and network series from `sysstat` when the server has it, plus boots, package changes and service events from the system logs. Read when the tab opens; Argos stores nothing. | Not started |
| 5 | Stored readings and warnings | Readings kept on the PC, warnings by fixed rules, partition trends. | Undecided, not recommended |

Why phase 5 is not recommended: a warning that only fires while the app is open gives a
false sense of being watched, and tools with an agent on the server already do this well.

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
| Main window while a server is in its own window | Hide the server there and bring it back on close, as chats do | Open |

### To check before starting

- Which server channels are limited to the main window today, and what the server window
  needs opened. This sets the real cost of phase 2.
- How many days of `sysstat` the servers actually keep. About 28 is the usual default; it
  was not confirmed on any server.
