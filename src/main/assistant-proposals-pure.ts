// Argos, the assistant (labs), proposes; it never acts (docs/ASSISTANT_PLAN.md, rules 1, 2
// and 4). A proposal tool returns nothing but whether it was taken; main validates what the
// model asked for against the snapshot that question used, keeps the resolved intent, and
// hands the view a card: a sentence built from the app's own state and one button. Nothing
// runs until the user clicks it, and then the view runs the same thing the app's own
// control runs. Pure: the catalogue, the tools' shapes, the validation, the labels, the
// cards' lifetime and the audit lines, so each can be tested without electron.
//
// What holds the rules here:
// - The catalogue is closed (PROPOSAL_KINDS, PROPOSAL_TOOLS). There is no kind and no tool
//   for an approval, a plan or an operator request: those are answered by a click on the
//   thing itself, never through Argos (rule 1).
// - A tool takes a position in one of the snapshot's lists or a fixed enum, never free
//   text, an id, a path or a date (rule 4). Main resolves the position against the refs of
//   that question's snapshot, so a proposal can only ever reach what the snapshot showed.
// - A card's words are main's: the name of the chat, the intervention or the project as
//   the snapshot read it from the app, or a section or view id the renderer translates.
//   Nothing the model wrote reaches a card (rule 2).

import { z } from 'zod'
import { SETTINGS_SECTIONS, type SettingsSectionId } from '../shared/settings-section-ids'
import { ASSISTANT_SERVER, ASSISTANT_TOOL_IDS, weekStartOf, type AskedLookups } from './assistant-tools-pure'
import type { AssistantSnapshot, SnapshotRefs } from './assistant-pure'
import type { OpsAuditEvent } from './ops-types'
import { draftDue, todoDraftFromQuestion } from './assistant-todo-pure'
import { draftDay, plannerDraftFromQuestion } from './assistant-planner-pure'
import { chatDraftFromQuestion } from './assistant-chat-pure'
import { cleanChatPrompt } from '../shared/assistant-chat'
import { PLANNER_DAY_CHOICES, cleanPlannerTitle, isPlannerDayChoice, type PlannerDayChoice } from '../shared/assistant-planner'
import {
  TODO_DUE_CHOICES,
  TODO_REMIND_OFFSETS,
  cleanTodoTitle,
  isTodoDueChoice,
  isTodoRemindOffset,
  type TodoDueChoice,
  type TodoRemindOffset
} from '../shared/assistant-todo'

// ─── The catalogue ──────────────────────────────────────────────────────────

/**
 * Every kind of thing Argos may propose. Closed: a new kind is a decision, held by a test.
 * Step 1 of the roadmap's catalogue (go somewhere), step 2 (the Companion's todos: add
 * one, mark one done, remind about one), step 3 (the Planner: add a task to this week's
 * plan, move a sprint item to another sprint), step 4 (the chats: start one in a project
 * with a first prompt, stop one that is doing something) and step 5 (a diagnosis: the
 * intervention start screen opened on a server, in its read-only mode, where the user
 * presses Start). None will ever answer a gate: no kind writes into a chat that exists, so
 * a chat waiting on an approval can be stopped, never answered; and none starts an
 * intervention, names a runbook or answers anything an intervention asks.
 */
export const PROPOSAL_KINDS = [
  'open-chat',
  'open-intervention',
  'open-project',
  'open-settings',
  'open-view',
  'todo-add',
  'todo-done',
  'todo-remind',
  'planner-task',
  'sprint-move',
  'chat-start',
  'chat-stop',
  'diagnosis-open'
] as const
export type ProposalKind = (typeof PROPOSAL_KINDS)[number]

/** The places a proposal may open by name. The renderer maps each to its own view (and tab). */
export const ASSISTANT_VIEW_TARGETS = ['servers', 'planner', 'companion', 'usage', 'sprints'] as const
export type AssistantViewTarget = (typeof ASSISTANT_VIEW_TARGETS)[number]

/** What the user confirms. Leaves main only through assistant:proposal-confirm, once. */
export type ProposalIntent =
  | { kind: 'open-chat'; chatId: string }
  | { kind: 'open-intervention'; runId: string }
  | { kind: 'open-project'; projectPath: string }
  | { kind: 'open-settings'; section: SettingsSectionId }
  | { kind: 'open-view'; view: AssistantViewTarget }
  /** `title` is the user's: from their question, then from their edit on the card. */
  | { kind: 'todo-add'; title: string; due: TodoDueChoice }
  | { kind: 'todo-done'; todoId: string }
  | { kind: 'todo-remind'; todoId: string; offset: TodoRemindOffset }
  /** `title` is the user's, as for a todo; `weekStart` is the week main's clock was in when
   *  it was proposed (the week the card names as "this week"). */
  | { kind: 'planner-task'; title: string; day: PlannerDayChoice; weekStart: string }
  | { kind: 'sprint-move'; fromSprintId: string; itemId: string; toSprintId: string }
  /** A new chat in `projectPath`, on the app's default CLI and account, handed `prompt` as
   *  its first message. `prompt` is the user's, as a todo's title is. Never a chat that
   *  exists: no kind puts words into one. */
  | { kind: 'chat-start'; projectPath: string; prompt: string }
  /** The chat's terminal closed, as its own "Close terminal" button closes it. */
  | { kind: 'chat-stop'; chatId: string }
  /** The intervention start screen (Servers > Interventions) opened with this stored host
   *  chosen, in its read-only diagnosis mode. Nothing starts: the user presses Start there.
   *  No runbook, mode or task rides along: the screen's own default (the built-in
   *  read-only runbook) is what it shows. */
  | { kind: 'diagnosis-open'; hostId: string }

