# Argos system design

_The rules the ops surfaces were rebuilt on in 2.0.0 (wireframes C2, D2, E2, F2 in
`docs/wireframes/`), written down so the rest of the app can be brought to them. Every
rule here was either already in `global.css` or was decided with the owner on 2026-10-02.
Tokens are the ones in `src/renderer/src/styles/global.css`; never hard-code a colour._

## 1. Shape

**Rounded means clickable.** The eye learns one thing: a rounded corner is something you
can press.

| Element | Radius | Token |
|---|---|---|
| Buttons, segmented controls, toggles, tabs, pills that act | 8 px | `--radius` |
| Panels, inputs, textareas, rows, code blocks, tiles, toasts, sheets | 4 px | `--radius-surface` |
| Chips and badges that only label | 3 px | inline |
| Dots | 50 % | |
| Nothing | 12 px | `--radius-lg` is legacy; do not add new uses |

A control that looks like a button but is not one (a disabled "Report" with no run) still
takes 8 px: shape says what it *is*, state says whether it works now.

## 2. Surfaces and depth

Four backgrounds, used as steps, never as decoration: `--bg-0` the page, `--bg-1` a
column or sheet, `--bg-2` a block inside it, `--bg-3` a hover or a pressed state. Borders
are `--border`; `--border-light` only on the one element that has focus or is the active
choice. **No cards inside cards**: a block inside a column is a flat `--bg-2` area with a
4 px radius; a list inside a block is rows separated by nothing but spacing.

Tint carries meaning, so it is rare. Only an element that needs the operator (an approval
waiting, a refused call, a failed exit) is tinted, with a 6 % wash of its state colour and
a 22–45 % border of the same. Routine rows stay untinted.

Sheets, not modals. A document or a decision that needs room opens as a right-hand sheet
over the content (`--bg-1`, 1 px `--border` on the left, a soft shadow); it has its own
close control, and Esc or a click on the scrim closes it too (a sheet holding unsaved
work guards its own close). Modals are for the rare
blocking question with no context of its own (a password). Toasts exist only while the
window is hidden and withdraw when it is focused.

## 3. Colour

| Role | Token | Where |
|---|---|---|
| Primary action | `--accent` fill, `--bg-0` text | One per screen. |
| Ran, allowed, intact | `--success` | Dots, counts, "exit 0". |
| Asks, sudo, exit ≠ 0, waiting | `--warn` | Dots, counts, the waiting block's border. |
| Refused, failed, stop, destructive | `--error` | Dots, counts, Stop, "Deny and stop". |
| Queued, pending, unknown | `--text-2` | Grey dot, muted text. |

The same colour means the same thing everywhere: green never decorates, red never
emphasises. A proportion bar is these colours in order (success, warn, error) on `--bg-2`.
Both themes must pass by reading `global.css`, not by testing one.

## 4. Type

`--font-sans` for everything the operator reads, `--font-mono` for anything that runs or
identifies (commands, paths, hashes, ids, file names). Sizes: 22 px page title (650),
15 px section title (650), 13.5 px body, 13 px rows, 12.5 px commands, 12 px secondary,
11.5 px helper text, 11 px eyebrow in uppercase with 0.12 em tracking and `--text-2`.
Weight 650 for titles and numbers, 600 for labels and pills, 400 for text. Letter-spacing
−0.01 em on titles only. Line height 1.5 for prose, 1.7 for terminal-like text.

Numbers that matter are the biggest thing in their block (20 px, 650) with an 11.5 px
`--text-2` caption under them: "33 / commands run on their own".

## 5. Icons

Inline SVG, 24-unit viewBox, 2 px stroke, round caps and joins, `currentColor`, 13–16 px
rendered. A chevron is `M6 9l6 6 6-6`, never a text caret (`v`, `⌄`, `▾`). No emoji. An
icon-only control carries `aria-label`.

## 6. Controls

- **Sizes**: controls in sheets and forms are 36–40 px tall; at the end of a settings
  row they are 28 px (§10). Both figures below are the sheet and form size.
- **Primary button**: `--accent` fill, dark text, 8 px, 36–40 px tall, one per screen,
  may carry a small icon before the label (play on Start).
- **Quiet button**: transparent, 1 px `--border-light`, `--text-1`, 8 px, same height.
  `.small` is the 28 px size, the only button at the end of a settings row.
- **Danger**: text in `--error` with no fill, or a quiet button with an `--error` border
  (`.btn-ghost.danger`); never a red fill.
- **Segmented control**: one 8 px frame, the active segment on `--bg-2`; 28 px tall in a
  settings row.
- **Select**: a 4 px input-shaped surface with the value, optional muted detail, and a
  chevron at the right, 10 px from the edge; opens a 4 px list below with the same rows.
  At the end of a settings row it is always 220 × 28.
