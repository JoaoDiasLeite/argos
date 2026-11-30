// What Argos shows outside its view (phase 4): its presence, forwarded from the main window
// to the summon and orb windows; the counts the suggested questions and the morning line
// are picked from; and what the gate and the settings want up (the summon shortcut, the
// mini orb). Enums, numbers and accelerators only: nothing here carries a name, a title or
// a model's words (rules 8 and 10), so a window on a shared screen shows nothing private.

import { localDay, stamp } from './assistant-pure'
import type { AssistantPrefs } from './assistant-prefs-pure'

// ─── Presence ────────────────────────────────────────────────────────────────

export const ASSISTANT_PRESENCE_STATES = ['idle', 'listen', 'think', 'speak'] as const
export type AssistantPresenceState = (typeof ASSISTANT_PRESENCE_STATES)[number]

/** What the main window says about Argos, for the windows that draw it elsewhere. */
export interface AssistantPresence {
  state: AssistantPresenceState
  /** Notices not seen yet (0 to UNSEEN_MAX). */
  unseen: number
  /** Something waits for the user (an approval, an operator request, a chat's prompt). */
  needsYou: boolean
}

export const ASSISTANT_PRESENCE_IDLE: AssistantPresence = { state: 'idle', unseen: 0, needsYou: false }

const UNSEEN_MAX = 999

/**
 * A presence rebuilt field by field from what a renderer sent: an unknown state, a count
 * that is not a finite number or a needsYou that is not `true` fall back to the idle value,
 * and nothing else the payload carried goes on. Null for what is not an object at all.
 */
export function cleanPresence(raw: unknown): AssistantPresence | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const p = raw as Record<string, unknown>
  const state = (ASSISTANT_PRESENCE_STATES as readonly unknown[]).includes(p.state) ? (p.state as AssistantPresenceState) : 'idle'
  const unseen =
    typeof p.unseen === 'number' && Number.isFinite(p.unseen) ? Math.min(UNSEEN_MAX, Math.max(0, Math.floor(p.unseen))) : 0
  return { state, unseen, needsYou: p.needsYou === true }
}

export function samePresence(a: AssistantPresence, b: AssistantPresence): boolean {
  return a.state === b.state && a.unseen === b.unseen && a.needsYou === b.needsYou
}

// ─── The glance: counts for the chips and the morning line ───────────────────

/** An intervention "ended recently" for the chip that asks how it went: within two hours. */
export const ENDED_RECENTLY_MS = 2 * 60 * 60 * 1000
/** "Overnight" starts at this local hour of the day before (18:00) and runs up to now. */
export const OVERNIGHT_FROM_HOUR = 18

export interface GlanceSources {
  now: number
  /** Recent ops runs, newest first (the ledger's listRuns). Only their times and terminal. */
  runs: readonly { appSessionId: string; startedAt: string; endedAt?: string }[]
  /** Ids of the ptys alive right now, those producing output, and those at an approval prompt. */
  terminalIds: readonly string[]
  busyTerminalIds: readonly string[]
  waitingTerminalIds: readonly string[]
  /** appSessionId of each ops approval and operator request still unanswered, one per request. */
  opsWaitingSessionIds: readonly string[]
  todos: readonly { done: boolean; dueAt?: number | null }[]
  /** Questions asked of Argos today (its usage tally). */
  askedToday: number
  /** Where "overnight" starts, as a local hour of the day before; OVERNIGHT_FROM_HOUR by default. */
  overnightFromHour?: number
}

/** Counts only: what the chips (4.3 suggest) and the morning line (4.3 morningLine) read. */
export interface AssistantGlance {
  /** The local day ("YYYY-MM-DD") these counts are for: the morning line keeps it, once a day. */
  day: string
  /** 0 Sunday to 6 Saturday, local. */
  weekday: number
  /** Things that wait for the user: each unanswered ops approval or operator request, and
   *  each chat or intervention terminal at an approval prompt that is not already one of
   *  those. A remote or WSL shell is not counted: the snapshot does not know it. */
  waiting: number
  /** Interventions open now, and chats producing output (not remote or WSL shells). */
  running: number
  /** An intervention ended within ENDED_RECENTLY_MS. */
  endedRecently: boolean
  /** Interventions that ended since OVERNIGHT_FROM_HOUR the day before. */
  endedOvernight: number
  /** Todos not done that are due today (not those overdue from before). */
  dueToday: number
  askedToday: number
}