/** The intents the view runs itself (it goes somewhere); main hands these back on a click. */
export type NavigationIntent = Extract<ProposalIntent, { kind: `open-${string}` }>
export const isNavigationIntent = (i: ProposalIntent): i is NavigationIntent => i.kind.startsWith('open-')

/** The intents main runs itself, through the Companion's own store paths, on a click. */
export type CompanionIntent = Extract<ProposalIntent, { kind: `todo-${string}` }>

export const isCompanionIntent = (i: ProposalIntent): i is CompanionIntent =>
  i.kind === 'todo-add' || i.kind === 'todo-done' || i.kind === 'todo-remind'

/** The intents main runs itself, through the Planner's and the sprint board's own paths, on a click. */
export type PlannerIntent = Extract<ProposalIntent, { kind: 'planner-task' | 'sprint-move' }>

export const isPlannerIntent = (i: ProposalIntent): i is PlannerIntent => i.kind === 'planner-task' || i.kind === 'sprint-move'

/** The intents the main window runs itself on a click, through the functions its own
 *  controls call (Home's start box, a chat's "Close terminal"): the chats live there. */
export type ChatIntent = Extract<ProposalIntent, { kind: `chat-${string}` }>

export const isChatIntent = (i: ProposalIntent): i is ChatIntent => i.kind === 'chat-start' || i.kind === 'chat-stop'

/** The intent the main window runs by opening its intervention start screen on a server. */
export type DiagnosisIntent = Extract<ProposalIntent, { kind: 'diagnosis-open' }>

export const isDiagnosisIntent = (i: ProposalIntent): i is DiagnosisIntent => i.kind === 'diagnosis-open'

/** What main hands the main window on a click: somewhere to go, a chat to start or stop, or
 *  the start screen of a diagnosis on a server. */
export type WindowIntent = NavigationIntent | ChatIntent | DiagnosisIntent

export const isWindowIntent = (i: ProposalIntent): i is WindowIntent => isNavigationIntent(i) || isChatIntent(i) || isDiagnosisIntent(i)

/** Whether a diagnosis card may still open at the click: its server is still stored (it
 *  may have been removed in the minutes since the card was made). */
export function diagnosisHostStillThere(hostId: string, hostIds: readonly string[]): boolean {
  return hostId !== '' && hostIds.includes(hostId)
}

/** The pty of a chat (CHAT_TERMINAL_PREFIX in assistant-pure.ts, chatTerminalId in the renderer). */
export const chatTerminalIdOf = (chatId: string): string => `chatterm_${chatId}`

/**
 * Whether a stop card may still run at the click: its chat's terminal is working, or
 * waiting on the user (an approval inside its CLI included: stopping it answers nothing).
 * The card may be minutes old; a chat that went idle or closed since has nothing to stop.
 */
export function chatStillStoppable(chatId: string, busy: readonly string[], waiting: readonly string[]): boolean {
  const id = chatTerminalIdOf(chatId)
  return busy.includes(id) || waiting.includes(id)
}

/** The proposal tools, by the name the model calls them. Closed, like the kinds. */
export const PROPOSAL_TOOLS = [
  'propose_open',
  'propose_todo_add',
  'propose_todo_done',
  'propose_todo_remind',
  'propose_planner_task',
  'propose_sprint_move',
  'propose_chat_start',
  'propose_chat_stop',
  'propose_diagnosis'
] as const
export type ProposalToolName = (typeof PROPOSAL_TOOLS)[number]

export const proposalToolId = (name: ProposalToolName): string => `mcp__${ASSISTANT_SERVER}__${name}`
export const PROPOSAL_TOOL_IDS: ReadonlySet<string> = new Set<string>(PROPOSAL_TOOLS.map(proposalToolId))

/** The short name of a proposal tool as the engine reports it, or null. */
export function proposalToolNameOf(id: string): ProposalToolName | null {
  const prefix = `mcp__${ASSISTANT_SERVER}__`
  if (!id.startsWith(prefix)) return null
  const name = id.slice(prefix.length)
  return (PROPOSAL_TOOLS as readonly string[]).includes(name) ? (name as ProposalToolName) : null
}

/**
 * The tools a run may hold, exactly: the lookups, plus the proposal tools when proposals
 * are on for that question (the pref, a Claude model, the gate). Anything else stops the
 * run at init (assistant-run.ts).
 */
export function assistantAllowedToolIds(proposals: boolean): ReadonlySet<string> {
  return proposals ? new Set<string>([...ASSISTANT_TOOL_IDS, ...PROPOSAL_TOOL_IDS]) : ASSISTANT_TOOL_IDS
}

/** What propose_open may open: one of the snapshot's lists by position, or a fixed place. */
export const OPEN_TARGETS = ['chat', 'intervention', 'project', 'settings', 'view'] as const
export type OpenTarget = (typeof OPEN_TARGETS)[number]

/** Above every list's length in a snapshot; the real bound is the list's, checked by main. */
const POSITION_MAX = 99

