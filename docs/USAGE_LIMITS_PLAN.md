# Usage: the real limits of Claude, Codex and Antigravity

Status: design approved on 2026-12-26; the implementation plan is at the end.

Mockup: https://claude.ai/artifact/VBfMkC54Pisj9r8KRLTjCB (screen A and its states; private).

## Intent

The Usage view shows only Claude's plan limits, in a side column. The user asked for the real
usage of Codex and Antigravity too, on a more intuitive screen. Within a few seconds it should
answer: can I keep working, what runs out first, and which tool still has room?

**Goals**
- Every limit window the three tools report, side by side.
- One sentence at the top naming the limit that needs attention, if any.
- For each window: how much is used, whether it lasts until the reset, and when it resets.

**Non-goals**
- Cost or tokens for Codex and Antigravity. `agy usage` reports neither. Codex rollouts do carry
  `token_count` events, but the three on the machine checked are too few to rely on.
- System notifications for Codex and Antigravity limits. Claude's stay as they are.
- Changes to the sidebar and Home badges.

**Must not happen**
- An unknown value shown as 0 %.
- An estimate that reads like a figure from the provider.
- A disabled tool's CLI started in the background.

## Approaches

- **A, a card per tool (chosen by the user):** shows at a glance which tool is free. Takes more
  height than a list.
- **B, one list sorted by urgency:** denser, but scatters each tool's limits.

## Screen

From top to bottom:

1. **Header:** title, time of the last update, Refresh.
2. **Summary.** With a warning: the tool and account, when the limit runs out, when it resets, and
   which tools have room. Otherwise one quiet line saying no limit is close.
3. **Cards:** Claude, Codex, Antigravity, in that order. They wrap when the window is narrow. A tool
   switched off in Settings has no card.
4. **Legend** for the bar and its mark.
5. **Claude's estimated cost:** the current range control, source chips, totals, chart, tables and
   budgets, with their current behaviour. Labelled as Claude's and as an estimate.
6. **Argos, the assistant:** the current section, under the same condition as today.

**A card** has the tool's icon, name and plan, its windows, and a footer with the source and the age
of the reading. Codex and Claude cards get an account switch when there is more than one account; it
opens on the default account. Antigravity groups its windows as `agy` does: Gemini models, then
Claude and GPT models. A group with no use collapses to one line.

**A window** shows its name, the percentage used, a bar, the pace in words and the reset time. A
mark on the bar shows how much of the window's time has passed. A bar beyond the mark is being spent
faster than the window lasts.

Window names come from the reported length (5 hours, week, 30 days), never from the position
`primary` or `secondary`: on a Free plan Codex's primary window is 30 days.

## Rules

**Pace** is linear: used ÷ time elapsed. It is shown only with a known length and reset time, some
use, and at least 5 % of the window elapsed (never less than 10 minutes).

**Level**

| Level | When |
|---|---|
| Red | 90 % used or more |
| Amber | 70 % or more; or 25 % or more and, at this pace, it runs out before the reset |
| Green | otherwise |

The 25 % floor stops a short burst at the start of a window from raising a warning.

**Summary** looks at every account of every enabled tool. It picks the highest level, then the
earliest expected end, then the highest percentage. A tool "has room" when it has a current reading
and all of its default account's windows are green.

## States of a card

| State | Shows |
|---|---|
| Reading | The card with a placeholder; the other cards do not wait for it |
| Not installed | That the CLI was not found |
| Not signed in | One sentence and a sign-in button that uses the existing provider sign-in |
| Failed, with an earlier reading | The earlier values and their age |
| Failed, with none | That the limits could not be read, and Refresh |
| Signed in, no windows | That the tool reported no limits for this account |

`agy` does not tell signed out from offline. When its status is unclear, the text says that it is not
signed in or could not be reached. The mockup's wording is firmer than this and is not to be copied.

## Data

- **Shared shape.** The three readings become one: provider, account, plan, status, time read, and
  windows with id, optional group, length, percentage and reset time.
- **Claude:** `plan-usage.ts` is unchanged; its report is adapted.
- **Codex:** `codex-usage.ts` keeps both `primary` and `secondary`, and reports why a reading failed
  in place of dropping the account. The badge still uses `primary`.
- **Antigravity:** `getAgyStatus` already holds all four windows; they are passed to the renderer.
  The badge still uses the Gemini five-hour window.
- The existing `codex-usage:get` and `agy-usage:get` channels keep their shape. A new channel serves
  the full reading from the same cache, so opening Usage starts no second process.
