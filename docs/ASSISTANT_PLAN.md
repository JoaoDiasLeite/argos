# Assistant orb — a face for the ops agent

_Written 2026-11-27 with the first build (branch `feat/assistant-orb`), from the owner's
two mockups: an animated sphere with four states, and a full "personal assistant"
dashboard around it. This says what was built, what the orb may and may not do, and what
would come next. It is an experiment: nothing here is promised._

**Status: v1 built, hidden.** No voice.

## 1. What it is

A view with an animated sphere that shows what the ops agent is doing in the intervention
it follows:

| State | When | Caption |
|---|---|---|
| Resting | no intervention runs | how the last one followed ended, with its summary |
| Ready | one is open but its CLI sits at the prompt | its latest note, else that it waits for you to type |
| Thinking | its CLI is in a turn | the command in flight and its host, else the latest note |
| Waiting for you | it waits on an approval, a plan, or a command asked of the operator | what it waits on |
| Speaking | a note from the agent just landed | the note, typed out |

When several interventions run it follows one that waits on the operator, else the most
recently started. "Open the intervention" goes to its workspace.

## 2. How it is hidden

Two switches, both needed: labs (Settings, About, seven taps on the version) and
"Assistant orb", a row that only shows under labs once labs is on (`config.json`
`assistant`). With either off there is no rail entry, no palette item, and a deep link to
the view lands on Home. It has no changelog entry while it is hidden.

## 3. Fences

These hold for v1 and are the rules any later phase is built inside.

1. **It only shows.** The orb never answers an approval, a plan or an operator request.
   Those are answered where they always were, in the intervention's workspace. This is
   the rule voice must keep: speech may become the text of a prompt, never the answer to
   a gate. A wrong transcription, or someone else's voice in the room, must not be able
   to approve a `systemctl restart`. Confirming stays a click.
2. **Ops only.** It follows interventions, not chats or remote sessions. Chats are
   terminals with no structured events, so there would be nothing to caption.
3. **No state of its own.** Whether something runs or waits comes from App
   (`opsRunning`, the terminal busy signal, the approval queue, the operator requests), never from the ledger
   alone: the ledger has no line for "between calls" or for the plan prompt, and a
   terminal that dies logs no `run.end`. The ledger only adds detail. Main keeps the
   switch and nothing else.
4. **It does not duplicate the companion.** Todos, notes, reminders and dictation live
   there. The second mockup's side columns (agenda, quick notes, Personal tab, local
   model, GPU) are out of scope.
5. **It claims only what is logged.** At rest it says how a run ended only when that
   run's `run.end` is in the ledger.

## 4. Where the code is

- `src/renderer/src/lib/assistant-orb-pure.ts`: the fold from App's state and the ledger
  lines to a state and a caption, and which intervention is followed. Tested.
- `src/renderer/src/components/AssistantOrb.tsx`: the canvas. One loop reading the state
  from a ref; stops with the view and while the window is hidden; theme tokens for colour;
  honours reduced motion.
- `src/renderer/src/views/AssistantView.tsx`: status line, orb, caption, the Open button.
- `src/renderer/src/hooks/useLabs.ts`: `useAssistant()`, null until the config is read so
  a deep link is not bounced before the switches are known.

## 5. What could come next

Each only after the one before has been used for a while.

- **v2, voice in and a conversation.** Reuse the companion's local dictation
  (`src/main/companion-voice.ts`); the recorder already reports a level for the
  "listening" state. Needs: the microphone permission extended beyond the companion's
  bubble (`installMicrophonePermission` in `src/main/index.ts`), and a decision on where
  the agent's reply text comes from, since the agent speaks only in a terminal
  (`docs/TERMINAL_ONLY_PLAN.md`). Transport is preload IPC: the renderer's CSP has
  `connect-src 'self'`, so the mockup's WebSocket is not an option.
- **v3, voice out and local metrics.** `sherpa-onnx-node`, already a dependency, ships a
  TTS module; the quality of its pt-PT voices is unknown.

## 6. Open question

The caption shows the command's argv and the agent's notes in large type, in a view meant
to stay open. It is what the workspace shows, but more visible on a shared screen. If
that matters, the caption can show the rule's title and the host without the argv.
