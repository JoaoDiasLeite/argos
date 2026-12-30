/**
 * The companion (the pet): its alert queue (reminders, catch-ups, terminal, plan and week
 * alerts), quiet mode, the todos and notes behind its bubble and panel, the model reading
 * a capture's date, and its handlers. Owns all of that state and the reminder timer, which
 * startCompanion starts after ready and stopCompanion stops on will-quit. What it needs
 * from the ops sessions, the terminals, the deep links and the chat records comes in through
 * registerCompanionIpc.
 */
import { ipcMain, Menu, MenuItemConstructorOptions, Notification } from 'electron'
import * as os from 'os'
import { readClipboardText } from './clipboard-read'
import { randomUUID } from 'crypto'
import { resolvePolicy } from './ai-policy'
import { getEngine } from './providers/registry'
import { collectText } from './providers/collect'
import { buildPrompt } from './headless-prompt'
import { buildSubprocessEnv } from './auth'
import { getConfig, providerFor } from './config'
import { providerAccountEnv } from './provider-accounts'
import { listSprints, saveSprint } from './sprints'
import { quietUntilLabel, refreshTrayMenu } from './tray'
import { companionStore, normalizeTodo } from './companion-store'
import type { CompanionIntent } from './assistant-proposals-pure'
import { remindAtFor, todoFromAdd, withReminder } from './assistant-todo-pure'
import { exportNote, removeExport, vaultInfo } from './companion-obsidian'
import { startCompanionScheduler, type CompanionScheduler } from './companion-scheduler'
import { snooze, type DueReminder, type SnoozeOption } from './companion-schedule-pure'
import { parseCapture, remindersForWhen } from './companion-nlu-pure'
import { nextTodo } from './companion-repeat-pure'
import {
  TERMINAL_ALERT_MS,
  TERMINAL_STALE_MS,
  chatSessionId,
  hookKey,
  isEmbeddedKey,
  shouldTell,
  terminalKey
} from './companion-terminal-pure'
import { buildWhenPrompt, MODEL_TIMEOUT_MS, needsModel, parsedFromModel } from './companion-nlu-gate-pure'
import { listForView, planCapture, todayQuery } from './companion-capture-pure'
import { isQuiet, parseQuietCommand, tomorrowAt } from './companion-quiet-pure'
import { isSaveThisCommand, parseSpanCommand } from './companion-focus-pure'
import { weekSummary, weekSummaryDue } from './companion-week-pure'
import { QUNS, userNotificationState } from './companion-win32'
import { activeSprint, activeSprintView, linkedItem, promote, sprintLinks, unlink, withSprintDone } from './companion-promote-pure'
import {
  closeBubble,
  companionShortcut,
  companionVoiceShortcut,
  currentBubble,
  currentPetFacing,
  currentPetState,
  endPetDrag,
  hideCompanion,
  isCompanionBubble,
  isCompanionVisible,
  isSystemQuiet,
  openBubble,
  setSystemQuiet,
  petThePet,
  popupPetMenu,
  sendToBubble,
  setBubbleSize,
  setCaptureThinking,
  setCompanionWindowHooks,
  setPetState,
  showCompanion,
  startPetDrag,
  throwBall
} from './companion-window'
import type { CompanionCaptureResult, CompanionList, CompanionPrefs, CompanionPromoteResult, CompanionPlanAlert, CompanionTerminalAlert, CompanionTodo, CompanionStateView, CompanionWeekSummary, ParsedCapture } from './companion-types'
import { currentLanguage, t } from './i18n'
import { parseDeepLink, type NotifyPayload } from './notify-hook-pure'
import { extractJson } from './planner-ai-pure'
import { chatInView, mainWindowInactive, notifyCompanion, sendToMainWindow, showMainWindow } from './main-window'

export interface CompanionIpcDeps {
  /** A terminal running an ops intervention right now (ops-ipc.ts). */
  isOpsTerminal: (terminalId: string) => boolean
  /** The Claude session each chat terminal runs (terminal-ipc.ts), for a hook's key. */
  claudeSessionsByTerminal: () => ReadonlyMap<string, string>
  /** The main window on an `argos://` link a hook notification carried (index.ts). */
  openDeepLink: (link: string) => void
  /** A chat's name (sessions-ipc.ts), for the bubble's title. */
  chatName: (sessionId: string) => string
}
// Set by registerCompanionIpc, which index.ts calls while it loads: before whenReady, so
// before any alert, hook or capture can reach the code that uses it.
let deps: CompanionIpcDeps

// The companion's reminder timer; started after ready, stopped on will-quit.
let companionScheduler: CompanionScheduler | null = null

/** What the pet has to say, one bubble at a time; a bubble already open is never cut off. */
type CompanionAlert =
  | { mode: 'reminder'; reminder: DueReminder }
  | { mode: 'catchup'; reminders: DueReminder[]; reason: 'launch' | 'dnd' }
  /** `at`: when it was queued, so one that waited behind reminders too long is dropped. */
  | { mode: 'terminal'; alert: CompanionTerminalAlert; at: number }
  | { mode: 'plan'; alert: CompanionPlanAlert }
  | { mode: 'week'; summary: CompanionWeekSummary }
const companionAlerts: CompanionAlert[] = []
/** The todo whose reminder bubble is up, so done/snooze/dismiss on it moves the queue on. */
let companionReminderId: string | null = null