/**
 * Each tool's input, as the engine is told it. Only whole numbers (a position) and enums
 * (rule 4): no string a model could fill with an id, a path, a date or an instruction.
 */
export const PROPOSAL_TOOL_SHAPES = {
  propose_open: {
    target: z.enum(OPEN_TARGETS),
    n: z.number().int().min(1).max(POSITION_MAX).optional(),
    section: z.enum(SETTINGS_SECTIONS).optional(),
    view: z.enum(ASSISTANT_VIEW_TARGETS).optional()
  },
  // No title: the app takes it from the user's own question. Only when it is due.
  propose_todo_add: {
    due: z.enum(TODO_DUE_CHOICES).optional()
  },
  propose_todo_done: {
    n: z.number().int().min(1).max(POSITION_MAX)
  },
  propose_todo_remind: {
    n: z.number().int().min(1).max(POSITION_MAX),
    when: z.enum(TODO_REMIND_OFFSETS)
  },
  // No title either: the app takes it from the user's own question. Only which day.
  propose_planner_task: {
    day: z.enum(PLANNER_DAY_CHOICES).optional()
  },
  // Positions in what the sprints lookup of the same answer returned.
  propose_sprint_move: {
    sprint: z.number().int().min(1).max(POSITION_MAX),
    item: z.number().int().min(1).max(POSITION_MAX),
    to: z.number().int().min(1).max(POSITION_MAX)
  },
  // The project's "n" in STATE projects. No prompt: the app takes it from the user's own
  // question. No CLI, account or model either: the app's defaults.
  propose_chat_start: {
    project: z.number().int().min(1).max(POSITION_MAX)
  },
  // The chat's "n" in STATE chats.
  propose_chat_stop: {
    n: z.number().int().min(1).max(POSITION_MAX)
  },
  // The server's "n" in STATE servers. No runbook, mode, task or symptom: the start screen
  // opens in its read-only mode, and the user presses Start there.
  propose_diagnosis: {
    server: z.number().int().min(1).max(POSITION_MAX)
  }
} as const satisfies Record<ProposalToolName, z.ZodRawShape>

export const PROPOSAL_TOOL_DESCRIPTIONS: Record<ProposalToolName, string> = {
  propose_open:
    'Propose to open a place in the app for the user. Nothing happens unless the user confirms it with a click. ' +
    '`target`: "chat", "intervention" or "project" with `n`, that item\'s "n" in STATE (chats, interventions, projects); ' +
    '"settings" with `section`; "view" with `view`. At most two proposals per answer. Never for an approval, a plan or an operator request.',
  propose_todo_add:
    "Propose to add a todo to Companion, only when the user's own question asks to add a todo, a task or a reminder. " +
    "You give no title: the app takes it from the user's question, and the user can edit it on the card before confirming. " +
    '`due` (optional): "today", "tomorrow" or "none", only when the user said when. Nothing happens unless the user confirms it with a click.',
  propose_todo_done:
    "Propose to mark a todo as done, only when the user's own question asks to. `n`: that todo's \"n\" in STATE todos. " +
    'Nothing happens unless the user confirms it with a click.',
  propose_todo_remind:
    "Propose a reminder on a todo, only when the user's own question asks to be reminded about it. `n`: that todo's \"n\" in STATE todos; " +
    '`when`: "in_1h" (in an hour), "in_3h" (in three hours) or "tomorrow_morning". Nothing happens unless the user confirms it with a click.',
  propose_planner_task:
    "Propose to add a task to this week's plan in the Planner, only when the user's own question asks to add something to their week, their weekly plan or the Planner. " +
    "You give no title: the app takes it from the user's question, and the user can edit it on the card before confirming. " +
    '`day` (optional): "mon" to "sun" for that day of this week, or "unscheduled", only when the user said which day. Nothing happens unless the user confirms it with a click.',
  propose_sprint_move:
    "Propose to move one sprint item to another sprint, only when the user's own question asks to move it. Call the sprints lookup first in this answer: " +
    '`sprint` is the "n" of the sprint the item is in, `item` the item\'s "n" in that sprint, and `to` the "n" of the sprint to move it to, all as that lookup returned them. ' +
    'Nothing happens unless the user confirms it with a click.',
  propose_chat_start:
    "Propose to start a new chat in a project, only when the user's own question asks to start, open or begin a chat (a session, a conversation) in that project. " +
    "`project`: that project's \"n\" in STATE projects. You give no prompt: the app takes the first prompt from the user's question, shows it whole, and the user can edit it on the card before confirming. " +
    "The chat runs on the app's default CLI and account. Nothing is sent to any chat unless the user confirms it with a click.",
  propose_chat_stop:
    "Propose to stop a chat, only when the user's own question asks to stop it and its state in STATE is \"working\" or \"waiting for the user\". `n`: that chat's \"n\" in STATE chats. " +
    "It closes the chat's terminal; it never answers, approves or types anything into the chat. Nothing happens unless the user confirms it with a click.",
  propose_diagnosis:
    "Propose a read-only diagnosis of a server, only when the user's own question asks to diagnose, check, investigate or find out what is wrong with that server. " +
    '`server`: that server\'s "n" in STATE servers. The click only opens the intervention start screen on that server in its read-only diagnosis mode, ' +
    'and the user starts it there. It changes nothing on the server and starts nothing. Never for a change (restart, deploy, fix, clean up), never for an approval or an operator request, ' +
    'and never when the user only asks how a server or an intervention stands.'
}