- The five-minute cache stays. Refresh forces all three readings.

## Constraints

- Mapping, pace, level and summary live in pure files with tests beside them.
- Every string exists in `en` and `pt-PT`.
- Only existing colour tokens, so every palette and both themes work. Level is also said in words.
- No new dependencies. No account e-mail or token is logged.
- Own branch from `main`. `.agents/` and `AGENTS.md` are never staged.

## Verification

- Unit tests: Codex with one window, two windows and an error; Antigravity groups; the 5-hour, week
  and 30-day pace; each level boundary; the choice of summary.
- `npm run typecheck`, the test suite and the build.
- `visual-check` screenshots in dark, light and a narrow window.
- A live reading compared with `agy usage --json` and Codex's `account/rateLimits/read`.

## Decided here, not by the user

- The history keeps its account filter, moved into the cost section and starting on All. The switch
  in the Claude card changes only that card, so looking at one account's limits does not silently
  change the cost shown below.
- The amber rule and its 25 % floor.
- The order of the cards is fixed, so a tool is always found in the same place.

---

# Usage limits: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the Usage view shows every real limit window of Claude, Codex and Antigravity, and says which runs out first.

**Architecture:** main turns the Codex and Antigravity readings into one shared `ToolLimits` shape, served by one new channel. The renderer adapts Claude's existing report to that shape; pure functions work out pace, level and summary, and a new component draws the cards above the cost history.

**Tech stack:** Electron, React, TypeScript, vitest. No new dependencies.

**Spec:** the design above.

## Global constraints

- Branch `feat/usage-limits`, created from `origin/main`. Commit with `git commit -s`, Conventional Commits, no AI attribution. Do not push. Never stage `.agents/` or `AGENTS.md`.
- Pure files import neither `fs` nor `electron`; their tests sit beside them.
- Every string exists in `src/shared/i18n/en/usage.ts` and `src/shared/i18n/pt-PT/usage.ts`.
- Colours only from existing tokens. An unknown value is never shown as 0 %.
- `codexUsage` and `agyUsage` keep their return shape: the badges must not change.

## Review focus

1. **A reading kept past its reset** (app left open overnight): the old percentage must not raise a warning or count as room. Tested in task 3.
2. **A limit already at 100 %:** says it is used up, not that it "runs out" now. Tested in task 3.
3. **No tool could be read:** the summary says so, not "no limit is close". Tested in task 3.
4. **One Codex account fails, another works:** both stay listed, each with its own state. Tested in task 1.
5. **Codex sends `secondary: null`, or a window with no length or reset:** the window shows without a mark or pace. Tested in tasks 1 and 3.

## Task 1: read every Codex window

**Files:** modify `src/shared/ipc-contract.ts`, `src/main/codex-usage.ts`; create `src/main/codex-usage-pure.ts`, `src/main/codex-usage-pure.test.ts`; add this document.

**Produces**, in `ipc-contract.ts`:

```ts
export interface LimitWindow {
  id: string
  /** The provider's own group name (Antigravity's "Gemini Models"). */
  group?: string
  /** The provider's own label, for a window that length alone does not name (Claude's Opus week). */
  label?: string
  minutes?: number
  utilization: number
  resetsAt?: string
}
/** 'unclear': agy cannot tell signed out from offline. */
export type LimitState = 'ok' | 'not-installed' | 'signed-out' | 'unclear' | 'rate-limited' | 'failed'
export interface ToolLimits {
  provider: ProviderId
  accountId: string
  accountName: string
  isDefault: boolean
  plan?: string
  state: LimitState
  /** When `windows` were read; null when they never were. */
  readAt: number | null
  windows: LimitWindow[]
}
```

and, in `codex-usage-pure.ts`:

```ts
export type CodexReading =
  | { state: 'ok'; plan?: string; windows: LimitWindow[] }
  | { state: 'not-installed' | 'signed-out' | 'failed' }
export function codexReadingFrom(msg: { result?: unknown; error?: unknown }): CodexReading
export function codexBadge(r: CodexReading): CodexAccountUsage | null
export function keepLastGood(previous: ToolLimits | undefined, next: ToolLimits): ToolLimits
```