function queueCompanionAlerts(alerts: CompanionAlert[]): void {
  // Reminders go ahead of every queued terminal alert; those keep their order behind.
  for (const a of alerts) {
    const firstTerminal = a.mode === 'terminal' ? -1 : companionAlerts.findIndex((q) => q.mode === 'terminal')
    if (firstTerminal >= 0) companionAlerts.splice(firstTerminal, 0, a)
    else companionAlerts.push(a)
  }
  try {
    // A reminder does not wait behind word of a terminal: that bubble gives way, and the
    // bubble-closed hook puts the reminder up.
    if (alerts.some((a) => a.mode !== 'terminal') && currentBubble()?.mode === 'terminal') closeBubble()
    showNextCompanionAlert()
  } catch (e) {
    // No pet window (it failed to create): fall back to plain notifications.
    console.error('[companion] could not show the bubble:', e)
    notifyQueuedAlerts()
  }
}

// ─── Terminal alerts (companion-terminal-pure.ts, plan §7 item 3) ───────────────

/** What the pet already said about each chat this turn; cleared when it gets busy again. */
const toldTerminals = new Map<string, CompanionTerminalAlert['kind']>()
/** What "Abrir" does, per alert key. */
const terminalOpeners = new Map<string, () => void>()
let terminalAlertTimer: ReturnType<typeof setTimeout> | null = null

/** On, the pet up and not quiet. Hidden or quiet, he does not pop up for a terminal. */
function companionTakesTerminalAlerts(): boolean {
  return getConfig().companion.terminalAlerts && isCompanionVisible() && companionQuietUntil() === null && !isSystemQuiet()
}

// ─── Windows' own quiet (plan §13.3, V) ─────────────────────────────────────────

const SYSTEM_QUIET_POLL_MS = 5000
/** Focus Assist's quiet hours, a busy app, a full-screen game or a presentation. */
const QUIET_STATES = new Set<number>([QUNS.BUSY, QUNS.RUNNING_D3D_FULL_SCREEN, QUNS.PRESENTATION_MODE, QUNS.QUIET_TIME, QUNS.APP])
/** The screen is full: a bubble would be over a game or a slide, so reminders go as notifications. */
const FULL_SCREEN_STATES = new Set<number>([QUNS.RUNNING_D3D_FULL_SCREEN, QUNS.PRESENTATION_MODE, QUNS.APP])
let screenIsFull = false

/** Every few seconds, Windows' word on notifications; with the preference off, nothing is asked. */
function startSystemQuietWatcher(): void {
  const tick = (): void => {
    if (!getConfig().companion.focusAssist) {
      screenIsFull = false
      setSystemQuiet(false)
      return
    }
    const state = userNotificationState()
    const quiet = state !== null && QUIET_STATES.has(state)
    screenIsFull = state !== null && FULL_SCREEN_STATES.has(state)
    const was = isSystemQuiet()
    setSystemQuiet(quiet)
    // Lifted: what waited comes out.
    if (was && !quiet) showNextCompanionAlert()
  }
  setInterval(tick, SYSTEM_QUIET_POLL_MS)
  tick()
}

/** Queued reminders, catch-ups, plan and week alerts as plain notifications (the pet cannot say them). */
function notifyQueuedAlerts(): void {
  for (const a of companionAlerts.splice(0)) {
    if (a.mode === 'terminal') continue
    if (a.mode === 'plan') {
      notifyCompanion(a.alert.account, a.alert.detail)
      continue
    }
    if (a.mode === 'week') {
      const { done, late, open } = a.summary
      notifyCompanion(t('main.companion.week.title'), t('main.companion.week.body', { done, late, open }))
      continue
    }
    for (const r of a.mode === 'reminder' ? [a.reminder] : a.reminders) notifyCompanion(r.title, '')
  }
}

/**
 * Have the pet say a terminal alert. False when he is not taking them, so the caller does
 * what it did before (the toast). True also when it was skipped as already said.
 */
function tellCompanionTerminal(alert: CompanionTerminalAlert, open: () => void): boolean {
  if (!companionTakesTerminalAlerts()) return false
  // Only an embedded chat is deduped: nothing ever clears what was said about one outside
  // Argos, so it would go quiet for good after its first word.
  if (isEmbeddedKey(alert.key)) {
    if (!shouldTell(toldTerminals.get(alert.key), alert.kind)) return true
    toldTerminals.set(alert.key, alert.kind)
  }
  terminalOpeners.set(alert.key, open)
  const up = currentBubble()
  if (up?.mode === 'terminal' && up.payload.alert.key === alert.key) {
    showTerminalBubble(alert)
    return true
  }
  const entry: CompanionAlert = { mode: 'terminal', alert, at: Date.now() }
  const i = companionAlerts.findIndex((a) => a.mode === 'terminal' && a.alert.key === alert.key)
  if (i >= 0) companionAlerts[i] = entry
  else companionAlerts.push(entry)
  showNextCompanionAlert()
  return true
}

/** Up without focus, and gone on its own after TERMINAL_ALERT_MS if nobody answers. */
function showTerminalBubble(alert: CompanionTerminalAlert): void {
  setPetState('alert')
  openBubble({ mode: 'terminal', payload: { alert } })
  if (terminalAlertTimer) clearTimeout(terminalAlertTimer)
  terminalAlertTimer = setTimeout(() => {
    terminalAlertTimer = null
    const up = currentBubble()
    if (up?.mode === 'terminal' && up.payload.alert.key === alert.key) closeBubble()
  }, TERMINAL_ALERT_MS)
}

