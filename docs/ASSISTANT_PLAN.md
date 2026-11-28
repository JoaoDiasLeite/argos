# Argos, the assistant

_Started 2026-11-27 from the owner's two mockups (an animated sphere with four states, and
a "personal assistant" dashboard around it), and re-aimed on 2026-11-28 by the owner: the
assistant is called **Argos** and is meant to be an assistant in the manner of J.A.R.V.I.S.
or F.R.I.D.A.Y.: you talk to it, it knows the state of everything, it answers, and in time
it acts for you. This says what is built, the rules it is built inside, and what comes
next. It is an experiment: all of it stays behind labs._

**Status: the orb and a first conversation (text, read-only) are built, hidden.** No voice,
no actions.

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

**The conversation** is a line under the orb. A question goes to a headless run that has no
tools at all; it answers from a snapshot of the app's state written into its prompt:

- recent interventions: servers, runbook, when, how each ended, its one-line outcome, and
  for an open one whether it works, waits on the operator or sits at its prompt;
- chats: name, project folder name, and whether each works, waits on you or is idle;
- saved servers: name, and whether it is marked production;
- open todos of the companion: title and due date.

Asked to do something, Argos says it cannot yet and names where in the app to do it.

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
3. **The snapshot is an allowlist.** `assistant-pure.ts` names each field that goes to the
   model. No host address, login, key path, command, command output, account or message
   text goes with it; a test holds that. A new field is a decision, not a default.
4. **No state of its own for what runs.** Whether something runs or waits comes from what
   App and main already track (`opsRunning`, the terminal busy signal, the approval
   queue, the operator requests), never from the ledger alone: the ledger has no line for
   "between calls" or for the plan prompt, and a terminal that dies logs no `run.end`.
5. **It claims only what it can see.** At rest the orb says how a run ended only when that
   run's `run.end` is in the ledger; Argos is told to say when the snapshot does not hold
   an answer rather than guess.
6. **One exception to terminal-only, on purpose.** Since 2.0 agents speak only in a
   terminal (`docs/TERMINAL_ONLY_PLAN.md`). Argos is the owner's decided exception: a
   headless run whose text reaches the interface. It is the only one, and it has no tools.

The first build had three more fences ("it only shows", "ops only", "it does not duplicate
the companion"). They were right for an orb that mirrors the ops agent and are dropped for
an assistant that is meant to span the app; rule 1 is what was kept of them.

## 4. Where the code is

- `src/main/assistant-pure.ts`: who may ask, the snapshot, the prompt. Tested.
- `src/main/index.ts`, "Argos, the assistant": reads the sources, runs the question
  (`headless-reasoning` policy: no tools, the cheap tier of the default model, no session
  file left behind), streams the answer to the window that asked. One at a time, with a
  stop and a 60 s timeout.
- `src/renderer/src/lib/assistant-orb-pure.ts`: the fold from App's state and the ledger
  lines to a state and a caption, and the conversation laid over it. Tested.
- `src/renderer/src/lib/assistant-talk.ts`: the conversation, kept for the life of the
  window and saved nowhere.
- `src/renderer/src/components/AssistantOrb.tsx`: the canvas. One loop reading the state
  from a ref; stops with the view and while the window is hidden; theme tokens for colour;
  honours reduced motion.
- `src/renderer/src/views/AssistantView.tsx`: status line, orb, caption, the Open button,
  the line to ask.
- `src/renderer/src/hooks/useLabs.ts`: `useAssistant()`, null until the config is read so
  a deep link is not bounced before the switches are known.

## 5. Known limits

- The answer arrives whole, not streamed: the engine is not asked for partial messages.
  The view reveals it a little at a time so it reads as said.
- The snapshot is the only thing Argos knows. It cannot look anything up: not the details
  of one intervention, not a server's state, not the planner, sprints or usage.
- The conversation is forgotten when the window closes.
- For the ten seconds or so a CLI takes to start, the orb says "Ready" rather than
  "Thinking": the busy signal leaves a terminal's launch out.
- `scripts/visual-check/launch.js` starts the app from a folder where the ops relay is not
  found, so an intervention started there has no ops tools. Testing one needs the relay
  copied beside the launcher, or a normal start.

## 6. What comes next

Each only after the one before has been used for a while.

1. **Know more, on request.** Read-only tools instead of one snapshot: the details and
   notes of an intervention, the planner and sprints, usage. Still no way to change
   anything.
2. **Speak up.** Say when something needs you or ends, without being asked.
3. **Voice in.** Reuse the companion's local dictation (`src/main/companion-voice.ts`);
   the recorder already reports a level for a "listening" state. Needs the microphone
   permission extended beyond the companion's bubble (`installMicrophonePermission` in
   `src/main/index.ts`).
4. **Voice out.** `sherpa-onnx-node`, already a dependency, ships a TTS module; the
   quality of its pt-PT voices is unknown.
5. **Act, with confirmation.** Start a diagnosis, open a chat, add a todo: each proposed
   by Argos and confirmed by a click, under rules 1 and 2.

## 7. Open questions

- The orb's caption shows a command's argv and the agent's notes in large type, in a view
  meant to stay open. It is what the workspace shows, but more visible on a shared
  screen. If that matters, the caption can show the rule's title and the host only.
- "Jarvis" already names the tool the base intervention changes servers through. The
  assistant is Argos, and should not be called Jarvis anywhere in the app.
