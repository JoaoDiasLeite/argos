
# Design team findings (visual system, interaction, accessibility, copy and i18n)

Pinned commit `2659e19` (verified with `git rev-parse HEAD` at the start). Read-only review. Contrast figures are computed by script from the token values in `src/renderer/src/styles/global.css` (WCAG 2.x relative luminance). "From code, not seen" marks surfaces that were not in the captures.

## Coverage

The per-role lists of files read are not published in this version.

## Findings

### Role 1: Visual system

### UX-01 · Colours that only work in dark
- Severity: Low
- Status: Partly fixed in #159
- Summary: A few hard-coded colours remain that only suit the dark theme.

### Role 2: Interaction

### UX-07 · Deleting a chat from the sidebar: one click on a hover-only x, no confirmation, kills the running CLI
- Status: Fixed in #166
- Team / role: Design / Interaction
- Severity: Medium
- Type: UX
- Evidence: `components/Sidebar.tsx:688-707` the delete button exists only `hoveredId === s.id` and does `onClick={(e) => { e.stopPropagation(); onDeleteSession(s.id) }}` with an `x` glyph titled "Delete"; `App.tsx:3272` `onDeleteSession={deleteSession}`; `App.tsx:1115-1140`: `await window.electronAPI.terminalKill(chatTerminalId(id))` then `deleteSession(id)`, no prompt. No `confirm`/two-step state in `Sidebar.tsx` (grep).
- Scenario: a chat is mid-run (a long CLI task, or an ops intervention terminal); the user aims for the row, the mouse lands on the x which sits where the unread dot was; the pty is killed and the Argos chat record deleted with no undo (the CLI transcript on disk survives, the live session does not).
- Proposed fix: if the chat is busy or waiting, ask first (reuse the inline confirm pattern of `SessionPeek` / `GroupsSheet`); a 5 s undo toast for the rest. Effort: S. Risk of the fix: low.
- Confidence: high on the path; did not verify a busy check inside `terminalKill` in main.

### UX-08 · Planner and Sprint board: a failed load leaves the spinner forever
- Status: Fixed in #162
- Team / role: Design / Interaction
- Severity: Medium
- Type: resilience
- Evidence: `views/PlannerView.tsx:188-193` `plannerGet(weekStart).then((w) => { ...; setLoading(false) })` with no `.catch`; `views/SprintBoard.tsx:330-336` `sprintList().then((list) => { ...; setLoading(false) })`, no `.catch`. PlannerView's gap is known (BRIEF); SprintBoard (the default Planner mode, Week is hidden) is not listed there.
- Scenario: `planner/` or `sprints/` unreadable, IPC rejects → "Loading" never ends, no retry, no message; the user cannot tell it from a slow load. Other views have catches (Projects, Remote, InterventionStart).
- Proposed fix: `.catch` setting an error state with a Retry button (`role="alert"` as in `Chat.tsx:177`). Effort: S. Risk of the fix: low.
- Confidence: high (code); not triggered.

### UX-09 · Global Ctrl+K, Ctrl+N, Ctrl+/ and Ctrl+1..3 are taken from the terminals
- Status: Discarded in verification (false positive)
- Team / role: Design / Interaction
- Severity: Medium
- Type: UX
- Evidence: `App.tsx:2985-2992` comment "none of them type a literal character, so stealing them from a focused input/textarea/xterm is harmless"; `App.tsx:2995-3010` `if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPaletteOpen(...) }`, same for `n` (new chat), `/`, `1..3`. xterm's custom handler (`ChatTerminal.tsx:457-540`) returns true for these keys, so they bubble to the window listener.
- Scenario: in a bash/zsh prompt on an SSH or WSL terminal, or in Claude Code's input box, Ctrl+K (kill to end of line), Ctrl+N (next history entry) and Ctrl+/ (undo in some CLIs) never reach the program; Ctrl+K opens the palette and Ctrl+N starts a new chat. They do type a control byte, so the comment is wrong. Ctrl+N also fires while an approval modal or secret prompt is open.
- Proposed fix: when focus is inside an xterm, require Ctrl+Shift (or Alt) for the app chords, or make them configurable; ignore while a modal is open. Effort: M. Risk of the fix: medium, muscle memory.
- Confidence: high on the code; not verified which exact CLI keys Claude Code uses.