- [ ] Write failing tests:
  - Free plan, `primary {usedPercent: 0, windowDurationMins: 43200, resetsAt: 1800381077}`, `secondary: null`: one window, id `primary`, 43200 minutes, `resetsAt` `2027-01-19T…` as ISO.
  - Two windows (300 and 10080 minutes): both returned, `primary` first.
  - A window with no `resetsAt` or `windowDurationMins`: kept, those fields absent. One with no numeric `usedPercent`: dropped.
  - `{error: {code: -32600, message: 'codex account authentication required to read rate limits'}}`: `signed-out`. Any other error: `failed`.
  - `codexBadge` returns the primary window in today's shape, and null for every state but `ok`.
  - `keepLastGood`: after `failed`, returns the earlier windows and `readAt` with state `failed`; after `signed-out` or `not-installed`, no windows; a different account's reading is untouched.
- [ ] Run `npx vitest run src/main/codex-usage-pure.test.ts`; expect failure, module missing.
- [ ] Implement the pure file. Make `readCodexRateLimits` return `CodexReading`: `ENOENT` is `not-installed`, a timeout or early exit is `failed`.
- [ ] Add `getCodexLimits(force = false): Promise<ToolLimits[]>` with the account names and default from `getProviderAccounts('codex')` and its group's default id. It owns the cache. Concurrent calls share one run. An account is cached for 5 minutes when `ok`, otherwise for 10 seconds. `getCodexAccountsUsage` is derived from it. Disabled returns `[]` and starts nothing.
- [ ] Run the test again, then `npm run typecheck`; expect both to pass.
- [ ] Commit `feat(usage): read every codex limit window`, with this document.

## Task 2: pass on every Antigravity window

**Files:** modify `src/main/agy-usage-pure.ts` and its test, `src/main/agy-usage.ts`, `src/main/app-ipc.ts`, `src/preload/index.ts`, `src/shared/ipc-contract.ts`.

**Consumes:** `ToolLimits`, `getCodexLimits`.
**Produces:** `agyLimits(status: AgyStatus, readAt: number | null): ToolLimits`, `getAgyLimits(force?): Promise<ToolLimits[]>`, and `window.electronAPI.toolLimits(provider: 'codex' | 'gemini', force?: boolean): Promise<ToolLimits[]>` on channel `limits:get`.

- [ ] Write failing tests for `agyLimits`: four windows keep their ids, groups and minutes (300, 10080); not installed gives `not-installed`; installed but not signed in gives `unclear`; stale with windows gives `failed` with those windows and the earlier `readAt`; a clean run with no windows gives `ok` and an empty list.
- [ ] Run `npx vitest run src/main/agy-usage-pure.test.ts`; expect failure.
- [ ] Implement. `agy-usage.ts` remembers when windows were last read, from the same cache as the badge. Register the channel and its preload method.
- [ ] Run the test and `npm run typecheck`; expect both to pass.
- [ ] Commit `feat(usage): expose the antigravity limit windows`.

## Task 3: pace, level and summary

**Files:** create `src/renderer/src/lib/limits-pure.ts`, `src/renderer/src/lib/limits-pure.test.ts`.

**Consumes:** `ToolLimits`, `LimitWindow`, `PlanUsageReport`.
**Produces:**

```ts
export type Level = 'ok' | 'warn' | 'err'
export type Pace = { lasts: true } | { lasts: false; endsAt: number }
export function claudeLimits(report: PlanUsageReport): ToolLimits[]
export function hasReset(w: LimitWindow, now: number): boolean
/** 0 to 100, for the mark; null without a length and a coming reset. */
export function elapsedPct(w: LimitWindow, now: number): number | null
export function paceOf(w: LimitWindow, now: number): Pace | null
export function levelOf(w: LimitWindow, now: number): Level
export type Summary =
  | { kind: 'alert'; level: 'warn' | 'err'; tool: ToolLimits; window: LimitWindow; endsAt: number | null; room: ProviderId[] }
  | { kind: 'calm' }
  | { kind: 'unknown' }
export function summarize(tools: ToolLimits[], now: number): Summary
```

