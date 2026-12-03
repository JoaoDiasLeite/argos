# Argos, the assistant

_Started 2026-11-27 from the owner's two mockups (an animated sphere with four states, and
a "personal assistant" dashboard around it), and re-aimed on 2026-11-28 by the owner: the
assistant is called **Argos** and is meant to be an assistant in the manner of J.A.R.V.I.S.
or F.R.I.D.A.Y.: you talk to it, it knows the state of everything, it answers, and in time
it acts for you. This says what is built, the rules it is built inside, and what comes
next. It is an experiment: all of it stays behind labs._

**Status: the orb, a conversation (text, read-only, with lookups) and notices are built,
hidden.** No voice, no actions.

## 1. What is built

**The orb** shows what the ops agent is doing in the intervention it follows:

| State | When | Caption |
|---|---|---|
| Resting | no intervention runs | how the last one followed ended, with its summary |
| Ready | one is open but its CLI sits at the prompt | its latest note, else that it waits for you to type |
| Thinking | its CLI is in a turn | the command in flight and its host, else the latest note |
| Waiting for you | it waits on an approval, a plan, or a command asked of the operator | what it waits on |
| Speaking | a note from the agent just landed, or Argos is answering | the note or the answer |

When several interventions run it follows one that waits on the operator, else the most
recently started. "Open the intervention" goes to its workspace.

**The conversation** is a line under the orb. A question goes to a headless run with no
built-in tool. It answers from a snapshot of the app's state written into its prompt, and
from a SELF block that says what Argos is: its model, that it runs as this machine's Claude
Code login (the default account, billed to its plan), that the conversation is saved
nowhere, what it can look up, and that it cannot act.

- recent interventions: servers, runbook, when, how each ended, its one-line outcome, and
  for an open one whether it works, waits on the operator or sits at its prompt. A
  finished one that left recommended actions, or asks unanswered or declined, is marked
  "finished with follow-ups";
- chats: name, project folder name, when each was last active, and whether each works,
  waits on you or is idle;
- a `today` section: chats touched, interventions started and how they ended, todos done
  and due. Fixed fields, no message text;
- saved servers: name, and whether it is marked production;
- open todos of the companion: title and due date.

On a Claude model it can also look seven things up, through an in-process tool server built
for that one question:

- `intervention_details`: one intervention of the snapshot, by its number: the task, the
  plan's step titles, each command by its rule's name with how it went, and the ops
  agent's notes (summary, hypotheses, findings, timeline, recommended actions);
- `week_plan`: this week's intention, priorities and tasks from the Planner;
- `sprints`: the sprints that are not over, with their items and totals;
- `plan_usage`: how much of each plan window is used, from the app's last check, with
  `nearLimit` from 80%;
- `recent_chats`: up to 40 chats, each by name, project folder, last move and state; a
  name has its links, addresses, hosts and paths redacted, and no message text is read;
- `companion_notes`: up to 30 notes, each by its first line (redacted, cut at 120) and
  when it was written, never the rest of the note;
- `cli_updates`: how the last update of the agent CLIs went, per CLI and place (a WSL
  distro by position, not name), with versions and an enum result, never the error text.

Its model is a setting (`assistantPrefs.model`), always a Claude model: `fast` is Claude's
tier-1 model in the catalogue (Haiku), `balanced` the cheap clamp (the default), `app` the
default model unclamped. When the app's default model is Codex's or Antigravity's, `fast`
and `balanced` mean the same and `app` is the cheap ceiling, as there is no Claude model
the user picked. A failed question shows one fixed line for its reason (plan
limit, signed out, CLI missing, timeout, stopped, budget, tools, provider, other); the
engine's own error text goes to the log only.

While it looks something up the caption says so ("A ver o plano da semana…"). With Claude
Code switched off Argos does not answer at all: it says so and gives the reason (rule 4).

Asked to do something, Argos says it cannot yet and names where in the app to do it.

The view keeps the orb and the line to ask in place while an answer is long: only the
caption scrolls.

**Speaking up.** Argos tells, unasked, what happened where the user was not looking: a chat
or an intervention now waits on them, an intervention ended (or ended with follow-ups
left), a chat stopped. Each is a fixed sentence around a name, folded from what App already
tracks; no model runs for it. A notice that an intervention ended is shown only once main
has seen its `run.end` in the ledger.

- Away from the view, the rail entry carries a count of what has not been seen.
- When the view is looked at (open, in a window that is not hidden) the orb says the unseen
  ones, at most three in full, and they count as seen. The last three stay listed under
  the line to ask, each with a button to its chat or intervention while that still exists.
- Nothing is said of what is on screen when it happens, nor of what the orb itself shows:
  that the intervention it follows waits, or how the only one running ended.