/** The chat got busy again (you answered it): what was said about its last turn is stale. */
export function forgetTerminalAlert(key: string): void {
  toldTerminals.delete(key)
  terminalOpeners.delete(key)
  for (let i = companionAlerts.length - 1; i >= 0; i--) {
    const a = companionAlerts[i]
    if (a.mode === 'terminal' && a.alert.key === key) companionAlerts.splice(i, 1)
  }
  const up = currentBubble()
  if (up?.mode === 'terminal' && up.payload.alert.key === key) closeBubble()
}

// ─── Plan alerts (plan-alerts-pure.ts decides the 85 % / 95 % thresholds) ───────

/** On, the pet up and not quiet. Otherwise the plan watcher shows its notification. */
function companionTakesPlanAlerts(): boolean {
  return getConfig().companion.planAlerts && isCompanionVisible() && companionQuietUntil() === null
}

/**
 * Have the pet say a plan threshold alert. False when he is not taking them, so the watcher
 * shows the notification. It waits ahead of terminal alerts, is never stale, and stays up
 * until answered (it matters, like a reminder).
 */
export function tellCompanionPlan(alert: CompanionPlanAlert): boolean {
  if (!companionTakesPlanAlerts()) return false
  const up = currentBubble()
  if (up?.mode === 'plan' && up.payload.alert.key === alert.key) {
    openBubble({ mode: 'plan', payload: { alert } })
    return true
  }
  // The same window crossing again (85 % then 95 %): the newer number replaces the queued one.
  const i = companionAlerts.findIndex((a) => a.mode === 'plan' && a.alert.key === alert.key)
  if (i >= 0) {
    companionAlerts[i] = { mode: 'plan', alert }
    showNextCompanionAlert()
  } else {
    queueCompanionAlerts([{ mode: 'plan', alert }])
  }
  return true
}

/** The main window on the usage view: a plan notification's click and the bubble's "Abrir". */
export function showUsageView(): void {
  showMainWindow()
  sendToMainWindow('app:open-view', 'usage')
}

function openChat(sessionId: string): void {
  showMainWindow()
  sendToMainWindow('app:open-session', sessionId)
}

/**
 * An embedded chat finished its turn, or its CLI asked for you (OSC 9). Said only while
 * the main window is away: looking at Argos, you see the chat's own dot.
 */
export function companionTerminalIdle(terminalId: string, kind: CompanionTerminalAlert['kind'], reason?: CompanionTerminalAlert['reason']): void {
  const sessionId = chatSessionId(terminalId)
  // A chat in view, in the main window or its own pop-out, shows its own dot.
  if (!sessionId || chatInView(terminalId)) return
  tellCompanionTerminal({ key: terminalKey(terminalId), kind, reason, title: deps.chatName(sessionId), detail: '', ops: deps.isOpsTerminal(terminalId) }, () =>
    openChat(sessionId)
  )
}

/**
 * An ops run asked for the operator (a secret, a command to run by hand): with the main
 * window away, the pet says the intervention needs you. The ops session id is the
 * terminal's id (openTerminalOps), so the alert lands on that chat's key.
 */
export function tellCompanionOpsWaiting(terminalId: string, detail: string): void {
  const sessionId = chatSessionId(terminalId)
  if (!sessionId || !mainWindowInactive()) return
  tellCompanionTerminal({ key: terminalKey(terminalId), kind: 'waiting', title: deps.chatName(sessionId), detail, ops: true }, () => openChat(sessionId))
}

/** A Claude Code hook notification, for the pet to say. False: show the toast as before. */
export function tellCompanionAboutHook(p: NotifyPayload): boolean {
  const target = p.link ? parseDeepLink(p.link) : null
  const key = hookKey(target?.sessionId ?? null, deps.claudeSessionsByTerminal(), p.title)
  const sessionId = key.startsWith('term:') ? chatSessionId(key.slice('term:'.length)) : null
  // An embedded chat while you are looking at Argos: the toast does what it always did.
  // The chat's own pop-out in front counts too, but only for that chat.
  if (sessionId && chatInView(key.slice('term:'.length))) return false
  return tellCompanionTerminal({ key, kind: p.urgent ? 'waiting' : 'finished', title: p.title, detail: p.body }, () =>
    sessionId ? openChat(sessionId) : deps.openDeepLink(p.link)
  )
}

/**
 * Put up the next queued alert, if the bubble is free. Also the bubble-closed hook. While
 * quiet, what was already queued waits too (the scheduler holds back anything newer), and
 * comes out when it lifts.
 */
function showNextCompanionAlert(): void {
  // A bubble still up keeps its reminder id, so settleCompanionReminder can close it.
  if (currentBubble()) return
  companionReminderId = null
  // The screen is full (plan §13.3, V2): a reminder is a notification, not a bubble over a game.
  if (screenIsFull) {
    notifyQueuedAlerts()
    return
  }
  if (companionQuietUntil() !== null || isSystemQuiet()) return
  let next = companionAlerts.shift()
  // Word of a terminal that waited too long behind reminders is old news.
  while (next?.mode === 'terminal' && Date.now() - next.at > TERMINAL_STALE_MS) next = companionAlerts.shift()
  if (!next) return
  if (next.mode === 'terminal') {
    showTerminalBubble(next.alert)
    return
  }
  setPetState('alert')
  if (next.mode === 'plan') {
    openBubble({ mode: 'plan', payload: { alert: next.alert } })
  } else if (next.mode === 'week') {
    openBubble({ mode: 'week', payload: { summary: next.summary } })
  } else if (next.mode === 'reminder') {
    companionReminderId = next.reminder.todoId
    const queued = companionAlerts.filter((a) => a.mode === 'reminder').length
    openBubble({ mode: 'reminder', payload: { reminder: next.reminder, queued } })
  } else {
    openBubble({ mode: 'catchup', payload: { reminders: next.reminders, reason: next.reason } })
  }
}