### UX-10 · The 400 ms arming rule is applied five different ways; two approval surfaces arm only the keyboard
- Status: Fixed in #157
- Team / role: Design / Interaction
- Severity: Low
- Type: UX
- Evidence: `useArmedAfter` (disables the buttons) is used only by `ActivityColumn.tsx:715,734,737,780` and `toast/Toast.tsx:80,123,127`. Hand-rolled timers: `ApprovalModal.tsx:68-76` (`const shownAt = useRef(Date.now())`, gates only Ctrl+Enter; no `e.repeat` check; buttons at lines ~150-152 are never disabled), `PlanReviewSheet.tsx:43,78` (keys only; `e.repeat` is checked there; the Approve button is live at once), `CredentialsSheet.tsx:116`, `GroupsSheet.tsx:135`, `SessionPeek.tsx:132`, `companion/Bubble.tsx:572,790,831`. Approval is Ctrl+Enter in the modal (`lib/shortcuts.ts:91-95`), plain Enter in the plan sheet, while SYSTEM-DESIGN §6 says Enter.
- Scenario: a click aimed at the terminal lands on the centred "Allow once" 100 ms after the modal mounts; or a Ctrl+Enter held across the 400 ms mark auto-repeats and approves. `ApprovalModal` is keyed per `approvalId` (`App.tsx:3665`) so the timer does reset between requests; the issue is the unguarded pointer path and the missing `e.repeat`.
- Proposed fix: one `useArmedAfter` in ApprovalModal/PlanReviewSheet (disable buttons, ignore `e.repeat`); keep the key as the doc says. Effort: S. Risk of the fix: low.
- Confidence: high; wrong-approval likelihood is low (needs a click inside 400 ms), hence Low.

### UX-11 · MCP view states and dialog
- Severity: Low
- Status: Partly fixed in #162
- Summary: Load errors are now shown with a retry; the remove confirmation and dialog behaviour are still open.

### UX-12 · Sheets close on a scrim click, contradicting SYSTEM-DESIGN §2
- Status: Fixed in #169
- Team / role: Design / Interaction
- Severity: Low
- Type: UX
- Evidence: `components/Sheet.tsx:25-26` "Its close control, Esc and a click on the scrim all close it", `:51` `<div className="sheet-scrim" {...backdropClose(...)}>`, `lib/backdrop-close.ts` (only a click that starts and ends on the scrim); `docs/SYSTEM-DESIGN.md:38-39` "is never dismissed by clicking the scrim". 26 `<Sheet>` usages (credentials, groups, handover, report...).
- Scenario: typing a password or notes in `CredentialsSheet`, a click outside discards it. The drag guard softens but does not remove this.
- Proposed fix: decide which is right (see Questions); either remove the scrim handler or update §2 and have sheets with dirty state guard `onClose`. Effort: S. Risk of the fix: low.
- Confidence: high.

### Role 3: Accessibility