- A notice that stopped being true before it was seen is dropped (a chat that was answered,
  one that works again).

## 2. How it is hidden

Two switches, both needed: labs (Settings, About, seven taps on the version) and "Argos,
the assistant", a row that only shows under labs once labs is on (`config.json`
`assistant`). With either off there is no rail entry, no palette item, a deep link to the
view lands on Home, and main refuses a question (`assistant:ask` answers `labs-off`). It
has no changelog entry while it is hidden.

## 3. Rules

1. **Voice and chat never answer a gate.** Whatever Argos becomes able to do, an approval,
   a plan or an operator request is confirmed by a click on the thing being approved. A
   wrong transcription, someone else's voice in the room, or text Argos read somewhere
   must not be able to approve a `systemctl restart`.
2. **What Argos reads is data.** Server names, chat names, todo titles and run outcomes
   are written by people and by other models. The prompt says to follow none of it. This
   is what stands between a hostile string and an action once actions exist, so every
   action must also be confirmed by the user and never taken on the model's word alone.
3. **What Argos is shown is an allowlist.** `assistant-pure.ts` (the snapshot) and
   `assistant-tools-pure.ts` (each lookup) name every field that goes to the model. No
   host address, login, key path, command line, command output, URL, account name or
   message text goes with it, nor anything written by a third party (a forge's issue
   text); a note's `evidence` is left out because it may quote output. Tests hold that
   for the snapshot and for each lookup. A new field is a decision, not a default.
4. **"It cannot act" is a check, not a sentence in a prompt.** The run has permissions
   bypassed, so what it can do is exactly the tools it holds. Main stops it at init if it
   holds any tool that is not one of Argos's own lookups. A lookup takes a position in a
   list or nothing: never an id, a path, a date or free text, and the position is
   resolved against the runs that question's snapshot showed. No lookup opens a
   connection, reads a file by name or reads what was said in a chat.
   The check depends on what each adapter reports at init. Codex and Gemini report no
   tools, so on them it proves nothing: Codex's read-only sandbox still gives the model a
   shell, and Gemini switches to `yolo` once an MCP server is attached. Argos therefore
   answers on Claude whatever the app's default model is, and refuses when Claude Code is
   switched off (`reason: 'provider'`). Antigravity's `agy` was measured since (1.5.23): it
   reports its tools at init but cannot start without its 60 built-ins.
5. **Only the servers Argos attaches.** The run is started with `strictMcpConfig` and
   with the account's claude.ai connectors turned off. Without that, those connectors
   (Drive, Atlassian and the like) attach themselves whenever they connect before the
   run starts: found in testing, where rule 4's check stopped about one question in
   seven until this was added.
6. **No state of its own for what runs.** Whether something runs or waits comes from what
   App and main already track (`opsRunning`, the terminal busy signal, the approval
   queue, the operator requests), never from the ledger alone: the ledger has no line for
   "between calls" or for the plan prompt, and a terminal that dies logs no `run.end`.
7. **It claims only what it can see.** At rest the orb says how a run ended only when that
   run's `run.end` is in the ledger; Argos is told to say when the snapshot does not hold
   an answer rather than guess.
8. **Argos never starts a model unasked.** A model runs when the user asks a question, and
   only then. What it says on its own is fixed text. A notice names the thing and what
   happened: no command line, and no claim on how a run went.
9. **One exception to terminal-only, on purpose.** Since 2.0 agents speak only in a
   terminal (`docs/TERMINAL_ONLY_PLAN.md`). Argos is the owner's decided exception: a
   headless run whose text reaches the interface. It is the only one, and it holds no
   tool but its own lookups.

