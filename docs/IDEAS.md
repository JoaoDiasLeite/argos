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
- History is the only separate tab. It shipped as the sheet's "Activity" view: the session
  pane already has a History tab, for the shell's history.

Where it lives: a reading needs the session's SSH connection, so the sheet is the Status tab
of a server's session, in the side pane, and takes the one-column shape, in the main window
and in the server window alike. The wide shape with the summary on the left, for the main
window, is not built; it is proposed as phase 6 below.

The four figures: load (with load per CPU), memory, the fullest filesystem and uptime come
from the quick reading. CPU and network need two samples a second apart, so they come from
the slow reading of phase 3 and take the place of load and uptime only while that reading is
less than five minutes from the quick one. An older sample stays in its sections, under its
own time.

### Phases

Each phase is one pull request, visible only with Alpha on.

| # | Phase | What it gives | Status |
|---|-------|---------------|--------|
| 1 | Sheet with the quick reading | The page itself: summary, the four numbers, and the sections fed by the reading the Status pane already takes (resources with warning limits, services, access). Sections open and close and the choice is remembered. | Done (#277) |
| 2 | Server window | A server opens in a window of its own, like a chat does, with the shell, the sheet, the containers and the files. Approvals and interventions stay in the main window. | Done (#280) |
| 3 | Specification sections | System, storage, network, security (listening ports) and software, with search. A slower reading, taken only on request and kept with its date. It also samples CPU and network use, for the figures on top. | Done (#281) |
| 4 | History on request | A History tab: CPU, memory, disk and network series from `sysstat` when the server has it, plus boots, package changes and service events from the system logs. Read when the tab opens; Argos stores nothing. Also feeds the latest events section of the sheet. | Done (#282), as the Activity view |
| 5 | Stored readings and warnings | Readings kept on the PC, warnings by fixed rules, partition trends. | Undecided, not recommended |
| 6 | Wide sheet in the main window | The sheet at full width in a server's session: the summary of the server on the left, the sections in columns on the right, the shell one press away. No new reading and no new command. | Proposed on 2026-12-16, not started |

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

What phase 3 does and does not do:

- The slow reading runs only when its button is pressed, never on opening the sheet.
- One reading is kept per server, in memory: it is replaced by the next, never written to
  disk (so it is in no export), and gone when Argos closes or the server is deleted.
- Listening ports come with their address and without the process that holds them: that
  needs root.
- Packages are listed up to 4000, with the real count; the search is done in the window.
- Left out: application versions (still an open decision), pending updates, users and
  scheduled jobs.

What phase 4 does and does not do:

- It is a second view of the sheet, behind a "Now | Activity" switch, not a tab of the
  session. The sheet always opens on "Now" and the choice is not remembered, because
  Activity reads the server when it opens.
- The charts cover today and yesterday only, from the day files `sysstat` keeps, read with
  `sadf -d`. Past 600 samples a day the server sends every k-th one.
- Memory counts what the kernel can give back as free, as the figure on top does, also on
  an old sysstat that has no such column.
- A server without sysstat gets a note instead of charts. Argos collects nothing.
- Boots come from the login records, package changes from the package database (rpm:
  when each package was last installed or updated; removals are not on record) or dpkg's
  log, and service changes from the service manager, counted from the last boot.
- Left out: the system journal (it needs root or a group), so there are no log lines and
  no reason for a failure; more than two days of charts; and the "latest events" section
  in the "Now" view, which would mean running this reading every time a sheet opens.
- Times in the login records and dpkg's log are local to the server and placed with the
  offset it has now: one from the other side of a clock change may be an hour off.

What phase 6 would do (proposed, not built):

- A "wide" button in the header of a server's session, beside the one that shows and hides
  the side pane. Pressed, the sheet takes the whole body of the session and the shell is
  hidden, still running; pressed again, the session is as before. The session stays the
  owner of the connection, so nothing changes in how a reading is asked for.
- Left column, fixed while the rest scrolls: the server's name and address, whether it is
  connected, how it is reached (gateway, VPN), and the actions the header has today (open
  in its own window, tunnels, reconnect). Under it the four figures, stacked.
- Right side: the same sections as today, laid out in two or three columns by the width
  there is, each still opening and closing with its summary. Activity uses the width for
  larger charts, two a row.
- The same component as the side pane: one sheet with a narrow and a wide shape, so a
  section added later appears in both.
- The choice of shape is remembered for the main window, not per server. It never starts a
  slow reading by itself: the rules of phases 3 and 4 stand.
- Not in it: a sheet for a server that is not connected (a reading needs the connection),
  a page that lists every server's figures side by side, and the server window, which
  keeps its one column.

Open points, to settle before building: whether the shell hides or shrinks to a strip at
the bottom, and whether the wide shape should also be reachable from the server list.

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
| Phase 6, the wide sheet | Build it as proposed, change it, or leave the one column | Open |
| Main window while a server is in its own window | Hide the server there and bring it back on close, as chats do | Taken by default on 2026-12-16: the tab closes when the window opens and does not come back when it closes, because the shell cannot follow. To confirm with use. |

### To check before starting

- How many days of `sysstat` the servers actually keep. About 28 is the usual default; it
  was not confirmed on any server. The Activity view now shows the number each server
  holds, so the first real use answers this.