/** The ptys the snapshot knows: a chat's, and an intervention's. */
const CHAT_TERMINAL_PREFIX = 'chatterm_'
const OPS_TERMINAL_PREFIX = 'opsterm_'

const count = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0)

export function glanceOf(src: GlanceSources): AssistantGlance {
  const today = localDay(src.now)
  const alive = new Set(src.terminalIds)
  const opsWaiting = new Set(src.opsWaitingSessionIds)

  // As in the snapshot: only the newest run of an alive terminal is the open one.
  const open = new Set<string>()
  for (const r of src.runs) if (!r.endedAt && alive.has(r.appSessionId)) open.add(r.appSessionId)

  const known = (id: string): boolean => id.startsWith(CHAT_TERMINAL_PREFIX) || id.startsWith(OPS_TERMINAL_PREFIX)
  const waiting = src.opsWaitingSessionIds.length + src.waitingTerminalIds.filter((id) => known(id) && !opsWaiting.has(id)).length
  const running = open.size + src.busyTerminalIds.filter((id) => id.startsWith(CHAT_TERMINAL_PREFIX) && !open.has(id)).length

  const fromHour = typeof src.overnightFromHour === 'number' && src.overnightFromHour >= 0 && src.overnightFromHour < 24 ? src.overnightFromHour : OVERNIGHT_FROM_HOUR
  const d = new Date(today.start)
  const overnightFrom = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, fromHour).getTime()
  const ends = src.runs.flatMap((r) => {
    const at = r.endedAt ? Date.parse(r.endedAt) : NaN
    return Number.isFinite(at) && at <= src.now ? [at] : []
  })

  return {
    day: stamp(src.now, true),
    weekday: new Date(src.now).getDay(),
    waiting,
    running,
    endedRecently: ends.some((at) => src.now - at <= ENDED_RECENTLY_MS),
    endedOvernight: ends.filter((at) => at >= overnightFrom).length,
    dueToday: src.todos.filter((t) => !t.done && typeof t.dueAt === 'number' && t.dueAt >= today.start && t.dueAt < today.end).length,
    askedToday: count(src.askedToday)
  }
}

// ─── What the gate and the settings want up ──────────────────────────────────

/** What main brings up outside the main window. With the gate off, nothing: the summon
 *  window and the orb are destroyed and the shortcut unregistered. */
export interface AssistantWindowsWanted {
  gateOn: boolean
  /** The accelerator to register for the summon window; '' for none. */
  summonShortcut: string
  miniOrb: boolean
}

export const ASSISTANT_WINDOWS_NONE: AssistantWindowsWanted = { gateOn: false, summonShortcut: '', miniOrb: false }

/**
 * An accelerator in one spelling, for comparing two: parts lower-cased and trimmed,
 * aliases folded (Control/Ctrl, Command/Cmd, Option/Alt, CommandOrControl/CmdOrCtrl, which
 * is Ctrl off macOS and Cmd on it), modifiers sorted, the key last. '' for an empty one.
 */
export function normalizeAccelerator(acc: string, platform: NodeJS.Platform = process.platform): string {
  const alias: Record<string, string> = {
    control: 'ctrl',
    command: 'cmd',
    option: 'alt',
    altgr: 'altgr',
    commandorcontrol: platform === 'darwin' ? 'cmd' : 'ctrl',
    cmdorctrl: platform === 'darwin' ? 'cmd' : 'ctrl',
    super: 'meta'
  }
  const parts = acc
    .split('+')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean)
    .map((p) => alias[p] ?? p)
  if (parts.length === 0) return ''
  const key = parts[parts.length - 1]
  const mods = [...new Set(parts.slice(0, -1))].sort()
  return [...mods, key].join('+')
}

/**
 * What the gate and the prefs want. The summon shortcut is dropped when it is empty or the
 * same key as one already taken by the app (the overlay's, the companion's, dictation's):
 * one press must never do two things.
 */
export function assistantWindowsWanted(
  gateOn: boolean,
  prefs: Pick<AssistantPrefs, 'summonShortcut' | 'miniOrb'>,
  taken: readonly string[],
  platform: NodeJS.Platform = process.platform
): AssistantWindowsWanted {
  if (!gateOn) return ASSISTANT_WINDOWS_NONE
  const mine = normalizeAccelerator(prefs.summonShortcut, platform)
  const clash = !!mine && taken.some((t) => normalizeAccelerator(t, platform) === mine)
  return { gateOn: true, summonShortcut: mine && !clash ? prefs.summonShortcut.trim() : '', miniOrb: prefs.miniOrb === true }
}
