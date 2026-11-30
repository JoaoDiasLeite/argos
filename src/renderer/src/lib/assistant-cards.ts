import type { AssistantCardEdit, AssistantProposalCard, AssistantProposalIntent, AssistantProposalSection, AssistantProposalView } from '../types'
import { SETTINGS_SECTIONS } from '../../../shared/settings-section-ids'
import { cleanTodoTitle, type TodoDueChoice } from '../../../shared/assistant-todo'
import type { PlannerDayChoice } from '../../../shared/assistant-planner'
import { cleanChatPrompt } from '../../../shared/assistant-chat'

// Argos's proposal cards (labs), the parts that need no React. A card is a sentence and one
// button; the button runs `navigationFor(intent)` only with the intent main handed back
// from assistantProposalConfirm, never one the renderer made up. Nothing here asks, parses
// or reads what was typed or said (rule 1).

/** How long a card is offered, at most: main's own expiry (expiresAt) is the one that binds. */
export const CARDS_MAX = 2

/** A card on screen: main's card, and whether its click came back empty (expired, used). */
export interface CardEntry {
  card: AssistantProposalCard
  /** The click was refused: the card says it expired and keeps only its dismiss. */
  gone?: true
}

/** The cards to show at `now`: at most CARDS_MAX, none past its expiry. */
export function liveCards(entries: readonly CardEntry[], now: number): CardEntry[] {
  return entries.filter((e) => e.gone === true || e.card.expiresAt > now).slice(0, CARDS_MAX)
}

/** When the next live card runs out, so the view can look again then; null with none to wait for. */
export function nextExpiry(entries: readonly CardEntry[], now: number): number | null {
  const at = entries.filter((e) => e.gone !== true && e.card.expiresAt > now).map((e) => e.card.expiresAt)
  return at.length ? Math.min(...at) : null
}

/** The cards an answer came with, as entries; anything that is not a well-formed card is dropped. */
export function entriesOf(cards: unknown): CardEntry[] {
  if (!Array.isArray(cards)) return []
  return cards
    .filter(
      (c): c is AssistantProposalCard =>
        typeof c === 'object' && c !== null && typeof (c as AssistantProposalCard).id === 'string' && typeof (c as AssistantProposalCard).expiresAt === 'number' &&
        typeof (c as AssistantProposalCard).label === 'object' && (c as AssistantProposalCard).label !== null
    )
    .slice(0, CARDS_MAX)
    .map((card) => ({ card }))
}

/** Where a confirmed intent goes. App maps each to the call its own controls make. */
export type Navigation =
  | { to: 'chat'; chatId: string }
  | { to: 'intervention'; runId: string }
  | { to: 'project'; path: string }
  | { to: 'settings'; section: AssistantProposalSection }
  /** `view` is one of the app's own views (ALL_VIEWS); `sprints` is the planner in sprint mode. */
  | { to: 'view'; view: 'remote' | 'planner' | 'companion' | 'usage'; plannerMode?: 'sprint' }
  /** A new chat in `projectPath`, handed `prompt`: what Home's start box does. */
  | { to: 'start-chat'; projectPath: string; prompt: string }
  /** A chat's terminal closed: what its own "Close terminal" button does. */
  | { to: 'stop-chat'; chatId: string }
  /** The intervention start screen with this host chosen, in its read-only mode (what a
   *  host's "Ops" button opens). Nothing starts: the user presses Start there. */
  | { to: 'diagnosis'; hostId: string }

const VIEW_OF: Record<AssistantProposalView, Extract<Navigation, { to: 'view' }>> = {
  // The Servers entry of the rail opens the group's first member (NavRail's VIEW_GROUPS).
  servers: { to: 'view', view: 'remote' },
  planner: { to: 'view', view: 'planner' },
  companion: { to: 'view', view: 'companion' },
  usage: { to: 'view', view: 'usage' },
  // The sprint board is the Planner's sprint mode, which the Planner reads from storage.
  sprints: { to: 'view', view: 'planner', plannerMode: 'sprint' }
}

const text = (v: unknown): v is string => typeof v === 'string' && v !== ''

/**
 * What an intent means in the app, or null for anything that is not one of the closed set
 * (the intent crosses a process boundary, so it is checked again here).
 */