### UX-15 · Contrast: `--text-2` and the light-theme state colours fail AA in the default palette
- Status: Fixed in #159
- Team / role: Design / Accessibility
- Severity: Medium
- Type: accessibility
- Evidence: values from `global.css:7-70`, computed ratios (text on bg-0 / bg-1 / bg-2 / bg-3):
  - Default dark: `--text-2` 4.13 / 3.83 / 3.49 / 3.05 (fail 4.5 on every surface, including the 11 px eyebrow, 11.5 px `.help`, placeholders `shared.css:154`, `.divider-caption`, inactive segmented tabs `shared.css:368`); `--text-1` 8.33 / 7.73 / 7.04 / 6.15 and `--text-0` 15.8 pass; `--error` 5.53 / 5.13 / 4.67 / 4.08 (fails on bg-3); `--accent` text 6.22 / 5.77 / 5.26 / 4.59; `bg-0` on `--accent` fill 6.22, white on accent 2.98.
  - Default light: `--text-2` 3.41 / 3.20 / 2.98 / 2.74; `--accent` as text 4.01 / 3.77 / 3.51 / 3.22 (links, active nav label); `--success` 3.15 / 2.96 / 2.76 / 2.54 and 2.80 on its 6% chip wash; `--warn` 3.80 / 3.57 / 3.32 / 3.06 (3.34 on wash); `--error` 4.44 / 4.17 / 3.89 / 3.57 (3.85 on wash); `bg-0` on `--accent` fill (`.btn-primary`, `shared.css:96`) 4.01 for 13 px/650 text; `--text-1` 6.56 / 6.16 / 5.74 / 5.27 pass.
  - Other palettes: graphite-indigo dark `--text-2` 4.15/3.85, light 3.06/2.87 (primary button 5.42 pass); charcoal-amber dark `--text-2` 4.04/3.75, light primary button text 2.85 and accent text 2.68. Over all 31 palettes, `--text-2` on bg-0 ranges 3.18-5.07 dark (only catppuccin 5.07 passes) and 3.00-4.74 light (only everforest 4.74 passes). Primary button text (`bg-0` on `--accent`) fails 4.5 in 22 of 31 light palettes (e.g. harbor 2.66, ocean-cyan 2.94, solar-dune 3.01, slate-teal 3.14, charcoal-amber 2.85) and in 5 of 31 dark ones (xcode 3.77, proof 3.83, solarized 4.08, linear 4.10, vercel 4.35). Light `--success/--warn` text fails in every palette (2.73-3.29 / 3.29-3.96) because the state colours are not overridden per palette.
  - Separators and focus: `--border` vs bg-0 1.34 dark / 1.28 light; `--border-light` vs bg-1 1.73 dark / 1.45 light (non-text 3:1 not met for input outlines, toggle track `shared.css:274`, segmented frame); the off-state toggle thumb `--text-2` on `--bg-3` is 3.05 dark / 2.74 light.
- Scenario: small grey helper text, eyebrows and placeholders are the main carrier of explanations in Settings, Home and the ops column; in light theme the "ok"/"warn" chips, the "Ran / waiting" counts and the primary button are below AA, so state colours are hard to read in bright rooms. Visible in a capture (not published) (grey helper text) and a capture (not published) (white-ish label on the rust "Add item").
- Proposed fix: darken light `--text-2` to about `#6f695f` (4.5 on bg-1), light `--success`/`--warn` to about `#2c7a4b` / `#8a5c00`, give each palette a computed button-text colour (pick `#fff` or `#141312` by ratio) instead of `--bg-0`; lift dark `--text-2` to about `#8a847b`. A test in `palettes.test.ts` can assert the ratios. Effort: M. Risk of the fix: medium (visual identity shifts, 31 palettes).
- Confidence: high on numbers (script), medium on which sizes count as "large text": none of the affected texts is >=18.66 px bold.

### UX-16 · Chat rows in the sidebar cannot be reached or used from the keyboard; status is colour and a hover title only
- Status: Fixed in #166
- Team / role: Design / Accessibility
- Severity: Medium
- Type: accessibility
- Evidence: `components/Sidebar.tsx:648-651` `<div key={s.id} className={`session-row ...`} onClick={() => onSelectSession(s.id)}` with `draggable`, no `role`, `tabIndex` or `onKeyDown` (grep `role=|tabIndex` in the file hits only lines 755, 793, 972-973, which are the account listbox and the group header); rename and delete buttons render only when `hoveredId === s.id` (`:688`); status dot `:668` `<span className={`session-dot ${status}`} title={statusTitle} />` (title only), unread dot `aria-hidden` (`:687`). Rename by double-click only (`:669-671`).
- Scenario: keyboard or screen-reader user: the chat list, the app's main navigation, is not in the tab order; "needs approval" and "running" are conveyed by dot colour only. Mouse-free switching is possible only through the palette (Ctrl+K) or Ctrl+1..3 on open panes.
- Proposed fix: make the row a `<button>`/`role="option"` with arrow-key roving focus, Enter opens, F2 renames, Delete asks; add visually-hidden status text. Effort: M. Risk of the fix: low-medium (drag and double-click handlers must survive).
- Confidence: high (code); not tested with a screen reader.

