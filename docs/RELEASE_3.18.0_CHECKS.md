# Release 3.18.0: manual checks

Status: a checklist of what the pull requests of 3.18.0 (#263 to #269) say still needs a hand check. None of it has been verified in real use. Tests and the typecheck passed on each pull request, and the built application was started off-screen with an isolated profile.

3.16.0 and 3.17.0 were released without the checks in [`RELEASE_3.16.0_CHECKS.md`](RELEASE_3.16.0_CHECKS.md) and [`RELEASE_3.17.0_CHECKS.md`](RELEASE_3.17.0_CHECKS.md). They still stand and come before these.

Each box gives the action, the expected result and the pull request.

## 1. Interventions

- [ ] In the main window: start and stop an intervention, open Scripts, refer an earlier intervention, generate and save a report, ask for a command to be explained, and open the ledger from Settings. Expected: all as before (#266).
- [ ] With the main window minimised, approve a call from the toast. Expected: the approval goes through (#266).
- [ ] Reload the window in the middle of an intervention. Expected: its tab comes back and reattaches (#266).

## 2. SSH keys

- [ ] In the SSH keys sheet, type a passphrase. Expected: the confirmation field appears, Generate stays off until both match, and both fields are cleared afterwards (#267).
- [ ] Generate a key with a passphrase, install it on a test server, save the passphrase in the server's form and open a session and its files with the experiments switch off. Expected: both open (#267).
- [ ] The same key without the passphrase saved. Expected: a clear error, not a hang (#267).
- [ ] Open a chat on that server with the experiments switch off. Expected: the question shows at once, not after the loader; type the passphrase and the CLI starts by itself a moment after the shell is up, with nothing typed into the question.
- [ ] The same with a wrong passphrase first, with a server that asks for a password, and through a gateway that asks too. Expected: the CLI starts only after the last answer.
- [ ] A chat on a server that asks nothing (a key without a passphrase), on a recent bash and on an old one (CentOS 7, or `sh`). Expected: the CLI starts as fast as before on the recent one, and within about a second of the shell prompt on the old one.
- [ ] A chat on a server with the experiments switch on and the secret saved. Expected: answered for you, as before.
- [ ] On Windows, check that `ssh.exe` accepts the permissions of the key file Argos wrote; on macOS and Linux, that its mode is 0600 (#267).
- [ ] Generate a key without a passphrase. Expected: as before (#267).

## 3. Search

- [ ] Search for an uncommon word twice, and once more after restarting. Expected: the same results each time, the later ones in a few seconds at most. A very common word gains little, and a search of one or two characters reads everything as before (#268).
- [ ] The first search after installing. Expected: about as long as a search took before, while the signatures are taken; the same after each update, since the saved file is tied to the version (#268).
- [ ] Search in a WSL distribution that has conversations. Expected: the same results as before, faster the second time (#268).
- [ ] Delete a conversation and search again. Expected: the search still answers the same without it (#268).
- [ ] Export a profile. Expected: neither `transcript-index.json` nor `search-index.bin` is in the file (#268).
- [ ] Search for one or two characters, and for text with quotes or a backslash. Expected: results as before (#268).

## 4. Settings

- [ ] Open Settings, General, at the narrowest window and at a wide one, in English and Portuguese, light and dark. Expected: the side menu entries are on one line under their label (#264).
- [ ] Drag an entry to another place, and move one with Alt and the arrow keys. Expected: both work; the cursor shows an entry can be dragged (#264).
- [ ] With the assistant switched on in the Alpha menu, look at the same row. Expected: known; an eighth entry may take a second line in Portuguese (#264).

## 5. Repository

- [ ] Run `node scripts/pin-intervention.mjs --fetch` with `ARGOS_CATALOG_URL` set, against the real catalog. Expected: the pinned policy is regenerated; without the variable the script says what it needs (#265).

## 6. Server sheet (experimental)

Never opened against a real server. It was rendered from made-up readings with the application's own styles, in English and Portuguese, dark and light, at the width of the side pane.

- [ ] With the experiments switch on, open a session on a server and its Sheet tab. Expected: four figures (load, memory, the fullest filesystem, uptime), then Resources, Services and Access; the bar says when it was read.
- [ ] On a server with a filesystem over 80%, or a failed unit. Expected: a warning line for each, alerts first, and the figure or the summary in the warning colour.
- [ ] Close and open sections, leave the tab, open another server. Expected: the sections are as you left them.
- [ ] Refresh with the button in the bar. Expected: the time changes; nothing else moves.
- [ ] On an old server (CentOS 7) or one without systemd. Expected: what could not be read says so; nothing shows as zero.
- [ ] With the experiments switch off. Expected: the Status pane as before.

## 7. Server window (experimental)

A server in a window of its own. Never run against a real server before this release.

- [ ] With the experiments switch on, open a session on a server and press "Open in a window of its own" in its header. Expected: a window titled with the server's name opens with a new shell, and the tab in the main window closes.
- [ ] In the window: type in the shell, browse and open a file, open Containers and the Sheet. Expected: all four work, and the Sheet reads.
- [ ] In the window, look at the header and the terminal bar. Expected: no back arrow, no Tunnels, no Send password or Elevate, and no Shell or Logs buttons on a container.
- [ ] Press the button again for the same server from a new session. Expected: the open window comes forward; no second window.
- [ ] Open the same server in the main window while its window is open, then close that tab. Expected: the window keeps working (its connection is not dropped).
- [ ] With the server out in its window and no tab on it, look at its row in the Servers list and click it. Expected: the row shows it as open, and the click brings the window forward.
- [ ] Close the window with no tab left on that server. Expected: the server's dot in the list goes back to not connected.
- [ ] On a server that asks for a password, open it and move it to a window, then let the connection drop and reconnect from the window. Expected: the password prompt shows in the main window.
- [ ] Move the window to another screen, close it, open it again. Expected: it opens where it was.
- [ ] Delete the server in the main window while its window is open. Expected: the window closes.
- [ ] With the experiments switch off. Expected: no button in the session's header.

## 8. Server sheet: specifications (experimental)

The slow reading. Never run against a real server before this release.

- [ ] Open a server's Sheet. Expected: under Services, a Specifications line saying they were not read yet; no command ran for it.
- [ ] Press "Read specifications". Expected: a few seconds, then System, Storage, Network, Listening ports and Software, each with a one-line summary; the line says when they were read.
- [ ] Right after a reading, look at the four figures. Expected: CPU (with the load and the sample's time) and Network in place of Load and Uptime; refresh the quick reading five minutes later and Load and Uptime are back.
- [ ] Compare System, the disks, the addresses and the ports with what you know of the server. Expected: they match; a port shows its address, not a process.
- [ ] Type in the Software search. Expected: the list narrows as you type; at most 60 rows, with a line saying how many matched.
- [ ] Leave the tab, open the server again, and open it in its own window. Expected: the last reading is there with its time, without reading again.
- [ ] On an old server (CentOS 7), a Debian or Ubuntu one, and one without `ip` or `ss`. Expected: what could not be read says "not read"; nothing shows as zero.
- [ ] On a server with many packages and a slow package database. Expected: the reading ends within 45 seconds, or says it timed out and keeps the earlier one on screen.
- [ ] Quit Argos and open it again. Expected: no reading is kept.
- [ ] With the experiments switch off. Expected: the Status pane as before; no specifications.

## 9. Server sheet: Activity (experimental)

What the server recorded of the last two days. Never run against a real server before this
release, so the first thing to learn is whether the charts appear at all.

- [ ] Open a server's Sheet. Expected: it opens on "Now"; nothing of Activity is read.
- [ ] Press "Activity" on a server with sysstat. Expected: within a few seconds, charts of CPU, memory, load, network and disk covering today and yesterday, and a line saying how many days the server holds. Note that number: it was never confirmed on a real server.
- [ ] Compare a chart with `sar` on the server for the same hours. Expected: the same values at the same local times.
- [ ] Move the pointer over a chart. Expected: a line at the same moment in every chart, with each value and the time; over a hole (the server was off) a dash instead of a value.
- [ ] On a server that restarted in the last two days. Expected: the lines break over the time it was off; the restart is in Boots with the right local time.
- [ ] Compare Boots, Services since the boot and Package changes with what you know of the server. Expected: they match; a failed service shows as failed.
- [ ] On a server without sysstat, and on a Debian or Ubuntu one where it is installed but switched off. Expected: a note saying there are no figures over time, and the lists below still read.
- [ ] On an old server (CentOS 7). Expected: charts as on a recent one; memory is not stuck near 100%.
- [ ] Switch to another server, and close and reopen the tab. Expected: back on "Now" each time.
- [ ] In the server's own window. Expected: the same view, reading that server.
- [ ] With the experiments switch off. Expected: no switch, no Activity.

## 10. Server sheet at full width (experimental)

- [ ] In a connected server's session, press the new button in the header (between "open in a window" and the side panel one). Expected: the sheet takes the whole body, with the server's summary on the left and the sections in two or three columns.
- [ ] Type something in the shell, go wide, come back. Expected: the shell is as you left it, at the same size, and what ran meanwhile is there.
- [ ] Wide, press Tab through the page. Expected: focus never lands on something you cannot see (the file list, the shell).
- [ ] Wide, switch to Activity. Expected: the summary stays; the charts go two a row.
- [ ] Make the window narrow. Expected: the summary moves above the sections; nothing scrolls sideways.
- [ ] Open another server's session, and restart Argos. Expected: the shape is the one you left, for every server.
- [ ] Wide, on a server that fails to connect. Expected: the usual session with its error and Retry, not an empty sheet.
- [ ] In a server's own window. Expected: no such button; one column.
- [ ] With the experiments switch off, having left it wide. Expected: the usual session; no button.