export function navigationFor(intent: unknown): Navigation | null {
  if (typeof intent !== 'object' || intent === null) return null
  const i = intent as Partial<AssistantProposalIntent> & Record<string, unknown>
  switch (i.kind) {
    case 'open-chat':
      return text(i.chatId) ? { to: 'chat', chatId: i.chatId } : null
    case 'open-intervention':
      return text(i.runId) ? { to: 'intervention', runId: i.runId } : null
    case 'open-project':
      return text(i.projectPath) ? { to: 'project', path: i.projectPath } : null
    case 'open-settings':
      return typeof i.section === 'string' && (SETTINGS_SECTIONS as readonly string[]).includes(i.section)
        ? { to: 'settings', section: i.section as AssistantProposalSection }
        : null
    case 'open-view':
      return typeof i.view === 'string' && Object.prototype.hasOwnProperty.call(VIEW_OF, i.view) ? VIEW_OF[i.view as AssistantProposalView] : null
    case 'chat-start': {
      const prompt = cleanChatPrompt(i.prompt)
      return text(i.projectPath) && prompt ? { to: 'start-chat', projectPath: i.projectPath, prompt } : null
    }
    case 'chat-stop':
      return text(i.chatId) ? { to: 'stop-chat', chatId: i.chatId } : null
    case 'diagnosis-open':
      return text(i.hostId) ? { to: 'diagnosis', hostId: i.hostId } : null
    default:
      return null
  }
}

/** The i18n key of a card's one button: what the click does, in a word. */
export function confirmKeyFor(kind: AssistantProposalCard['kind']):
  | 'app.assistant.card.confirm'
  | 'app.assistant.card.confirmAdd'
  | 'app.assistant.card.confirmDone'
  | 'app.assistant.card.confirmRemind'
  | 'app.assistant.card.confirmMove'
  | 'app.assistant.card.confirmStart'
  | 'app.assistant.card.confirmStop' {
  switch (kind) {
    case 'chat-start':
      return 'app.assistant.card.confirmStart'
    case 'chat-stop':
      return 'app.assistant.card.confirmStop'
    case 'todo-add':
    case 'planner-task':
      return 'app.assistant.card.confirmAdd'
    case 'todo-done':
      return 'app.assistant.card.confirmDone'
    case 'todo-remind':
      return 'app.assistant.card.confirmRemind'
    case 'sprint-move':
      return 'app.assistant.card.confirmMove'
    default:
      return 'app.assistant.card.confirm'
  }
}

/** What a todo add card's fields hold, as the user left them. */
export interface TodoDraftFields {
  title: string
  due: TodoDueChoice
}

/** What a Planner add card's fields hold, as the user left them. */
export interface PlannerDraftFields {
  title: string
  day: PlannerDayChoice
}

/** What a start card's field holds, as the user left it: the new chat's first prompt. */
export interface ChatDraftFields {
  prompt: string
}

export type DraftFields = TodoDraftFields | PlannerDraftFields | ChatDraftFields

/** The fields a card starts with (main's proposal), or undefined for a card with none. */
export function draftOf(card: AssistantProposalCard): DraftFields | undefined {
  const label = card.label
  if (label.key === 'app.assistant.card.todoAdd') return { title: label.params.title, due: label.params.due }
  if (label.key === 'app.assistant.card.plannerTask') return { title: label.params.title, day: label.params.day }
  if (label.key === 'app.assistant.card.chatStart') return { prompt: label.params.prompt }
  return undefined
}

/**
 * What a click sends with a card that has fields: the title and the due (a todo) or the day
 * (a Planner task) as the user left them, or the first prompt (a new chat); null when it is
 * not one main would take (a title empty, more than one line's worth or too long; a prompt
 * empty or too long), in which case the button stays off. Main checks it again. Any other
 * card sends nothing.
 */
export function cardEditFor(card: AssistantProposalCard, fields: DraftFields | undefined): AssistantCardEdit | undefined | null {
  const start = draftOf(card)
  if (!start) return undefined
  if ('prompt' in start) {
    const prompt = cleanChatPrompt(fields && 'prompt' in fields ? fields.prompt : start.prompt)
    return prompt ? { prompt } : null
  }
  const f = fields && !('prompt' in fields) ? fields : start
  const title = cleanTodoTitle(f.title)
  if (!title) return null
  if ('day' in start) return { title, day: 'day' in f ? f.day : start.day }
  return { title, due: 'due' in f ? f.due : start.due }
}