- [ ] Write failing tests, with `now` at 2026-12-26 16:20:
  - 300 minutes, 62 %, resets 19:40: `elapsedPct` 33 (rounded), ends at 17:21, `warn`.
  - 300 minutes, 18 %, resets 18:05: lasts, `ok`.
  - 10080 minutes, 41 %, resets 2026-12-29 09:00: lasts. 43200 minutes, 50 %, 10 days elapsed: ends after 10 more days, `warn`.
  - Levels: 69 and lasting `ok`; 70 `warn`; 89 `warn`; 90 `err`; 24 running out early `ok`; 25 running out early `warn`.
  - Pace is null at 0 %, at 100 %, under 5 % elapsed, under 10 minutes elapsed, and without a length or reset.
  - A window whose reset has passed: `hasReset` true, no mark, no pace, `ok`, never in an alert, and its tool not in `room`.
  - `summarize`: `err` beats an earlier-ending `warn`; between equals the earlier end wins, then the higher percentage; 100 % gives `endsAt` null; an amber non-default account raises the alert; `room` needs state `ok`, at least one window and all of the default account's windows green; with no windows anywhere, `unknown`.
  - `claudeLimits`: `five_hour` is 300 minutes and `seven_day*` 10080; `no-credentials` and `unauthorized` give `signed-out`, `rate-limited` stays, `error` gives `failed`; plan reads `Max 5x`; the `primary` account is the default; accounts with no login and no windows are left out when another account has one.
- [ ] Run `npx vitest run src/renderer/src/lib/limits-pure.test.ts`; expect failure.
- [ ] Implement, moving `planName` out of `UsageView.tsx`.
- [ ] Run the test; expect it to pass. Commit `feat(usage): work out pace and urgency across tools`.

## Task 4: the cards and the new layout

**Files:** create `src/renderer/src/components/ProviderIcon.tsx` (moved from `Sidebar.tsx`), `src/renderer/src/hooks/useToolLimits.ts`, `src/renderer/src/views/UsageLimits.tsx`; modify `Sidebar.tsx`, `UsageView.tsx`, `UsageView.css`, both `usage.ts` string files.

**Consumes:** everything task 3 produces, `toolLimits`, `ccPlanUsage`, `onPlanUsage`, `providerAccountsLogin`, `accountsLogin`, `useEnabledProviders`.
**Produces:** `useToolLimits(): { tools: Partial<Record<ProviderId, ToolLimits[]>>; refresh(): Promise<void> }`, where a missing key means still loading; and `<UsageLimits tools={…} onRefresh={…} />`.

- [ ] Hook: each provider loads on its own and only while enabled. A rejected read gives a `failed` entry, so no card loads forever. An answer that arrives after its provider was switched off is dropped. Recompute the time-dependent text every minute.
- [ ] Component: summary, cards, legend, as in the Screen, Rules and States sections. Bars carry `role="progressbar"` with their value and name. The sign-in button on Claude uses `accountsLogin`, on the others `providerAccountsLogin`; when the result has `launched: false`, show its `command` to copy.
- [ ] Wording that the spec fixes:

| | en | pt-PT |
|---|---|---|
| Unclear | Antigravity is not signed in, or could not be reached. | O Antigravity não tem sessão iniciada ou não foi possível contactá-lo. |
| Calm | No limit is close. | Nenhum limite está perto do fim. |
| Unknown | No limits could be read. | Não foi possível ler nenhum limite. |
| Used up | used up | esgotado |
| Reset passed | already reset; refresh | já reiniciou; atualiza |
| Legend mark | where a steady pace would be; past the mark, it runs out before the reset | onde estarias a um ritmo constante; se a barra passar o traço, o limite acaba antes de reiniciar |

- [ ] View: `UsageLimits` renders before the history has loaded, and also when there is no Claude history. Below it come the cost section, budgets and Argos section. The account filter moves into the cost section, starting on All. Refresh forces the history and all three readings. Remove the side column, "Other accounts", and the styles and strings nothing uses any more.
- [ ] Run `npm run typecheck`, `npm test` and `npm run build`; expect all to pass.
- [ ] Use the `visual-check` skill on `usage`: dark, light, and the narrowest window the app allows. Compare with the mockup; check no text is cut.
- [ ] Compare the cards with `agy usage --json` and `account/rateLimits/read` run at the same time.
- [ ] Commit `feat(usage): show claude, codex and antigravity limits side by side`.

## Task 5: changelog

`main` has no version in progress: 3.18.1 is released.

- [ ] If `main` has an entry tagged `new` by then, add the item there and in `changelog-pt.ts`. If not, stop and ask the user before opening a version, since that is its own pull request.
- [ ] Run `npm test`; expect the changelog translation test to pass. Commit `docs(changelog): note the usage limits screen`.
- [ ] Show `git log --oneline` for the branch.

## Found on the way, not part of this branch

`checkCodexStatus` (`src/main/agent-clis.ts:123`) tests for `logged in`, which also matches the CLI's `Not logged in`, so a signed-out Codex account shows as signed in. It deserves its own `fix/` branch.
