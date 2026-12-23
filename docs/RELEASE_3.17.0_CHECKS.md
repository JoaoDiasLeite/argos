# Release 3.17.0: manual checks

Status: a checklist of what the pull requests of 3.17.0 (#232 to #251) say still needs a hand check. None of it has been verified in real use. Tests and the typecheck passed on each pull request, and the built app was booted off-screen on Electron 45; this list covers what only a real server, an installed build or a real machine can confirm.

3.16.0 was released without the checks in [`RELEASE_3.16.0_CHECKS.md`](RELEASE_3.16.0_CHECKS.md). They still stand and come before these.

Each box gives the action, the expected result and the pull request. Sections run from the highest risk to the lowest.

## 1. Interventions on a real server

- [ ] Open an intervention terminal, reload the window so it reattaches, and restart its CLI. Expected: the CLI starts each time with the intervention tools, and the relay finds Argos (#244).
- [ ] Drop the VPN in the middle of an intervention while a command that changes the server runs. Expected: a notice appears above the terminal naming the server and the command whose outcome is unknown, and the server's dot turns red; "Check again" says it still does not answer, and with the VPN back that the server answers again; the notice goes when a later call reaches the server; the system notification still appears (#242).
- [ ] On a real server, see what happens to a remote process when its channel drops. Expected: known, and written down; the notice only says the outcome is unknown (#242).
- [ ] With more than 200 runs in the ledger, press "Load older interventions" until the end. Expected: no run repeats, the button goes at the end, and "No interventions yet" never shows while older pages remain (#243).
- [ ] In the history of a server with more than 15 runs, use "Show more" and then "Load older interventions". Expected: older runs of that server appear (#243).
- [ ] Look at the notice in the light and the dark theme, and with a screen reader. Expected: readable in both, and announced (#242).

## 2. Installed build (Electron 45)

- [ ] Install the 3.17.0 draft over 3.16.0 and use it for a day. Expected: chats, terminals, remote sessions and the companion behave as before (#236).
- [ ] Paste text, a screenshot and files copied in Explorer into a chat terminal, local and WSL. Expected: text is pasted, the image reaches the CLI (in WSL through its temp folder), and every copied file's path is typed, not only the first (#236).
- [ ] In the companion, say or type "guarda isto" with text on the clipboard. Expected: a note with that text (#236).
- [ ] Open the base proposal of an intervention whose body is too long for a link. Expected: the body is on the clipboard and the page says so (#236).
- [ ] Open an intervention, the companion's voice and a remote session in the installed build. Expected: all start; the installer no longer carries the terminal and markdown libraries as separate folders, and nothing misses them (#237).
- [ ] Open a folder picker, an import and an export without a remembered folder. Expected: each opens somewhere sensible; since Electron 43 a dialog with no starting folder opens in Downloads (#236).
- [ ] With the profile folder holding non-ASCII characters: SSH reads its known hosts file and a proxy command from the app's data folder, the companion's voice loads its models, and bracketed paste behaves in the terminal. Expected: all three work.

## 3. Planner

- [ ] Ask the Planner for help, close the drawer with Esc. Expected: the model's process is gone from Task Manager (#245).
- [ ] Ask for a reflection and close the drawer. Expected: the reflection still appears in its week (#245).
- [ ] With Codex or Gemini as the model, press Cancel. Expected: no process of the run is left behind (#245).
- [ ] Close the backlog import in the middle of a read, with a local MCP server and with one in WSL. Expected: the MCP server, the CLI and `wsl.exe` end (#245).
- [ ] From the pop-out of a chat and the companion: everything they did before still works. Expected: nothing they call is refused (#244).

## 4. Projects, files and usage

- [ ] Restart and open a large project, Claude Code and Codex. Expected: fast, with the same titles, previews, counts and labels as before (#250).
- [ ] Delete a session outside the app and reopen its project; move a Codex session to another project and restart. Expected: the first is gone, the second shows in its new project (#250).
- [ ] With a WSL project and its distro stopped, open Home. Expected: the distro is not started, and its sessions are not forgotten (#250).
- [ ] Open a WSL folder with more than 1000 entries: scroll, rename, delete with confirmation, Tab between rows, double click. Expected: all work; a small folder looks exactly as before (#251).
- [ ] With two distros, one stopped and one broken, open Projects and refresh again within 30 s. Expected: faster than before, both show when they answer, and the second refresh does not wait for the broken one (#240).
- [ ] Add and remove an MCP server; upload files by drop and by the button. Expected: both still work (#244).
- [ ] Usage at 960 px in Portuguese, week and month ranges. Expected: the label beside the highlighted day shows and no two labels overlap (#248).

## 5. First run and language

- [ ] Start with a fresh profile. Expected: the language choice on the first screen switches the text at once, the new step fits without scrolling, and Skip and Start still close (#249).
- [ ] In Portuguese, open a remote file without permission and open the MCP view with a damaged Claude Code settings file. Expected: both errors are in Portuguese (#247).
- [ ] Look at What's new and the quick launcher's footer. Expected: the section titles and the keys read well at their new size (#249).

## 6. Linux and macOS

- [ ] On Linux: block the microphone, open the companion's shortcut setting, forward local port 80, import a profile with a very long folder name. Expected: no message names Windows settings or limits (#241).
- [ ] On Windows: the same four messages. Expected: exactly as before (#241).
- [ ] On a Mac: copy and paste text and an image. Expected: both work on Electron 45 (#236).

## 7. Release pipeline

- [ ] After the tag, and before the draft is published: `gh attestation verify <installer> --repo JoaoDiasLeite/argos`. Expected: verified. Do not publish the draft until it is: the README promises the attestation from this version on, the step has never run, and a failure in it does not stop the workflow, so the run's log has to be read (#238).
- [ ] Before the tag, run the release workflow by hand and download the three installers it builds. Expected: Windows, Linux and macOS all build; none has been built since the move to Electron 45, the packaging change and the npm pin (#236, #237, #238).
- [ ] Check the release run used the pinned npm. Expected: the version in the workflow, not a newer one (#238).

## Known limits, not checks

- The local Claude path only aborts a cancelled run; ending the CLI and the MCP servers it started is left to the SDK.
- Search still reads the transcripts on the first search after a restart. A persistent index of their content was left for the maintainer to decide, since it would keep conversation content on disk.
- The session lists still create every row; only the remote and the WSL file lists are windowed.
- The session index is emptied by every new version, on purpose.
- The AppImage still cannot explain a failed sandbox start itself; the README covers it.
- On Linux, Argos does not say that the companion never lands on windows, and "Focus Assist" keeps its Windows name.
- The Settings side menu row still wraps its chips to a second line at 960 px; fitting them needs a design decision.
- The preload is still the same for every window.
- `safeStorage`'s synchronous calls are deprecated in Electron 45 and removed in 46; they must move before that update.