// ─── Validation and labels ──────────────────────────────────────────────────

/** What a proposal is checked against: the snapshot that question used, and its refs. */
export interface ProposalContext {
  snapshot: Pick<AssistantSnapshot, 'chats' | 'interventions' | 'projects' | 'todos' | 'servers'>
  refs: Pick<SnapshotRefs, 'chatIds' | 'runIds' | 'projectPaths' | 'todoIds' | 'serverIds'>
  /** The user's question, as main received it: the only source of a new todo's or a new
   *  Planner task's title, and of a new chat's first prompt. Absent: none can be added. */
  question?: string
  /** What this question's lookups showed by position so far (the sprints), read when the
   *  proposal comes. Absent or without sprints: no sprint item can be moved. */
  asked?: AskedLookups
  /** The clock this question reads "this week" and "today" on. Defaults to now. */
  now?: number
}

/** The i18n key of each kind's card sentence (src/shared/i18n app.assistant.card.*). */
export const CARD_LABEL_KEYS = {
  'open-chat': 'app.assistant.card.openChat',
  'open-intervention': 'app.assistant.card.openIntervention',
  'open-project': 'app.assistant.card.openProject',
  'open-settings': 'app.assistant.card.openSettings',
  'open-view': 'app.assistant.card.openView',
  'todo-add': 'app.assistant.card.todoAdd',
  'todo-done': 'app.assistant.card.todoDone',
  'todo-remind': 'app.assistant.card.todoRemind',
  'planner-task': 'app.assistant.card.plannerTask',
  'sprint-move': 'app.assistant.card.sprintMove',
  'chat-start': 'app.assistant.card.chatStart',
  'chat-stop': 'app.assistant.card.chatStop',
  'diagnosis-open': 'app.assistant.card.diagnosis'
} as const satisfies Record<ProposalKind, string>

/**
 * A card's sentence: its key and the values it is filled with. `name` is read by main from
 * the app's state (through the snapshot); `section`, `view`, `due` and `offset` are ids the
 * renderer translates; `title` and `prompt` are the user's own question with the request
 * taken off it (assistant-todo-pure.ts, assistant-chat-pure.ts), which the card shows in a
 * field they can edit. Never the model's words.
 */
export type CardLabel =
  | {
      key: (typeof CARD_LABEL_KEYS)['open-chat' | 'open-intervention' | 'open-project' | 'todo-done' | 'chat-stop']
      params: { name: string }
    }
  | { key: (typeof CARD_LABEL_KEYS)['open-settings']; params: { section: SettingsSectionId } }
  | { key: (typeof CARD_LABEL_KEYS)['open-view']; params: { view: AssistantViewTarget } }
  | { key: (typeof CARD_LABEL_KEYS)['todo-add']; params: { title: string; due: TodoDueChoice } }
  | { key: (typeof CARD_LABEL_KEYS)['todo-remind']; params: { name: string; offset: TodoRemindOffset } }
  | { key: (typeof CARD_LABEL_KEYS)['planner-task']; params: { title: string; day: PlannerDayChoice } }
  | { key: (typeof CARD_LABEL_KEYS)['sprint-move']; params: { name: string; to: string } }
  | { key: (typeof CARD_LABEL_KEYS)['chat-start']; params: { name: string; prompt: string } }
  /** `production`: the server is marked production in the app (its red pill), read from
   *  the snapshot; the card then says so in a sentence of its own. */
  | { key: (typeof CARD_LABEL_KEYS)['diagnosis-open']; params: { name: string; production: boolean } }

export interface ResolvedProposal {
  intent: ProposalIntent
  label: CardLabel
  /** What the audit line names: the label's name, or the section or view id. */
  target: string
}

export type ResolveResult = { ok: true; proposal: ResolvedProposal } | { ok: false; error: string }

const isPosition = (v: unknown, length: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= length

const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v)

/** An intervention as its card names it: its runbook, and the servers it was about. */
function interventionName(i: AssistantSnapshot['interventions'][number]): string {
  return i.servers.length ? `${i.runbook} (${i.servers.join(', ')})` : i.runbook
}

/** Fields each target takes; any other field is refused, so an intent is never ambiguous. */
const FIELDS: Record<OpenTarget, readonly string[]> = {
  chat: ['target', 'n'],
  intervention: ['target', 'n'],
  project: ['target', 'n'],
  settings: ['target', 'section'],
  view: ['target', 'view']
}

/**
 * What a proposal tool was called with, checked again here whatever the engine checked:
 * a known tool, an object of known fields only, a target from the catalogue, and a
 * position inside the list that question's snapshot showed. The answer's `error` goes back
 * to the model, so it is fixed text.
 */
export function resolveProposal(tool: string, input: unknown, ctx: ProposalContext): ResolveResult {
  if (!isOneOf(PROPOSAL_TOOLS, tool)) return { ok: false, error: 'no such proposal' }
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return { ok: false, error: 'bad input' }
  const raw = input as Record<string, unknown>
  switch (tool) {
    case 'propose_open':
      return resolveOpen(raw, ctx)
    case 'propose_todo_add':
    case 'propose_todo_done':
    case 'propose_todo_remind':
      return resolveTodo(tool, raw, ctx)
    case 'propose_planner_task':
      return resolvePlannerTask(raw, ctx)
    case 'propose_sprint_move':
      return resolveSprintMove(raw, ctx)
    case 'propose_chat_start':
      return resolveChatStart(raw, ctx)
    case 'propose_chat_stop':
      return resolveChatStop(raw, ctx)
    case 'propose_diagnosis':
      return resolveDiagnosis(raw, ctx)
  }
}