- **Inputs and textareas**: 4 px, `--bg-1`, 1 px `--border`, `--border-light` on focus,
  36–40 px tall (28 at the end of a settings row), 12 px side padding. Labels above at
  12 px, 600, `--text-1`; "optional" in `--text-2` 400 after the label, never an asterisk.
- **Keyboard**: Enter confirms the primary action, Esc the quiet one; say so in a helper
  line under the buttons ("Enter approves · Esc rejects"). Ignore Enter for the first
  400 ms after a decision appears, so a keystroke meant for the terminal cannot approve it.

## 7. Layout

Desktop only. A workspace is content left and one column right (440–520 px) with a 1 px
`--border` between. Column sections are separated by borders, not boxes. The thing that
needs the operator sits at the top of the column and is the only highlighted block. Lists
of past things fold to one line each under a divider with a centred caption ("Earlier
today · 2 runs"). Spacing scale: 4, 6, 8, 10, 12, 14, 16, 18, 22, 28, 36, 48, 64.

## 8. Words

- Say what happens, not what the system is: "Approve 14 of 16 steps", "will ask you
  first", "not in runbook", "outside this intervention".
- Never show a raw identifier where a name exists: the host's name, not its address; the
  step's title, not the tool id; "Audit log", not "ledger".
- English in the UI, formal European Portuguese in anything that reaches a client; no em or
  en dashes in client text, hyphens only.
- Helper text is one sentence, 11.5 px, `--text-2`, under the control it explains.
- A refusal is a sentence that names the token or rule that refused it.

## 9. Bringing the rest of the app here

Done on 2026-10-02, in the batches of `docs/PORT_PLAN.md` (`f1edc18` to `732fec0`): shared
controls and a `Sheet` first, then Servers, Settings, Projects, Sprint, Home, the sidebar and
setup pane, Usage, and a sweep over everything else. Each batch was checked in both themes
with the visual-check skill. What the wireframes show and the renderer cannot yet feed is
listed under "Open" in `docs/NEXT_FIXES.md`.

Two rules were added along the way and belong here:

- **A detail column that exists only while something is selected** (Projects, Servers)
  closes on a click outside it or Esc, slides its width open and shut over 160 ms while
  keeping its last content (`useLingering`, `.slide-col`), and respects
  `prefers-reduced-motion`. A column that is always live (Home, Sprint, Usage) does not
  slide, and when a section of it is empty it says so in one `.help` line rather than
  disappearing.
- **A footer sits under the content**, never pinned to the bottom of a column with nothing
  above it.

## 10. Settings and choices

- **One control per kind of choice.** On or off: the toggle switch. One of two to
  four short, fixed options: the segmented control. One of five or more, or a list
  that changes: the select. Several of a set whose order matters: chips with a
  grip (8 px, they are pressed). Nothing else; a pill is never a switch.
- **A settings row is one line.** Label on the left, one cluster of controls on
  the right, every cluster ending at the same edge. The explanation sits behind
  the "i"; the current state follows the label after a middle dot, with a 6 px dot
  in its state colour when it is a health state. A path is the only second line.
  One setting per row: no captions over controls.
- **Sizes at the end of a row.** Controls are 28 px tall. A select is 220 px wide,
  always. Buttons take the width of their label.
- **Row buttons.** The small quiet button, labelled with a verb: no arrow, no
  ellipsis. At most three in a row, the destructive one last, as danger. The
  primary fill appears in Settings only when something waits for the operator
  (an update ready to install).
- **Icon-only buttons** are for actions everyone knows (refresh, changes, close),
  28 px, no border, with aria-label and a tooltip.
- **A row that depends on another** steps in 18 px under it and is disabled while
  the other is off; it does not disappear.
- **Groups.** An eyebrow, then two to six rows, 28 px above the eyebrow. A single
  row joins the nearest group rather than getting a header of its own.
- **No prose in a navigation column.** A column of navigation holds names and one
  line of state. Explanations go behind an "i", or as one help line inside a menu
  or sheet.
- **Alpha.** Unfinished features are listed only in the Alpha menu, opened from
  the version once developer mode is unlocked. Each has its own switch and one
  sentence. The wrench is the only mark of developer mode in the chrome.

## 11. Motion and feedback

Argos is a tool that is open all day, so motion is the exception. The first part of this
section describes what the renderer does today, read from the code on 2026-12-16; the
second is what is worth adding; the third is what was looked at and is not recommended.
The second and third parts are proposals: none is built, and none has been decided with
the owner yet.

### What the renderer does today

- **The more often a surface opens, the less it moves.** The command palette, menus,
  selects, sheets and modals appear and disappear with no entrance animation. Keep it
  so: they are opened hundreds of times a day. The one panel that does animate in is
  the changes viewer (`changes-panel-in`, 160 ms), which is opened far less often.
- **Motion marks a change the operator did not cause or could lose track of**: a detail
  column sliding in (160 ms, §9), an activity row arriving (`ac-slot`, 160–220 ms), the
  row a search result led to (`srow-flash`), a freshly saved review (`review-flash`), a
  state that waits for them (the halo on a session dot, nav badge or pending run).
- **Transitions are short and plain**: 120–150 ms for hover and state colour, 160–220 ms
  for something that moves, `ease` or `ease-out`, no spring or overshoot. Looping state
  indicators (halos, pulses, the spinner) and fading flashes are longer by nature and
  are not transitions.
- **`prefers-reduced-motion` is honoured** by every stylesheet that animates, and the
  reduced version still shows the state (an outline in place of a flash). The only
  animations without a reduced version are the two spinners (`spin` in `global.css`,
  `chat-terminal-spin`), which is acceptable for a busy indicator.
- **Focus is staged with a scrim, not blur.** A sheet or the palette dims the content
  with 55 % `--bg-0`, a modal with 60 % black. `backdrop-filter` is used only by the
  optional translucent sidebar.
- **A decision cannot be confirmed by accident.** Approvals ignore input for the first
  400 ms (`useArmedAfter`, §6); a destructive row action asks again in place (remove an
  account, delete a remote file) instead of opening a modal.
- **A menu opens below its trigger**, aligned to its left or right edge as the caller
  says (`Menu` `align`). It does not look at the room available.

### Worth adding

Ordered by value. Each is small and fits the behaviour above.

1. **Motion tokens.** Durations are literals today (0.12s, 0.15s, 160ms, 220ms). Add
   `--motion-fast: 120ms`, `--motion-base: 160ms`, `--motion-slow: 220ms` and
   `--ease-out` to `global.css` and use them, so the scale is enforced by name.
2. **One confirmation pattern for "copied" and "saved".** Six places swap a label or an
   icon in an instant, each with its own timer (code block, diff, tunnel address, ask
   card, week summary in the companion, hooks sheet). Make it one hook and one class:
   the icon crossfades to a check (opacity and a 0.9 → 1 scale, `--motion-fast`), holds
   1.5 s, and goes back. No blur, no colour pulse; the check is the confirmation.
3. **Hit targets.** §10 gives icon-only buttons 28 px, but several pressed things are
   smaller: the close on a server tab and on a pending run, chip removers, the row
   buttons in the SFTP browser, the version bar's buttons (26 px). Keep the glyph and
   grow the pressable area to 28 px with padding or a pseudo-element. Each needs a look
   in the running app first; some sit in rows too tight for it.
4. **Answer within 400 ms.** A click should change something on screen at once. When the
   result comes from the main process or a server, update the renderer state first and
   reconcile after (renaming a session already does); when that is not possible, the
   control itself shows it is busy (disabled, with the `.spin` icon). Today this is done
   case by case; the Status pane, containers and SFTP are the places to check.
5. **Menus that mind the edge.** A menu near the bottom of the window should open
   upwards, still anchored to the corner of its trigger. Placement only: it stays
   instant.
6. **A cap on menu length.** About seven items, grouped, the destructive one last (§10
   already caps row buttons at three). A longer list becomes a select with search or
   moves to the palette. The current menus were not counted one by one.
7. **The sliding segment.** In a framed segmented control the `--bg-2` fill may slide to
   the chosen segment over `--motion-base`. Only there; plain tabs (`.seg-tabs`) switch
   content and stay instant.
8. **Placeholders that keep the layout.** A list that loads from a server should hold
   its rows' height while it loads, as still `--bg-2` bars, so nothing jumps when the
   data lands. No shimmer. There are no placeholders of any kind today.
9. **Button that becomes its progress.** For the few long actions with a known length
   (voice model download, CLI install, profile export), the button that started it shows
   the progress in place and returns to its label, instead of a bar appearing elsewhere.

### Open question

- **Hold to confirm** for irreversible actions against a server (delete a remote file,
  remove a container): a 600 ms hold filling the button's `--error` border, with a
  keyboard path and a fallback under `prefers-reduced-motion`. It would replace the
  ask-again pattern those actions use today; having both for the same action is worse
  than either. To be decided by the owner.

### Looked at, not recommended

- **Rubber-band scrolling**: the platform's job. macOS does it natively; Windows with a
  mouse has no overscroll, and faking it is wrong there.
- **Shared-element expansion** (a card growing into its detail): needs a layout
  animation library and contradicts the sheet model (§2). The sliding column is the
  Argos answer to "where did this come from".
- **Search that expands on focus**: every search field has a fixed width in a fixed
  layout (sidebar, Projects, Settings, palette), and a field that grows pushes its
  neighbours. The palette is already the wide search.
- **Mask reveals, blur crossfades, shimmer**: decoration on content that is text and
  terminal output; blur and masks are also the costly ones next to a WebGL terminal.
- **Squash and stretch on the toggle, magnetic buttons, velocity tilt, liquid fills**:
  playful physics that suits a consumer app. The toggle keeps its 150 ms slide.
- **Entrance animations on the palette, menus and modals**: see the first point.