/**
 * The week in one line (plan §13.3, T1): on Friday from five, once a week, with the pet
 * up it goes in his bubble (with Copy for the standup); hidden or quiet, as a notification.
 */
function checkWeekSummary(): void {
  try {
    const store = companionStore()
    const now = Date.now()
    if (!weekSummaryDue(now, store.getState().lastWeekSummaryAt)) return
    store.setState({ lastWeekSummaryAt: now })
    const summary = weekSummary(store.listTodos(), now)
    if (isCompanionVisible() && companionQuietUntil() === null) {
      queueCompanionAlerts([{ mode: 'week', summary }])
    } else if (Notification.isSupported()) {
      const { done, late, open } = summary
      new Notification({ title: t('main.companion.week.title'), body: t('main.companion.week.body', { done, late, open }) }).show()
    }
  } catch (e) {
    console.error('[companion] week summary failed:', e)
  }
}

/** A todo was answered or removed: drop its queued reminders and, if it is up, move on. */
function settleCompanionReminder(todoId: string): void {
  for (let i = companionAlerts.length - 1; i >= 0; i--) {
    const a = companionAlerts[i]
    if (a.mode === 'reminder' && a.reminder.todoId === todoId) companionAlerts.splice(i, 1)
  }
  if (companionReminderId === todoId && currentBubble()?.mode === 'reminder') closeBubble()
}

function companionList(): CompanionList {
  const store = companionStore()
  const now = Date.now()
  const sprints = listSprints()
  const todos = store.listTodos()
  // A promoted todo reads `done` through from its sprint item (plan §6.1).
  const view = listForView(withSprintDone(todos, sprints, now), store.listNotes(), now)
  return {
    ...view,
    sprintLinks: sprintLinks(todos, sprints),
    activeSprint: activeSprintView(activeSprint(sprints, now)),
    dndUntil: companionQuietUntil()
  }
}

/** When quiet mode ends, or null when it is off (or already ran out). */
export function companionQuietUntil(): number | null {
  try {
    const until = companionStore().getState().dndUntil
    return isQuiet(until, Date.now()) ? until! : null
  } catch {
    return null
  }
}

/**
 * Quiet mode on until `untilMs`, or off with null (plan §3.3): the one path for the
 * bubble's `shh`, the tray, the pet's menu and `companion:dnd`. On: the scheduler holds
 * reminders back and he lies down with the crescent. Off: the end is set to now and the
 * scheduler lifts it on the poke, so whatever waited comes out the same way as when it
 * runs out on its own (one catch-up for two or more); its onDndLifted sits him up.
 */
export function setCompanionQuiet(untilMs: number | null): number | null {
  const now = Date.now()
  const dndUntil = untilMs !== null && untilMs > now ? untilMs : null
  const store = companionStore()
  const wasOn = isQuiet(store.getState().dndUntil, now)
  if (dndUntil !== null) {
    store.setState({ dndUntil })
    setPetState('shh')
  } else if (wasOn && companionScheduler) {
    store.setState({ dndUntil: now })
  } else {
    store.setState({ dndUntil: null })
    if (currentPetState() === 'shh') setPetState('idle')
  }
  companionScheduler?.poke()
  refreshTrayMenu()
  companionChanged()
  return dndUntil
}

/** "O que tenho hoje" (tray, pet menu): the pet up, its bubble answering for today, ready to type. */
export function showCompanionToday(): void {
  // A reminder or catch-up that is up stays until it is answered.
  const open = currentBubble()
  if (open && open.mode !== 'input' && open.mode !== 'confirm') {
    showCompanion()
    return
  }
  openBubble({ mode: 'input', payload: { query: todayQuery(companionStore().listTodos(), Date.now()) } })
}

/** The right-click menu on the dog (plan §3.3), built fresh each time. */
function companionPetMenuTemplate(): MenuItemConstructorOptions[] {
  const until = companionQuietUntil()
  const quietItems: MenuItemConstructorOptions[] =
    until !== null
      ? [{ label: t('main.companion.quietOff', { until: quietUntilLabel(until) }), click: () => setCompanionQuiet(null) }]
      : [
          { label: t('main.companion.quietHour'), click: () => setCompanionQuiet(Date.now() + 60 * 60_000) },
          {
            label: t('main.companion.quietTomorrow'),
            click: () => setCompanionQuiet(tomorrowAt(Date.now(), getConfig().companion.morningHour))
          }
        ]
  return [
    { label: t('main.companion.today'), click: showCompanionToday },
    { label: t('main.companion.ball'), click: throwBall },
    { type: 'separator' },
    ...quietItems,
    { type: 'separator' },
    { label: t('main.companion.openPanel'), click: openCompanionPanel },
    // With "stay on screen" on, until the next summon or reminder brings him back.
    { label: t('main.companion.hide'), click: hideCompanion },
    { label: t('main.companion.settings'), click: openCompanionSettings }
  ]
}

/** "Abrir" / "Ver todos" / the pet's menu: the list in the main window (CompanionView). */
function openCompanionPanel(): void {
  closeBubble()
  showMainWindow()
  sendToMainWindow('app:open-view', 'companion')
}

/** Settings, on its Companheiro section, in the main window. */
function openCompanionSettings(): void {
  closeBubble()
  showMainWindow()
  sendToMainWindow('app:open-view', 'settings/companion')
}