/** The fields given: undefined counts as absent, as an engine may hand optional fields back unset. */
const givenFields = (raw: Record<string, unknown>): string[] => Object.keys(raw).filter((k) => raw[k] !== undefined)

function resolveOpen(raw: Record<string, unknown>, ctx: ProposalContext): ResolveResult {
  const target = raw.target
  if (!isOneOf(OPEN_TARGETS, target)) return { ok: false, error: 'no such target' }
  const given = givenFields(raw)
  if (given.some((k) => !FIELDS[target].includes(k))) return { ok: false, error: `wrong fields for target "${target}"` }

  const listed = (length: number): number | null => (isPosition(raw.n, length) ? raw.n : null)
  switch (target) {
    case 'chat': {
      const n = listed(Math.min(ctx.refs.chatIds.length, ctx.snapshot.chats.length))
      const chatId = n ? ctx.refs.chatIds[n - 1] : ''
      if (!n || !chatId) return { ok: false, error: 'no such chat in STATE' }
      const name = ctx.snapshot.chats[n - 1].name
      return { ok: true, proposal: { intent: { kind: 'open-chat', chatId }, label: { key: CARD_LABEL_KEYS['open-chat'], params: { name } }, target: name } }
    }
    case 'intervention': {
      const n = listed(Math.min(ctx.refs.runIds.length, ctx.snapshot.interventions.length))
      const runId = n ? ctx.refs.runIds[n - 1] : ''
      if (!n || !runId) return { ok: false, error: 'no such intervention in STATE' }
      const name = interventionName(ctx.snapshot.interventions[n - 1])
      return {
        ok: true,
        proposal: { intent: { kind: 'open-intervention', runId }, label: { key: CARD_LABEL_KEYS['open-intervention'], params: { name } }, target: name }
      }
    }
    case 'project': {
      const n = listed(Math.min(ctx.refs.projectPaths.length, ctx.snapshot.projects.length))
      const projectPath = n ? ctx.refs.projectPaths[n - 1] : ''
      if (!n || !projectPath) return { ok: false, error: 'no such project in STATE' }
      const name = ctx.snapshot.projects[n - 1].name
      return {
        ok: true,
        proposal: { intent: { kind: 'open-project', projectPath }, label: { key: CARD_LABEL_KEYS['open-project'], params: { name } }, target: name }
      }
    }
    case 'settings': {
      const section = raw.section
      if (!isOneOf(SETTINGS_SECTIONS, section)) return { ok: false, error: 'no such Settings section' }
      return {
        ok: true,
        proposal: { intent: { kind: 'open-settings', section }, label: { key: CARD_LABEL_KEYS['open-settings'], params: { section } }, target: section }
      }
    }
    case 'view': {
      const view = raw.view
      if (!isOneOf(ASSISTANT_VIEW_TARGETS, view)) return { ok: false, error: 'no such view' }
      return { ok: true, proposal: { intent: { kind: 'open-view', view }, label: { key: CARD_LABEL_KEYS['open-view'], params: { view } }, target: view } }
    }
  }
}

/** Fields each todo tool takes; any other is refused. */
const TODO_FIELDS: Record<'propose_todo_add' | 'propose_todo_done' | 'propose_todo_remind', readonly string[]> = {
  propose_todo_add: ['due'],
  propose_todo_done: ['n'],
  propose_todo_remind: ['n', 'when']
}

/**
 * A todo proposal. Add takes its title from the user's question (main's copy, never the
 * model's), and only a due enum from the model; done and remind name a todo by its "n" in
 * the snapshot's todos, resolved to the id behind it. The audit names an add as fixed
 * text only: its title is the user's question, which the ledger never holds, and its due
 * may still change on the card.
 */
function resolveTodo(tool: keyof typeof TODO_FIELDS, raw: Record<string, unknown>, ctx: ProposalContext): ResolveResult {
  if (givenFields(raw).some((k) => !TODO_FIELDS[tool].includes(k))) return { ok: false, error: `wrong fields for ${tool}` }
  if (tool === 'propose_todo_add') {
    if (raw.due !== undefined && !isTodoDueChoice(raw.due)) return { ok: false, error: 'no such due' }
    const draft = typeof ctx.question === 'string' ? todoDraftFromQuestion(ctx.question) : null
    if (!draft || !cleanTodoTitle(draft.title)) return { ok: false, error: 'no question to take a title from' }
    const due = draftDue(draft, raw.due as TodoDueChoice | undefined)
    return {
      ok: true,
      proposal: {
        intent: { kind: 'todo-add', title: draft.title, due },
        label: { key: CARD_LABEL_KEYS['todo-add'], params: { title: draft.title, due } },
        // Fixed: the title is the user's question, and the due may change on the card.
        target: 'new todo'
      }
    }
  }
  const length = Math.min(ctx.refs.todoIds.length, ctx.snapshot.todos.length)
  const n = isPosition(raw.n, length) ? raw.n : null
  const todoId = n ? ctx.refs.todoIds[n - 1] : ''
  if (!n || !todoId) return { ok: false, error: 'no such todo in STATE' }
  const name = ctx.snapshot.todos[n - 1].title
  if (tool === 'propose_todo_done') {
    return { ok: true, proposal: { intent: { kind: 'todo-done', todoId }, label: { key: CARD_LABEL_KEYS['todo-done'], params: { name } }, target: name } }
  }
  const offset = raw.when
  if (!isTodoRemindOffset(offset)) return { ok: false, error: 'no such reminder time' }
  return {
    ok: true,
    proposal: {
      intent: { kind: 'todo-remind', todoId, offset },
      label: { key: CARD_LABEL_KEYS['todo-remind'], params: { name, offset } },
      target: `${name} (${offset})`
    }
  }
}