### UX-17 · Focus indicators are missing or near-invisible on the main list surfaces and all text inputs
- Status: Fixed in #159
- Team / role: Design / Accessibility
- Severity: Medium
- Type: accessibility
- Evidence: `styles/shared.css:142-155` `.text-input { outline: none } .text-input:focus { border-color: var(--border-light); }` (1.73:1 on bg-1 dark, 1.45 light); `views/HomeView.css:118-119` `.home-row:hover, .home-row:focus-visible { background: var(--bg-2); outline: none; }` (bg-2 vs bg-0 is 1.1:1, and focus looks identical to hover); `views/ProjectsView.css:75-80,155-159,297-301` `.pv-hit/.pv-proj/.pv-sess { outline: none }` with `:focus-visible { box-shadow: inset 0 0 0 1px var(--border-light) }`; `views/views.css:169` `.server-tab:focus-visible { outline: none; border-color: var(--border-light) }`; `components/Chat.css:52`, `PlannerView.css:195,400`, `Sidebar.css:388`, `CompanionView.css:188,209,379`. 32 `outline: none|0` rules in total; 72 `:focus-visible` rules. The toggle (`shared.css:299-302`) is the good example: `outline: 2px solid var(--accent); outline-offset: 2px`. There is no global `:focus-visible` fallback in `global.css`.
- Scenario: Tab through Home or Projects, or into any input: the user cannot tell where focus is (WCAG 2.4.7 / 1.4.11).
- Proposed fix: one global `:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px }` in `global.css`, inputs keep `outline:none` only if they set a 2 px `--accent` border/ring on focus; remove the per-component `outline: none` on rows. Effort: S. Risk of the fix: low.
- Confidence: high on the CSS; not run with a real Tab walk.

### UX-18 · Clickable elements without keyboard support
- Severity: Low
- Status: Partly fixed in #166
- Summary: The chat list is now keyboard-accessible; a few other clickable elements are not yet.

### UX-19 · Landmarks and live regions
- Severity: Low
- Status: Open
- Summary: Navigation landmarks and live regions for attention signals are still to be added.

### UX-20 · Screen-reader mode of terminals
- Severity: Low
- Status: Open
- Summary: Terminals do not yet enable a screen-reader mode.

### Role 4: Copy and i18n

### UX-23 · Terminology drifts between files and inside one screen
- Status: Fixed in #167
- Team / role: Design / Copy and i18n
- Severity: Low
- Type: UX
- Evidence: the same area is "Servers" (rail, `sidebar.nav.servers`), "Remote & WSL" (tab and page title), "targets" ("Filter targets", "No targets yet.", a capture (not published)), "SSH hosts" ("No SSH hosts saved yet", a capture (not published)) and "Interventions" (page) under an "Operations" tab (captures are not published), shortened to "Ops" in Settings (captures are not published). pt-PT: a capture (not published) says "Ainda não há anfitriões SSH guardados" and, under it, the button "Adicionar um servidor SSH"; a capture (not published) "Adicionar anfitrião SSH" and "destinos". Dictionary counts in pt-PT: "anfitri-" 64 strings, "servidor" 122, "destino" 13, "host" (English) 53. "Intervenç-" 78, "operaç-" 7, "Ops" 20. Chat vs "conversa": "chat" 54, "conversa" 68. SYSTEM-DESIGN §8 asks for the host's name rather than a raw identifier; the MCP empty state shows `~/.claude.json` and Projects shows the model id `sonnet-5-5` (captures are not published).
- Scenario: a new colleague cannot tell whether "Operations", "Interventions" and "Ops" are one thing; "anfitrião" and "servidor" are used for one object within a screen.
- Proposed fix: a short glossary in `docs/` and a sweep: pick Servers, Interventions (tab renamed from Operations), and either anfitrião or servidor; "Ops" in Settings becomes "Interventions". Effort: M. Risk of the fix: low, but touches 2 dictionaries and tests with fixed strings.
- Confidence: high on the strings; the choice is the maintainer's (see Questions).

## Checked and found sound