/** A sprint changed: promoted todos read their status through it, and the active sprint may differ. */
export function companionSprintChanged(): void {
  try {
    companionChanged()
  } catch (e) {
    console.error('[companion] could not refresh after a sprint change:', e)
  }
}

/** A promoted todo still pointing at a live sprint item: the sprint owns its `done`. */
function isSprintOwned(todo: CompanionTodo): boolean {
  return !!todo.sprintItemId && linkedItem(todo, listSprints()) !== null
}

/** After any change: the main window's panel and the bubble refresh from this. */
function companionChanged(): void {
  const list = companionList()
  sendToMainWindow('companion:changed', list)
  sendToBubble('companion:changed', list)
}

const isId = (v: unknown): v is string => typeof v === 'string' && v !== '' && v.length <= 200
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** The parse of a line that was a command, not a capture (quiet, focus, timer). */
const EMPTY_PARSED: ParsedCapture = { intent: 'todo', title: '', when: null, remindAt: [], isExplicitReminder: false, confidence: 1, matchedSpan: null }

/** Captures waiting on the model for their date, by the bubble's capture id, so Esc can cancel one. */
const companionModelCaptures = new Map<string, AbortController>()

/** `companion:update`: a todo saved as given, its sprint link kept as only promote and
 *  unlink set it. Also what a confirmed todo card of Argos saves through. */
function companionSaveTodo(raw: unknown): CompanionTodo | null {
  let todo = normalizeTodo(raw)
  if (!todo || !isId(todo.id)) return null
  const stored = companionStore().listTodos().find((x) => x.id === todo!.id)
  // The link is only set by promote and cleared by unlink; the list's read-through
  // `done` of a promoted todo is a view, never written back.
  if (stored?.sprintItemId) {
    todo = { ...todo, sprintId: stored.sprintId, sprintItemId: stored.sprintItemId, done: stored.done, doneAt: stored.doneAt ?? null }
  } else {
    todo = { ...todo, sprintId: null, sprintItemId: null }
  }
  companionStore().saveTodo(todo)
  companionScheduler?.poke()
  companionChanged()
  return todo
}
/** `companion:done`: ticked or un-ticked, with a repeat's next occurrence. Also what a
 *  confirmed "mark done" card of Argos runs. */
function companionSetDone(id: unknown, done: unknown): CompanionTodo | null {
  if (!isId(id) || typeof done !== 'boolean') return null
  const store = companionStore()
  const todo = store.listTodos().find((t) => t.id === id)
  if (!todo) return null
  // Promoted: the sprint item owns `done`; it is ticked in the Sprint view.
  if (isSprintOwned(todo)) return null
  const now = Date.now()
  const next: CompanionTodo = { ...todo, done, doneAt: done ? now : null }
  // A repeating todo: ticked, the next occurrence is added (once); un-ticked, it goes
  // again, unless it was already ticked or promoted on its own.
  if (done && !todo.done && todo.repeat && !todo.repeatNextId) {
    const prefs = getConfig().companion
    const spawned = nextTodo(todo, now, randomUUID(), (when, explicit) =>
      remindersForWhen(when, explicit, { now, leadMinutes: prefs.leadMinutes, morningHour: prefs.morningHour })
    )
    if (spawned) {
      store.saveTodo(spawned)
      next.repeatNextId = spawned.id
    }
  } else if (!done && todo.repeatNextId) {
    const spawned = store.listTodos().find((t) => t.id === todo.repeatNextId)
    if (spawned && !spawned.done && !spawned.sprintItemId) {
      store.deleteTodo(spawned.id)
      settleCompanionReminder(spawned.id)
    }
    // The link is kept while the spawned one lives on (ticked or promoted), so ticking this
    // one again does not add a second copy of it.
    if (!spawned || (!spawned.done && !spawned.sprintItemId)) next.repeatNextId = null
  }
  store.saveTodo(next)
  companionScheduler?.poke()
  if (done) {
    setPetState('happy')
    settleCompanionReminder(id)
  }
  companionChanged()
  return next
}

/**
 * A todo card of Argos the user confirmed (assistant-ipc.ts), run through the same paths as
 * the Companion view's own controls: a new todo and a new reminder are saved as
 * `companion:update` saves, a todo is ticked as `companion:done` ticks it. The dates are
 * worked out now, from the Companion's prefs (assistant-todo-pure.ts).
 */
export function applyCompanionIntent(intent: CompanionIntent): boolean {
  const prefs = getConfig().companion
  const clock = { now: Date.now(), morningHour: prefs.morningHour, leadMinutes: prefs.leadMinutes }
  switch (intent.kind) {
    case 'todo-add': {
      const todo = todoFromAdd(intent, clock, randomUUID())
      return !!todo && companionSaveTodo(todo) !== null
    }
    case 'todo-done': {
      const todo = companionStore().listTodos().find((t) => t.id === intent.todoId)
      if (!todo || todo.done) return false
      return companionSetDone(todo.id, true) !== null
    }
    case 'todo-remind': {
      const todo = companionStore().listTodos().find((t) => t.id === intent.todoId)
      const next = todo ? withReminder(todo, remindAtFor(intent.offset, clock)) : null
      return !!next && companionSaveTodo(next) !== null
    }
  }
}

/**
 * The companion's layer 2 (plan §5.1): one line plus the date context to the model, the
 * answer checked and turned into a ParsedCapture; null on any failure (no account,
 * offline, a model error, bad JSON, the timeout, Esc). Shaped like `standup:generate`:
 * same policy, same provider resolution — the companion has no account picker, so it is
 * the provider's default account — and nothing else from the app goes with it.
 */