/**
 * A Planner proposal: a new task on this week's plan. Its title comes from the user's
 * question (main's copy, never the model's), only a day enum from the model, and a day the
 * user named wins. The week is the one main's clock is in now. The audit names it as fixed
 * text only, as a new todo: its title is the user's question, which the ledger never holds.
 */
function resolvePlannerTask(raw: Record<string, unknown>, ctx: ProposalContext): ResolveResult {
  if (givenFields(raw).some((k) => k !== 'day')) return { ok: false, error: 'wrong fields for propose_planner_task' }
  if (raw.day !== undefined && !isPlannerDayChoice(raw.day)) return { ok: false, error: 'no such day' }
  const now = ctx.now ?? Date.now()
  const draft = typeof ctx.question === 'string' ? plannerDraftFromQuestion(ctx.question, now) : null
  if (!draft || !cleanPlannerTitle(draft.title)) return { ok: false, error: 'no question to take a title from' }
  const day = draftDay(draft, raw.day as PlannerDayChoice | undefined)
  return {
    ok: true,
    proposal: {
      intent: { kind: 'planner-task', title: draft.title, day, weekStart: weekStartOf(now) },
      label: { key: CARD_LABEL_KEYS['planner-task'], params: { title: draft.title, day } },
      // Fixed: the title is the user's question, and the day may change on the card.
      target: 'new planner task'
    }
  }
}

/**
 * A sprint move: three positions in what the sprints lookup of this same question returned,
 * resolved to the ids behind them. Without that lookup there is nothing to resolve against,
 * and the model is told to look first. The card names the item and the sprint as the
 * lookup read them from the app.
 */
function resolveSprintMove(raw: Record<string, unknown>, ctx: ProposalContext): ResolveResult {
  if (givenFields(raw).some((k) => k !== 'sprint' && k !== 'item' && k !== 'to')) return { ok: false, error: 'wrong fields for propose_sprint_move' }
  const looked = ctx.asked?.sprints
  if (!looked) return { ok: false, error: 'look up the sprints first, in this answer' }
  const { view, refs } = looked
  const sprints = Math.min(view.length, refs.sprintIds.length)
  const s = isPosition(raw.sprint, sprints) ? raw.sprint : null
  const fromSprintId = s ? refs.sprintIds[s - 1] : ''
  if (!s || !fromSprintId) return { ok: false, error: 'no such sprint in the sprints lookup' }
  const items = Math.min(view[s - 1].items.length, refs.itemIds[s - 1]?.length ?? 0)
  const i = isPosition(raw.item, items) ? raw.item : null
  const itemId = i ? refs.itemIds[s - 1][i - 1] : ''
  if (!i || !itemId) return { ok: false, error: 'no such item in that sprint' }
  const t = isPosition(raw.to, sprints) ? raw.to : null
  const toSprintId = t ? refs.sprintIds[t - 1] : ''
  if (!t || !toSprintId) return { ok: false, error: 'no such sprint to move it to' }
  if (t === s) return { ok: false, error: 'the item is already in that sprint' }
  const name = view[s - 1].items[i - 1].title
  const to = view[t - 1].name
  return {
    ok: true,
    proposal: {
      intent: { kind: 'sprint-move', fromSprintId, itemId, toSprintId },
      label: { key: CARD_LABEL_KEYS['sprint-move'], params: { name, to } },
      target: `${name} (to ${to})`
    }
  }
}

/**
 * A new chat in a project: the project by its "n" in the snapshot's projects, resolved to
 * the folder behind it; the first prompt from the user's question (main's copy, never the
 * model's), whole. A question that was only the request gives an empty prompt, which the
 * card asks the user to write: the click refuses an empty one. The audit names the project
 * only, never the prompt (the user's question, which the ledger never holds).
 */
function resolveChatStart(raw: Record<string, unknown>, ctx: ProposalContext): ResolveResult {
  if (givenFields(raw).some((k) => k !== 'project')) return { ok: false, error: 'wrong fields for propose_chat_start' }
  const length = Math.min(ctx.refs.projectPaths.length, ctx.snapshot.projects.length)
  const n = isPosition(raw.project, length) ? raw.project : null
  const projectPath = n ? ctx.refs.projectPaths[n - 1] : ''
  if (!n || !projectPath) return { ok: false, error: 'no such project in STATE' }
  if (typeof ctx.question !== 'string' || !ctx.question.trim()) return { ok: false, error: 'no question to take a prompt from' }
  const name = ctx.snapshot.projects[n - 1].name
  const { prompt } = chatDraftFromQuestion(ctx.question, name)
  return {
    ok: true,
    proposal: {
      intent: { kind: 'chat-start', projectPath, prompt },
      label: { key: CARD_LABEL_KEYS['chat-start'], params: { name, prompt } },
      target: name
    }
  }
}