- i18n typing forces parity: `src/shared/i18n/pt-PT/index.ts:1-8,30` (`Record<MessageKey, string>` and per-file `Record<keyof typeof en, string>`); script confirms 3101 keys on both sides, 0 missing, 0 extra, 0 empty, 0 placeholder mismatches.
- pt-PT register: no Brazilian forms found (`você`, `tela`, `arquivo`, `usuário`, `salvar`, `deletar`, `senha`: 0 hits; `ficheiro` 63, `palavra-passe` 30, `utilizador` 4, `ecrã` seen in captures); the 6 "formal-looking" verbs are all in "tu" form (`settings.ts` "confirmas cada um"); "tu" is consistent in a capture (not published) ("te avisa", "no teu").
- Hard-coded user-facing strings are rare: 10 literal attribute strings, 2 JSX text nodes, 5 `throw new Error('...')` in main; the whole renderer goes through `t()`.
- Date and time follow the UI locale in about 30 sites (`UsageView.tsx:44-71`, `HomeView.tsx:183-205`, `SftpBrowser.tsx:55`, `companion/format.ts:29-44`).
- Every icon-only `<button>` (66 found by script) has an `aria-label`; `NavRail` items have visible text; Sheet and 13 dialogs use `useModalA11y` with focus trap and restore (`hooks/useModalA11y.ts:28-72`); `ApprovalModal`, `SecretPrompt`, `ShortcutsModal` carry `role="dialog" aria-modal`.
- Live regions: about 70 `role="alert"|"status"` and `aria-live` sites, including the assistant's streamed caption (`AssistantView.tsx:289`, `AssistantCaption.tsx:28`).
- No undefined custom properties (one false positive, `--select-h` is set inline per use, `shared.css:162`); `--radius-lg` has zero uses; palettes cover `--bg-0..3`, borders, text, accent for 31 palettes x 2 themes; no red fills (`.btn-primary.danger`, `.btn-ghost.danger` are outline/text, `shared.css:114-134`); the single `box-shadow` literals are all shadows.
- Destructive flows with confirmation: server delete, SFTP/local delete, container actions, account and label removal, sprint delete, assistant forget (confirm-ish matches 4-37 per file, `RemoteView.tsx`, `SftpBrowser.tsx`, `ContainersPanel.tsx`, `AccountsModal.tsx`, `SprintBoard.tsx`, `AssistantSettings.tsx`).
- Detail columns slide and close (`.slide-col`, reduced-motion at `shared.css:444`); `useArmedAfter` is correct where used (`ActivityColumn.tsx:715`, `Toast.tsx:80`).
- Sprint board cards are keyboard operable (`SprintBoard.tsx:1028-1029`); zoom is applied through `setZoom` so UI size scales all text (`App.tsx:169`).
- Terminal chrome is deliberately always dark (`terminal-theme.ts:3-17`), consistent in both themes (captures are not published).

## Area score

_Scores are as given at the reviewed commit; the weaknesses named here have since been fixed unless the findings above say otherwise._

- Visual system: 4/5. Tokens, 31 palettes and the shape/colour rules are applied with discipline; drift is in the newer assistant/overlay surfaces and in the type scale.
- Interaction: 3.5/5. Confirmations and arming are strong in the ops flows; gaps are the sidebar delete, spinners that never end, global chords that shadow terminal keys (UX-07, UX-08).
- Accessibility: 3/5. Labels, live regions and dialog focus are good; contrast of `--text-2`/light state colours, weak focus rings and the non-focusable chat list are real blockers on the main flow (UX-15 to UX-17).
- Copy and i18n: 4/5. Typed parity, no Brazilian forms, almost no hard-coded text; terminology and number formats are the debt (UX-23).

## Opportunities

1. **Contrast and focus pass as one change (value: AA on both themes for a tool used all day, effort M, depends on a decision on light `--text-2`/state tokens).** Add a ratio test over all palettes in `palettes.test.ts`, a per-palette button-text token, one global `:focus-visible`. Fixes UX-15 and UX-17 together.
2. **Keyboard-complete chat list (effort M, depends on UX-16 design).** Arrow navigation, Enter, F2 rename, Delete with confirm; also helps the "needs you" flow for the systems team because waiting chats get a text status.
3. **One approval-surface primitive (effort M).** A `useApprovalGuard` that arms buttons and keys, ignores `e.repeat`, and standardises Enter vs Ctrl+Enter across ApprovalModal, PlanReviewSheet, Toast, ActivityColumn, assistant cards. Removes seven hand-rolled timers (UX-10).
4. **A glossary plus lint on dictionaries (effort S).** A test that fails when pt-PT uses both "anfitrião" and "servidor" or an English loan word outside an allow-list; keeps UX-23 from returning.

## Questions for the maintainer

Answered on 2026-12-04; the decisions are in section 6 of `docs/REVIEW_2026-12.md`.