async function askModelForWhen(
  text: string,
  now: number,
  prefs: CompanionPrefs,
  local: ParsedCapture,
  abort: AbortController
): Promise<ParsedCapture | null> {
  const env = buildSubprocessEnv()
  // No claude.ai connectors: the policy is strict, and this stops them connecting at all.
  env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false'
  const policy = resolvePolicy({ profile: 'headless-reasoning' })
  const providerId = providerFor(policy.model)
  if (providerId !== 'claude') Object.assign(env, providerAccountEnv(providerId))
  const timer = setTimeout(() => abort.abort('timeout'), MODEL_TIMEOUT_MS)
  // An engine that ignores the abort must not hold the capture past the timeout.
  const aborted = new Promise<null>((resolve) => {
    if (abort.signal.aborted) resolve(null)
    else abort.signal.addEventListener('abort', () => resolve(null), { once: true })
  })
  try {
    const prompt = buildWhenPrompt({
      text,
      now,
      language: currentLanguage() === 'pt-PT' ? 'pt-PT' : 'en',
      leadMinutes: prefs.leadMinutes,
      morningHour: prefs.morningHour
    })
    const stream = getEngine(providerId).run({
      prompt: buildPrompt(prompt, undefined, undefined, '') as string,
      ...policy,
      cwd: os.homedir(),
      env,
      abortController: abort,
      permissionMode: 'bypassPermissions'
    })
    const collected = collectText(stream)
    // Lost to the timeout or Esc, its later rejection is nobody's to handle.
    collected.catch(() => {})
    const out = await Promise.race([collected, aborted])
    if (!out || abort.signal.aborted) return null
    if (out.isError) {
      console.warn('[companion] the model could not read the date:', out.errorText || 'model error')
      return null
    }
    const parsed = parsedFromModel(extractJson(out.text), local, { now, leadMinutes: prefs.leadMinutes, morningHour: prefs.morningHour })
    if (!parsed) console.warn('[companion] the model answered with an unusable date')
    return parsed
  } catch (err: unknown) {
    if (!abort.signal.aborted) console.warn('[companion] the model could not read the date:', err instanceof Error ? err.message : String(err))
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The pet window's hooks, set in whenReady before the companion's shortcuts are
 * registered: what a bubble closing and the tray's refresh need from the alert queue.
 */
export function installCompanionWindowHooks(): void {
  setCompanionWindowHooks({
    onVisibilityChanged: refreshTrayMenu,
    onBubbleClosed: showNextCompanionAlert,
    hasPendingAlerts: () => companionAlerts.length > 0
  })
}

/** After ready: the crescent if still muted, the pet up, the reminder timer and the watchers. */
export function startCompanion(): void {
  // Still muted from before the restart: he comes up with the crescent.
  if (companionQuietUntil() !== null) setPetState('shh')
  if (getConfig().companion.stayOnScreen) showCompanion()
  companionScheduler = startCompanionScheduler({
    store: companionStore(),
    deliver: (items) => queueCompanionAlerts(items.map((reminder) => ({ mode: 'reminder', reminder }))),
    deliverCatchUp: (reminders, reason) => queueCompanionAlerts([{ mode: 'catchup', reminders, reason }]),
    // Ran out (or was switched off): he sits up, and the tray and panel stop saying "quiet".
    // What it held back is delivered right after, in the same tick.
    onDndLifted: () => {
      if (currentPetState() === 'shh') setPetState('idle')
      refreshTrayMenu()
      companionChanged()
      showNextCompanionAlert()
    }
  })
  // Friday from five on (plan §13.3, T1): the week in one line, once.
  setInterval(checkWeekSummary, 60_000)
  checkWeekSummary()
  startSystemQuietWatcher()
}

/** On will-quit: the reminder timer stops (nothing to stop if it never started). */
export function stopCompanion(): void {
  companionScheduler?.stop()
}

/** Registers the handlers; called once, from index.ts as it loads. */
export function registerCompanionIpc(d: CompanionIpcDeps): void {
  deps = d

  ipcMain.handle('companion:list', () => companionList())

  ipcMain.handle('companion:capture', async (e, payload: unknown): Promise<CompanionCaptureResult | null> => {
    const p = payload as { text?: unknown; source?: unknown; id?: unknown } | null
    if (!p || typeof p.text !== 'string' || !p.text.trim() || p.text.length > 2000) return null
    let text = p.text
    const source = p.source === 'voice' ? 'voice' : 'text'
    const prefs = getConfig().companion
    // "shh 1h", "silêncio até amanhã", "acorda": the whole line is a quiet command (plan §3.3).
    const quiet = parseQuietCommand(text, { now: Date.now(), morningHour: prefs.morningHour })
    if (quiet) {
      const quietUntil = setCompanionQuiet('off' in quiet ? null : quiet.untilMs)
      return { kind: 'quiet', quietUntil, parsed: EMPTY_PARSED }
    }
    // "foca 25" / "timer 5 min" (plan §13.3, T2 and T5): a reminder that many minutes out,
    // and for a focus, quiet until just before it, so it arrives as a plain reminder.
    const span = parseSpanCommand(text)
    if (span) {
      const now = Date.now()
      const endsAt = now + span.ms
      const minutes = Math.round(span.ms / 60_000)
      const todo: CompanionTodo = {
        id: randomUUID(),
        title: t(span.kind === 'focus' ? 'main.companion.focusTitle' : 'main.companion.timerTitle', { n: minutes }),
        dueAt: endsAt,
        duePrecision: 'minute',
        remindAt: [endsAt],
        done: false,
        createdAt: now,
        source
      }
      companionStore().saveTodo(todo)
      companionScheduler?.poke()
      companionChanged()
      if (span.kind === 'timer') return { kind: 'todo', todo, parsed: EMPTY_PARSED }
      const quietUntil = setCompanionQuiet(endsAt - 1000)
      return { kind: 'focus', todo, quietUntil, parsed: EMPTY_PARSED }
    }
    // "guarda isto" (plan §13.3, T4): what is on the clipboard, as a note. Nothing there: nothing saved.
    if (isSaveThisCommand(text)) {
      const clip = (await readClipboardText()).trim()
      if (!clip) return null
      text = `nota: ${clip.slice(0, 2000)}`
    }
    let parsed = parseCapture(text, { now: Date.now(), leadMinutes: prefs.leadMinutes, morningHour: prefs.morningHour })
    // Layer 2 (plan §5.1): the grammar is unsure, so this one line goes to the model — only
    // with "Perguntar ao modelo" on. Never longer than MODEL_TIMEOUT_MS; any failure keeps
    // the local parse. Esc in the bubble cancels, and then nothing is saved. Only from the
    // bubble, which shows the wait; the panel's quick add stays instant.
    if (prefs.askModel && isCompanionBubble(e.sender) && needsModel(text, parsed)) {
      const id = isId(p.id) ? p.id : randomUUID()
      const abort = new AbortController()
      companionModelCaptures.set(id, abort)
      sendToBubble('companion:capture-thinking', id)
      setCaptureThinking(true)
      try {
        const answer = await askModelForWhen(text, Date.now(), prefs, parsed, abort)
        if (abort.signal.reason === 'cancelled') return { kind: 'cancelled', parsed }
        if (answer) parsed = answer
      } finally {
        companionModelCaptures.delete(id)
        setCaptureThinking(false)
      }
    }
    const now = Date.now()
    const store = companionStore()
    const plan = planCapture({ text, source, parsed, todos: store.listTodos(), now, newId: randomUUID })
    if (plan.kind === 'note') {
      store.saveNote(plan.note)
      // Also into the Obsidian vault when one is set (plan §6.2); a failure leaves the note
      // in notes.json only, and "Exportar as que faltam" in Settings picks it up later.
      const obsidianPath = exportNote(plan.note, prefs)
      if (obsidianPath) {
        plan.note = { ...plan.note, obsidianPath }
        store.saveNote(plan.note)
      }
    }
    if (plan.kind === 'todo') {
      store.saveTodo(plan.todo)
      companionScheduler?.poke()
    }
    if (plan.kind === 'note' || plan.kind === 'todo') companionChanged()
    return plan
  })

  // Esc while the model reads a capture's date: the capture never happens.
  ipcMain.handle('companion:capture-cancel', (_, id: unknown) => {
    if (!isId(id)) return false
    const abort = companionModelCaptures.get(id)
    if (!abort) return false
    abort.abort('cancelled')
    return true
  })

  // Ctrl+Z on the receipt card (plan §5.4): the capture never happened.
  ipcMain.handle('companion:undo', (_, id: unknown, kind: unknown) => {
    if (!isId(id) || (kind !== 'todo' && kind !== 'note')) return false
    const store = companionStore()
    const note = kind === 'note' ? store.listNotes().find((n) => n.id === id) : undefined
    const removed = kind === 'todo' ? store.deleteTodo(id) : store.deleteNote(id)
    if (removed && note) removeExport(note)
    if (removed) {
      if (kind === 'todo') {
        settleCompanionReminder(id)
        companionScheduler?.poke()
      }
      companionChanged()
    }
    return removed
  })

  ipcMain.handle('companion:update', (_, raw: unknown) => companionSaveTodo(raw))

  ipcMain.handle('companion:delete', (_, id: unknown) => {
    if (!isId(id)) return false
    const store = companionStore()
    const removed = store.deleteTodo(id) || store.deleteNote(id)
    if (removed) {
      settleCompanionReminder(id)
      companionScheduler?.poke()
      companionChanged()
    }
    return removed
  })

  // Settings' Obsidian row: whether the picked folder is a vault, and a catch-up export of
  // every note not written yet (made before the export was on, or while the vault was away).
  ipcMain.handle('companion:obsidian-info', (_, dir: unknown) => vaultInfo(typeof dir === 'string' ? dir : ''))

  ipcMain.handle('companion:obsidian-export', () => {
    const prefs = getConfig().companion
    if (!prefs.obsidianVault) return { exported: 0, failed: 0 }
    const store = companionStore()
    let exported = 0
    let failed = 0
    for (const note of store.listNotes()) {
      if (note.obsidianPath) continue
      const obsidianPath = exportNote(note, prefs)
      if (obsidianPath) {
        store.saveNote({ ...note, obsidianPath })
        exported++
      } else {
        failed++
      }
    }
    if (exported) companionChanged()
    return { exported, failed }
  })

  ipcMain.handle('companion:done', (_, id: unknown, done: unknown) => companionSetDone(id, done))

  ipcMain.handle('companion:snooze', (_, id: unknown, option: unknown) => {
    if (!isId(id)) return null
    const o = option as { minutes?: unknown; tomorrowMorning?: unknown; at?: unknown } | null
    let snoozeOption: SnoozeOption | null = null
    if (o && isFiniteNumber(o.minutes) && o.minutes > 0 && o.minutes <= 7 * 24 * 60) {
      snoozeOption = { minutes: o.minutes }
    } else if (o && o.tomorrowMorning === true) {
      snoozeOption = { tomorrowMorning: true, morningHour: getConfig().companion.morningHour }
    } else if (o && isFiniteNumber(o.at) && o.at > Date.now()) {
      snoozeOption = { at: o.at }
    }
    if (!snoozeOption) return null
    const store = companionStore()
    const todo = store.listTodos().find((t) => t.id === id)
    if (!todo) return null
    const next = snooze(todo, Date.now(), snoozeOption)
    store.saveTodo(next)
    companionScheduler?.poke()
    settleCompanionReminder(id)
    companionChanged()
    return next
  })

  // "Promover para o sprint" (plan §6.1): one way, once. The new item goes in through the
  // same saveSprint as `sprint:save`; the Sprint view reads the folder each time it mounts,
  // and it cannot be open while the panel is, so it shows the item on the next visit.
  ipcMain.handle('companion:promote', (_, id: unknown): CompanionPromoteResult => {
    if (!isId(id)) return { ok: false, reason: 'not-found' }
    const store = companionStore()
    const todo = store.listTodos().find((x) => x.id === id)
    if (!todo) return { ok: false, reason: 'not-found' }
    const now = Date.now()
    const sprints = listSprints()
    if (linkedItem(todo, sprints)) return { ok: false, reason: 'already' }
    const sprint = activeSprint(sprints, now)
    if (!sprint) return { ok: false, reason: 'no-active-sprint' }
    const result = promote(todo, sprint, now, randomUUID, { dueLabel: t('companion.promote.dueLabel') })
    if (!result.changed) return { ok: false, reason: 'already' }
    // The sprint first: a todo pointing at an item that was never written would read 'missing'.
    saveSprint(result.sprint)
    store.saveTodo(result.todo)
    // The sprint speaks for it now: no reminder pops for it, queued or showing.
    settleCompanionReminder(todo.id)
    for (let i = companionAlerts.length - 1; i >= 0; i--) {
      const a = companionAlerts[i]
      if (a.mode !== 'catchup') continue
      a.reminders = a.reminders.filter((r) => r.todoId !== todo.id)
      if (a.reminders.length === 0) companionAlerts.splice(i, 1)
    }
    companionScheduler?.poke()
    companionChanged()
    return { ok: true, sprintId: sprint.id, sprintItemId: result.todo.sprintItemId!, sprintName: sprint.name }
  })

  // "Desligar": the sprint item was deleted, so the todo goes back to being a plain one.
  ipcMain.handle('companion:unlink', (_, id: unknown) => {
    if (!isId(id)) return null
    const store = companionStore()
    const todo = store.listTodos().find((x) => x.id === id)
    if (!todo || !todo.sprintItemId || isSprintOwned(todo)) return null
    const next = unlink(todo, Date.now())
    store.saveTodo(next)
    companionScheduler?.poke()
    companionChanged()
    return next
  })

  // The reminder bubble's close: it stays fired, the next one comes up.
  ipcMain.handle('companion:dismiss', (_, id: unknown) => {
    if (!isId(id)) return false
    settleCompanionReminder(id)
    return true
  })

  ipcMain.handle('companion:dnd', (_, untilMs: unknown) => {
    if (untilMs !== null && !isFiniteNumber(untilMs)) return null
    return setCompanionQuiet(untilMs)
  })

  // The page zoom a companion window inherited from the main window's UI size: Chromium
  // zooms every window of one origin together. The companion page cancels it (main.tsx).
  ipcMain.handle('companion:zoom', (e) => e.sender.getZoomFactor())

  ipcMain.handle('companion:state', (): CompanionStateView => ({
    dndUntil: companionStore().getState().dndUntil ?? null,
    shortcut: companionShortcut(),
    voiceShortcut: companionVoiceShortcut(),
    prefs: getConfig().companion,
    petState: currentPetState(),
    petFacing: currentPetFacing(),
    bubble: currentBubble()
  }))

  ipcMain.on('companion:bubble-size', (_, size: unknown) => {
    const s = size as { width?: unknown; height?: unknown } | null
    if (s && isFiniteNumber(s.width) && isFiniteNumber(s.height)) setBubbleSize({ width: s.width, height: s.height })
  })

  ipcMain.on('companion:bubble-close', () => closeBubble())

  ipcMain.on('companion:drag-start', () => startPetDrag())

  ipcMain.on('companion:drag-end', () => endPetDrag())

  // A click on the dog: open the bubble for typing, or close it if it already is. A
  // reminder or catch-up that is up stays until it is answered.
  ipcMain.on('companion:summon', () => {
    const open = currentBubble()
    if (!open) showCompanion({ focusInput: true })
    else if (open.mode === 'input') closeBubble()
  })

  // A long press on the dog: a wag, and nothing opens.
  ipcMain.on('companion:pet', () => petThePet())

  ipcMain.on('companion:open-main', () => openCompanionPanel())

  // "Abrir" on a terminal bubble: that chat in the main window.
  ipcMain.on('companion:terminal-open', (_, key: unknown) => {
    if (typeof key !== 'string' || !key || key.length > 1000) return
    const open = terminalOpeners.get(key)
    closeBubble()
    open?.()
  })

  // "Abrir" on a plan alert bubble: the usage view in the main window.
  ipcMain.on('companion:plan-open', () => {
    closeBubble()
    showUsageView()
  })

  // A right-click on the dog: the native menu at the cursor (the pet window never takes focus).
  ipcMain.on('companion:pet-menu', () => popupPetMenu(Menu.buildFromTemplate(companionPetMenuTemplate())))
}