/**
 * A chat to stop: by its "n" in the snapshot's chats, and only one doing something
 * (working, or waiting on the user, an approval in its CLI included). Stopping closes its
 * terminal; nothing in the catalogue answers or types into it (rule 1).
 */
function resolveChatStop(raw: Record<string, unknown>, ctx: ProposalContext): ResolveResult {
  if (givenFields(raw).some((k) => k !== 'n')) return { ok: false, error: 'wrong fields for propose_chat_stop' }
  const length = Math.min(ctx.refs.chatIds.length, ctx.snapshot.chats.length)
  const n = isPosition(raw.n, length) ? raw.n : null
  const chatId = n ? ctx.refs.chatIds[n - 1] : ''
  if (!n || !chatId) return { ok: false, error: 'no such chat in STATE' }
  const chat = ctx.snapshot.chats[n - 1]
  if (chat.state === 'idle') return { ok: false, error: 'that chat is not working: there is nothing to stop' }
  return {
    ok: true,
    proposal: { intent: { kind: 'chat-stop', chatId }, label: { key: CARD_LABEL_KEYS['chat-stop'], params: { name: chat.name } }, target: chat.name }
  }
}

/**
 * A diagnosis: the server by its "n" in the snapshot's servers, resolved to the stored host
 * behind it. The click opens the intervention start screen on it in the read-only mode,
 * and the user presses Start there: nothing here names a runbook, a mode or a task, and
 * nothing starts a run. The card says plainly when the server is marked production. The
 * audit names the server.
 */
function resolveDiagnosis(raw: Record<string, unknown>, ctx: ProposalContext): ResolveResult {
  if (givenFields(raw).some((k) => k !== 'server')) return { ok: false, error: 'wrong fields for propose_diagnosis' }
  const length = Math.min(ctx.refs.serverIds.length, ctx.snapshot.servers.length)
  const n = isPosition(raw.server, length) ? raw.server : null
  const hostId = n ? ctx.refs.serverIds[n - 1] : ''
  if (!n || !hostId) return { ok: false, error: 'no such server in STATE' }
  const server = ctx.snapshot.servers[n - 1]
  return {
    ok: true,
    proposal: {
      intent: { kind: 'diagnosis-open', hostId },
      label: { key: CARD_LABEL_KEYS['diagnosis-open'], params: { name: server.name, production: server.production === true } },
      target: server.name
    }
  }
}

/** What the user may change on a card before the click: an add card's title, and its due
 *  (a todo) or its day (a Planner task); a start card's first prompt. */
export interface CardEdit {
  title?: unknown
  due?: unknown
  day?: unknown
  prompt?: unknown
}

/**
 * The intent a click confirms, with the user's edit on the card. Only an add card takes
 * one: its title (one line, not empty, within the limit) and its due (a todo) or its day
 * (a Planner task), one of the enums; and a start card, its first prompt (line breaks
 * kept, not empty, within the limit). A start card's prompt is checked with or without an
 * edit: one proposed empty starts nothing until the user writes one. Any other card
 * ignores the edit. Null when the edit is not one the card allows; the card is then left
 * as it was.
 */
export function withCardEdit(intent: ProposalIntent, edit: unknown): ProposalIntent | null {
  if (intent.kind === 'chat-start') {
    if (edit !== undefined && edit !== null && (typeof edit !== 'object' || Array.isArray(edit))) return null
    const given = (edit as CardEdit | null | undefined)?.prompt
    const prompt = cleanChatPrompt(given === undefined ? intent.prompt : given)
    return prompt ? { kind: 'chat-start', projectPath: intent.projectPath, prompt } : null
  }
  if ((intent.kind !== 'todo-add' && intent.kind !== 'planner-task') || edit === undefined || edit === null) return intent
  if (typeof edit !== 'object' || Array.isArray(edit)) return null
  const e = edit as CardEdit
  if (intent.kind === 'planner-task') {
    const title = e.title === undefined ? intent.title : cleanPlannerTitle(e.title)
    if (!title) return null
    if (e.day !== undefined && !isPlannerDayChoice(e.day)) return null
    return { kind: 'planner-task', title, day: (e.day as PlannerDayChoice | undefined) ?? intent.day, weekStart: intent.weekStart }
  }
  const title = e.title === undefined ? intent.title : cleanTodoTitle(e.title)
  if (!title) return null
  if (e.due !== undefined && !isTodoDueChoice(e.due)) return null
  return { kind: 'todo-add', title, due: (e.due as TodoDueChoice | undefined) ?? intent.due }
}

/** Two intents that would do the same thing. */
export function sameIntent(a: ProposalIntent, b: ProposalIntent): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

// ─── Cards ──────────────────────────────────────────────────────────────────

/** At most this many proposals in one answer: a third is refused. */
export const PROPOSALS_PER_ASK = 2
/** A card dies this long after it was made, or at the next question, whichever comes first. */
export const PROPOSAL_TTL_MS = 5 * 60_000

