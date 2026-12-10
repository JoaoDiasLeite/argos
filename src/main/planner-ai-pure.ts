/**
 * The prompts of the Planner's AI actions (`planner:assist`) and of the standup draft
 * (`standup:generate`), and the lenient JSON read of what the model answers. No electron:
 * the handlers that run them stay in index.ts.
 */
import type { WeekPlan } from './planner'

export type PlannerAssistMode = 'review' | 'draft' | 'reflect' | 'rebalance' | 'import'

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

function serializeWeek(week: WeekPlan): string {
  const lines: string[] = []
  lines.push(`Week of ${week.weekStart} (Monday).`)
  if (week.intention?.trim()) lines.push(`Intention for the week: ${week.intention.trim()}`)
  lines.push('')
  lines.push('Weekly priorities:')
  if (week.priorities.length === 0) lines.push('  (none set)')
  for (const p of week.priorities) lines.push(`  - [${p.id}] ${p.title}`)
  lines.push('')
  for (let d = 0; d < 7; d++) {
    const dayTasks = week.tasks.filter((t) => t.day === d)
    lines.push(`${DAY_NAMES[d]}:`)
    if (dayTasks.length === 0) lines.push('  (empty)')
    for (const t of dayTasks) {
      const bits: string[] = []
      if (t.timeOfDay) bits.push(`${t.timeOfDay}${t.endTime ? `–${t.endTime}` : ''}`)
      if (t.durationMin) bits.push(`${t.durationMin}min`)
      if (t.effort) bits.push(t.effort)
      if (t.priorityId) {
        const pr = week.priorities.find((p) => p.id === t.priorityId)
        if (pr) bits.push(`priority:"${pr.title}"`)
      }
      const meta = bits.length ? ` (${bits.join(', ')})` : ''
      lines.push(`  - [${t.id}]${t.done ? ' [done]' : ''} ${t.title}${meta}`)
    }
  }
  const backlog = week.tasks.filter((t) => t.day === null)
  if (backlog.length) {
    lines.push('')
    lines.push('Unscheduled backlog:')
    for (const t of backlog) lines.push(`  - [${t.id}] ${t.title}`)
  }
  return lines.join('\n')
}