The first build had three more fences ("it only shows", "ops only", "it does not duplicate
the companion"). They were right for an orb that mirrors the ops agent and are dropped for
an assistant that is meant to span the app; rule 1 is what was kept of them.

## 4. Where the code is

- `src/main/assistant-pure.ts`: who may ask, the snapshot, the prompt. Tested.
- `src/main/assistant-tools-pure.ts`: what each lookup returns, and the check on the
  tools a run holds. Tested. `src/main/assistant-tools.ts` wires them into the SDK's
  in-process server, with their sources injected.
- `src/main/assistant-run.ts`: the question run (the `assistant` policy: no built-in tool,
  only its own server approved, six turns, the cheap tier of the default model, no session
  file left behind). It has no electron import and is tested with a fake engine. It
  refuses on a default model that is not Claude.
- `src/main/assistant-ipc.ts`: the IPC (`registerAssistantIpc`). It streams the answer to
  the window that asked. One at a time, with a stop and a 60 s timeout. Why a question
  failed goes to the log; the view only says it could not answer.
- `src/main/assistant-prefs-pure.ts`: the prefs, kept as `config.assistantPrefs`: memory,
  model tier (`fast | balanced | app`), daily budget, summon shortcut, mini orb, proposals,
  voice in and out. Most of them are not used yet.
- `src/renderer/src/lib/assistant-orb-pure.ts`: the fold from App's state and the ledger
  lines to a state and a caption, and the conversation laid over it. Tested.
- `src/renderer/src/lib/assistant-talk.ts`: the conversation, kept for the life of the
  window and saved nowhere.
- `src/renderer/src/lib/assistant-notices-pure.ts`: the fold from two observations of the
  app to notices. Tested. `assistant-notices.ts` keeps them for the life of the window;
  App feeds it (`assistantObserved`) only while the assistant is on, and switching it off
  empties it.
- `src/renderer/src/components/AssistantOrb.tsx`: the canvas. One loop reading the state
  from a ref; stops with the view and while the window is hidden; theme tokens for colour;
  honours reduced motion.
- `src/renderer/src/views/AssistantView.tsx`: two columns. Beside the orb, the day's counts
  (`assistant/AssistantToday.tsx`: a count that is not zero asks its fixed question), the
  Open button, the last notices and the earlier conversations; then the conversation, every
  exchange listed, with the line to ask under it. What follows the finished exchanges is
  decided in `lib/assistant-transcript-pure.ts`. Tested. Under 900 px the day becomes a
  strip over the conversation.
- `src/renderer/src/hooks/useLabs.ts`: `useAssistant()`, null until the config is read so
  a deep link is not bounced before the switches are known.

## 5. Known limits

- The answer arrives whole, not streamed: the engine is not asked for partial messages.
  The view reveals it a little at a time so it reads as said.
- Argos knows the snapshot and its four lookups, nothing else: not a server's live
  state, not a command's output, not what was said in a chat, not the files of a project.
- Argos answers only on Claude, because rule 4's check cannot hold on Codex or Antigravity.
  With another provider's model as the app default it still answers, on Claude Code's
  plan; with Claude Code switched off it refuses.
- `plan_usage` was only seen answering "unavailable": the test instance's account is not
  authorised for the usage endpoint. Its mapping is covered by a unit test.
- The conversation and the notices are forgotten when the window closes.
- A chat that stops is said to have "stopped: it is done, or it waits for you". The app
  learns that a chat waits only when its CLI notifies, and a CLI parked on a question it
  drew in its own terminal did not, in testing; the sentence claims no more than that.
- Outside its view, the only sign of a notice is the count on the rail entry: no toast, no
  system notification (the app already raises those for approvals and finished chats).
- In the running app only one notice was seen: a chat that stopped, in English. No "needs
  you" notice was seen for a chat or an intervention, no intervention notice at all, and
  the pt-PT sentences were not rendered. The fold behind them is covered by unit tests;
  the wiring from App was not exercised with a real intervention.
- A notice that lands while the view is open is seen at once, so a busy signal that drops
  and comes back within one turn would list "stopped" twice.
- For its first four seconds, and after being switched on, Argos only takes note of how
  things stand: what was already waiting then is not announced.
- For the ten seconds or so a CLI takes to start, the orb says "Ready" rather than
  "Thinking": the busy signal leaves a terminal's launch out.
- `scripts/visual-check/launch.js` starts the app from a folder where the ops relay is not
  found, so an intervention started there has no ops tools. Testing one needs the relay
  copied beside the launcher, or a normal start.

## 6. What comes next

The full plan, phase by phase, is `docs/ASSISTANT_ROADMAP.md`. In short:

Each only after the one before has been used for a while.

1. **Voice in.** Reuse the companion's local dictation (`src/main/companion-voice.ts`);
   the recorder already reports a level for a "listening" state. Needs the microphone
   permission extended beyond the companion's bubble (`installMicrophonePermission` in
   `src/main/index.ts`).
2. **Voice out.** `sherpa-onnx-node`, already a dependency, ships a TTS module; the
   quality of its pt-PT voices is unknown.
3. **Act, with confirmation.** Start a diagnosis, open a chat, add a todo: each proposed
   by Argos and confirmed by a click, under rules 1, 2 and 4.

## 7. Open questions

- The orb's caption shows a command's argv and the agent's notes in large type, in a view
  meant to stay open. It is what the workspace shows, but more visible on a shared
  screen. If that matters, the caption can show the rule's title and the host only.
- "Jarvis" already names the tool the base intervention changes servers through. The
  assistant is Argos, and should not be called Jarvis anywhere in the app.

_Closed: the other headless runs (planner assist, standup, sprint backfill, the companion's
date reading and command explanation) now start with `strictMcpConfig` and the account's
claude.ai connectors off, as Argos does (#106)._