/**
 * What the view is handed: the sentence and when it stops being good. No intent: the id or
 * path behind it leaves main only when the user confirms (assistant:proposal-confirm).
 */
export interface ProposalCard {
  /** Random, minted by main: never derived from anything the model or the user wrote. */
  id: string
  askId: string
  kind: ProposalKind
  label: CardLabel
  /** Epoch ms. */
  expiresAt: number
}

export type ExpiredBy = NonNullable<Extract<OpsAuditEvent, { runId: 'argos-assistant' }>['expiredBy']>

/** A card with what main keeps behind it. */
export interface HeldProposal {
  card: ProposalCard
  intent: ProposalIntent
  target: string
}

export type TakeResult = { ok: true; held: HeldProposal } | { ok: false; expired?: HeldProposal }

export interface ProposalBook {
  /** A question starts: every card of an earlier one dies. Returns those, for the audit. */
  begin(askId: string): HeldProposal[]
  /** The question is over (answered, failed or stopped): it takes no more cards, even
   *  from an engine that keeps going after a stop. Its cards stay until they expire. */
  end(askId: string): void
  /** A resolved proposal of the question in flight becomes a card, or is refused. */
  add(askId: string, proposal: ResolvedProposal): { ok: true; held: HeldProposal } | { ok: false; error: string }
  /** Drops a card that was just added (its audit line could not be written). */
  remove(id: string): void
  /** The card held under `id`, left where it is (to check an edit before the click spends it). */
  peek(id: string): HeldProposal | undefined
  cardsFor(askId: string): ProposalCard[]
  /** Single use: the card is gone after this whatever it returns. `expired` when it was past its time. */
  take(id: string): TakeResult
  /** Single use too: the dismissed card, or `expired` when it was past its time. */
  dismiss(id: string): TakeResult
  /** Every card of `askId` (or every card at all) dies; returns them. */
  expire(askId?: string): HeldProposal[]
  /** The cards past their time die; returns them. */
  sweep(): HeldProposal[]
}

/**
 * The cards main holds. `now` and `newId` are handed in, so the tests drive the clock and
 * main uses Date.now and a random id.
 */
export function createProposalBook(opts: { now: () => number; newId: () => string }): ProposalBook {
  const held = new Map<string, HeldProposal>()
  let currentAsk: string | null = null

  const drop = (pred: (h: HeldProposal) => boolean): HeldProposal[] => {
    const out: HeldProposal[] = []
    for (const [id, h] of held) {
      if (pred(h)) {
        held.delete(id)
        out.push(h)
      }
    }
    return out
  }

  const take = (id: string): TakeResult => {
    const h = typeof id === 'string' ? held.get(id) : undefined
    if (!h) return { ok: false }
    held.delete(id)
    if (opts.now() >= h.card.expiresAt) return { ok: false, expired: h }
    return { ok: true, held: h }
  }

  return {
    begin(askId) {
      currentAsk = askId
      return drop((h) => h.card.askId !== askId)
    },
    end(askId) {
      if (currentAsk === askId) currentAsk = null
    },
    add(askId, proposal) {
      if (askId !== currentAsk) return { ok: false, error: 'that question is over' }
      const mine = [...held.values()].filter((h) => h.card.askId === askId)
      if (mine.some((h) => sameIntent(h.intent, proposal.intent))) return { ok: false, error: 'already proposed' }
      if (mine.length >= PROPOSALS_PER_ASK) return { ok: false, error: `at most ${PROPOSALS_PER_ASK} proposals per answer` }
      const card: ProposalCard = {
        id: opts.newId(),
        askId,
        kind: proposal.intent.kind,
        label: proposal.label,
        expiresAt: opts.now() + PROPOSAL_TTL_MS
      }
      const h: HeldProposal = { card, intent: proposal.intent, target: proposal.target }
      held.set(card.id, h)
      return { ok: true, held: h }
    },
    remove(id) {
      held.delete(id)
    },
    peek(id) {
      return typeof id === 'string' ? held.get(id) : undefined
    },
    cardsFor(askId) {
      return [...held.values()].filter((h) => h.card.askId === askId).map((h) => h.card)
    },
    take,
    dismiss: take,
    expire(askId) {
      return drop((h) => askId === undefined || h.card.askId === askId)
    },
    sweep() {
      const t = opts.now()
      return drop((h) => t >= h.card.expiresAt)
    }
  }
}

// ─── The audit ──────────────────────────────────────────────────────────────

/** The one runId every assistant line in the ops ledger carries. Never a run's: there is
 *  no run.start for it, so nothing that lists runs or reads a session shows these lines. */
export const ASSISTANT_AUDIT_RUN_ID = 'argos-assistant' as const

export type ProposalAuditKind = Extract<OpsAuditEvent, { runId: typeof ASSISTANT_AUDIT_RUN_ID }>['kind']

/** A ledger line for a card: its id, its kind and what it named. No question text, no id or path behind it. */
export function proposalAuditEvent(kind: ProposalAuditKind, h: HeldProposal, expiredBy?: ExpiredBy): OpsAuditEvent {
  return {
    kind,
    runId: ASSISTANT_AUDIT_RUN_ID,
    proposalId: h.card.id,
    intentKind: h.card.kind,
    target: h.target,
    ...(kind === 'assistant.expired' && expiredBy ? { expiredBy } : {})
  }
}