export function buildAssistPrompt(mode: PlannerAssistMode, week: WeekPlan, notes?: string): string {
  const ctx = serializeWeek(week)
  const note = notes?.trim() ? `\n\nUser's notes / goals for this request:\n${notes.trim()}` : ''
  const common =
    'You are a sharp, experienced executive planning coach. Be specific, realistic, and concise. ' +
    'Respond with ONLY a single JSON object, no markdown fences, no prose outside the JSON.'

  switch (mode) {
    case 'review':
      return `${common}

Here is the user's current weekly plan:

${ctx}${note}

Critique this plan. Return JSON of exactly this shape:
{
  "score": <integer 0-100, how well-balanced and realistic the week is>,
  "summary": "<2-3 sentence overall read of the week>",
  "warnings": ["<concrete risk, e.g. overloaded day, no buffer, missing priority>", ...],
  "suggestions": [{ "title": "<short actionable suggestion>", "detail": "<one sentence why/how>" }, ...]
}
Focus on overload, unrealistic days, missing weekly priorities, lack of deep-work blocks, and no recovery time. 3-6 warnings/suggestions max.`

    case 'draft':
      return `${common}

The user wants you to draft a balanced week from their goals.${note}

Current state (may be partial — build on it, don't discard existing tasks unless they conflict):

${ctx}

Return JSON of exactly this shape:
{
  "intention": "<one-line theme for the week>",
  "priorities": [{ "title": "<weekly priority, 2-4 total>" }, ...],
  "tasks": [{ "title": "<task>", "day": <0-6 Mon-Sun>, "effort": "light|medium|deep", "timeOfDay": "<start HH:MM or null>", "endTime": "<end HH:MM or null>", "durationMin": <minutes or null>, "priorityTitle": "<matching priority title or null>" }, ...]
}
Distribute deep work across mornings, avoid stacking everything on Monday, leave Friday afternoon and the weekend lighter, and keep each weekday realistic (no more than ~3 deep tasks/day).`

    case 'reflect':
      return `${common}

The week is ending. Here is the plan with completion status:

${ctx}${note}

Reflect on planned vs. done. Return JSON of exactly this shape:
{
  "summary": "<2-3 sentence honest reflection>",
  "wins": ["<what went well>", ...],
  "misses": ["<what slipped and a likely reason>", ...],
  "adjustments": ["<concrete change to try next week>", ...]
}`

    case 'rebalance':
      return `${common}

The user feels this week is unbalanced. Redistribute existing tasks across the week WITHOUT inventing new tasks or deleting any.

${ctx}${note}

Return JSON of exactly this shape:
{
  "summary": "<one sentence on what you rebalanced>",
  "moves": [{ "id": "<existing task id>", "day": <0-6 Mon-Sun, or null for backlog>, "reason": "<short why>" }, ...]
}
Only include tasks whose day you are changing. Spread load evenly, protect mornings for deep work, and keep the weekend light.`

    case 'import':
      return `${common}

The user has attached a screenshot/image of a calendar or weekly schedule. Read it carefully and convert it into a structured weekly plan. Map each calendar entry to the correct weekday (Monday=0 … Sunday=6). Use the event's start time as timeOfDay (24h "HH:MM") and infer durationMin from the block length when visible. Group recurring or themed entries into 2-4 weekly priorities. Ignore the image's own week-of date; map purely by weekday.${note}

Existing plan for context (you may ignore it and build fresh from the image):

${ctx}

Return JSON of exactly this shape:
{
  "intention": "<one-line theme inferred from the calendar, or empty>",
  "priorities": [{ "title": "<weekly priority, 2-4 total>" }, ...],
  "tasks": [{ "title": "<event/task as written>", "day": <0-6 Mon-Sun>, "effort": "light|medium|deep", "timeOfDay": "<start HH:MM or null>", "endTime": "<end HH:MM or null>", "durationMin": <minutes or null>, "priorityTitle": "<matching priority title or null>" }, ...]
}
Transcribe every visible event. Capture both the start (timeOfDay) and end (endTime) of each block when the calendar shows them. If a label is unreadable, use your best guess and keep it short. Do not invent events that aren't in the image.`
  }
}

export function extractJson(text: string): unknown {
  let t = text.trim()
  // Strip ```json … ``` fences if the model added them anyway.
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) t = fence[1].trim()
  // Otherwise grab the first {...} span.
  if (!t.startsWith('{')) {
    const start = t.indexOf('{')
    const end = t.lastIndexOf('}')
    if (start >= 0 && end > start) t = t.slice(start, end + 1)
  }
  return JSON.parse(t)
}

export function buildStandupPrompt(
  date: string,
  commits: { date: string; subject: string }[],
  boardSummary?: string
): string {
  const commitLines =
    commits.length > 0
      ? commits.map((c) => `  - ${c.date}: ${c.subject}`).join('\n')
      : '  (no recent commits found)'
  const board = boardSummary?.trim() ? `\n\nSprint board (supplementary context only):\n${boardSummary.trim()}` : ''
  return `You are helping a developer write their daily standup for ${date}. Their git commits are the record of what they ACTUALLY worked on — use them as the PRIMARY source. The sprint board is only extra context, and is often empty; never let an empty board be the answer.

Recent git commits (newest first, author-filtered):
${commitLines}${board}

Be concise, concrete, first person, plain past/present tense — no fluff. Derive the standup from the commits:
- "yesterday": what actually got done, summarised from the commits dated on or just before ${date} — group related commits into outcomes, don't just echo commit subjects or hashes.
- "today": infer what they'll continue from the direction of the most recent commits (and any in-progress board items). If the board has nothing in progress, infer from the commit momentum — do NOT write that the board is empty or that there are no items.
- "blockers": only if clearly evident from the commits/board, otherwise an empty string.

If there are genuinely no commits AND no board context, say so plainly in "yesterday" and leave "today"/"blockers" empty — but if there are commits, always ground the standup in them.

Respond with ONLY a single JSON object, no markdown fences, no prose outside the JSON:
{
  "yesterday": "<what got done — 1-4 short bullet-like sentences separated by newlines>",
  "today": "<what you plan to work on today>",
  "blockers": "<blockers if any are evident, otherwise an empty string>"
}`
}
