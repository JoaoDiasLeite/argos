import { describe, it, expect } from 'vitest'
import {
  ASSISTANT_PRESENCE_IDLE,
  ASSISTANT_WINDOWS_NONE,
  ENDED_RECENTLY_MS,
  assistantWindowsWanted,
  cleanPresence,
  glanceOf,
  normalizeAccelerator,
  samePresence,
  type GlanceSources
} from './assistant-presence-pure'

describe('cleanPresence', () => {
  it('keeps a well-formed presence', () => {
    expect(cleanPresence({ state: 'think', unseen: 3, needsYou: true })).toEqual({ state: 'think', unseen: 3, needsYou: true })
  })

  it('rebuilds field by field and drops anything else', () => {
    const p = cleanPresence({ state: 'speak', unseen: 1, needsYou: false, caption: 'Nexus failed', name: 'x' })
    expect(p).toEqual({ state: 'speak', unseen: 1, needsYou: false })
    expect(Object.keys(p ?? {}).sort()).toEqual(['needsYou', 'state', 'unseen'])
  })

  it('falls back to idle values for wrong types', () => {
    expect(cleanPresence({ state: 'shout', unseen: 'lots', needsYou: 'yes' })).toEqual(ASSISTANT_PRESENCE_IDLE)
    expect(cleanPresence({ unseen: NaN })).toEqual(ASSISTANT_PRESENCE_IDLE)
    expect(cleanPresence({ unseen: Infinity })).toEqual(ASSISTANT_PRESENCE_IDLE)
  })

  it('clamps the count to a whole number from 0 to 999', () => {
    expect(cleanPresence({ unseen: -4 })?.unseen).toBe(0)
    expect(cleanPresence({ unseen: 2.9 })?.unseen).toBe(2)
    expect(cleanPresence({ unseen: 1e9 })?.unseen).toBe(999)
  })

  it('refuses what is not an object', () => {
    expect(cleanPresence(null)).toBeNull()
    expect(cleanPresence('think')).toBeNull()
    expect(cleanPresence([1])).toBeNull()
  })

  it('compares by value', () => {
    expect(samePresence(ASSISTANT_PRESENCE_IDLE, { state: 'idle', unseen: 0, needsYou: false })).toBe(true)
    expect(samePresence(ASSISTANT_PRESENCE_IDLE, { state: 'idle', unseen: 1, needsYou: false })).toBe(false)
  })
})

describe('glanceOf', () => {
  // Tuesday 2026-12-01, 09:30 local.
  const now = new Date(2026, 11, 1, 9, 30).getTime()
  const iso = (y: number, m: number, d: number, h: number, min = 0): string => new Date(y, m, d, h, min).toISOString()
  const base: GlanceSources = {
    now,
    runs: [],
    terminalIds: [],
    busyTerminalIds: [],
    waitingTerminalIds: [],
    opsWaitingSessionIds: [],
    todos: [],
    askedToday: 0
  }

  it('is all zeros on a quiet day, with the local day and weekday', () => {
    expect(glanceOf(base)).toEqual({
      day: '2026-12-01',
      weekday: 2,
      waiting: 0,
      running: 0,
      endedRecently: false,
      endedOvernight: 0,
      dueToday: 0,
      askedToday: 0
    })
  })

  it('counts each unanswered request, and a waiting chat or intervention only when it is not one of those, never a shell', () => {
    const g = glanceOf({
      ...base,
      terminalIds: ['opsterm_1', 'opsterm_2', 'chatterm_a', 'remoteterm_h_1'],
      opsWaitingSessionIds: ['opsterm_1', 'opsterm_1'],
      waitingTerminalIds: ['opsterm_1', 'opsterm_2', 'chatterm_a', 'remoteterm_h_1', 'wslterm_u_1']
    })
    expect(g.waiting).toBe(4)
  })

  it('counts open interventions and busy chats once each, not shells nor ended runs', () => {
    const g = glanceOf({
      ...base,
      runs: [
        { appSessionId: 'opsterm_1', startedAt: iso(2026, 11, 1, 9) },
        { appSessionId: 'opsterm_1', startedAt: iso(2026, 11, 1, 8) },
        { appSessionId: 'opsterm_gone', startedAt: iso(2026, 11, 1, 8) },
        { appSessionId: 'opsterm_2', startedAt: iso(2026, 11, 1, 7), endedAt: iso(2026, 11, 1, 7, 30) }
      ],
      terminalIds: ['opsterm_1', 'opsterm_2', 'chatterm_a', 'wslterm_u_1'],
      busyTerminalIds: ['opsterm_1', 'opsterm_2', 'chatterm_a', 'wslterm_u_1']
    })
    expect(g.running).toBe(2)
  })

  it('reads overnight from 18:00 the day before, and recently as two hours', () => {
    const g = glanceOf({
      ...base,
      runs: [
        { appSessionId: 'a', startedAt: iso(2026, 11, 1, 8), endedAt: new Date(now - ENDED_RECENTLY_MS + 60_000).toISOString() },
        { appSessionId: 'b', startedAt: iso(2026, 10, 30, 22), endedAt: iso(2026, 10, 30, 23) },
        { appSessionId: 'c', startedAt: iso(2026, 10, 30, 17), endedAt: iso(2026, 10, 30, 17, 59) },
        { appSessionId: 'd', startedAt: iso(2026, 10, 29, 10), endedAt: 'not a date' }
      ]
    })
    expect(g.endedOvernight).toBe(2)
    expect(g.endedRecently).toBe(true)
    expect(glanceOf({ ...base, overnightFromHour: 22, runs: [{ appSessionId: 'b', startedAt: iso(2026, 10, 30, 20), endedAt: iso(2026, 10, 30, 21) }] }).endedOvernight).toBe(0)
  })

  it('is not recent after two hours', () => {
    const g = glanceOf({ ...base, runs: [{ appSessionId: 'a', startedAt: iso(2026, 11, 1, 6), endedAt: iso(2026, 11, 1, 7) }] })
    expect(g.endedRecently).toBe(false)
    expect(g.endedOvernight).toBe(1)
  })

  it('counts todos due today and not done, not those overdue or later', () => {
    const g = glanceOf({
      ...base,
      todos: [
        { done: false, dueAt: new Date(2026, 11, 1, 17).getTime() },
        { done: false, dueAt: new Date(2026, 11, 1, 0).getTime() },
        { done: true, dueAt: new Date(2026, 11, 1, 12).getTime() },
        { done: false, dueAt: new Date(2026, 10, 30, 12).getTime() },
        { done: false, dueAt: new Date(2026, 11, 2, 0).getTime() },
        { done: false, dueAt: null },
        { done: false }
      ]
    })
    expect(g.dueToday).toBe(2)
  })

  it('takes the questions asked today as a whole, non-negative count', () => {
    expect(glanceOf({ ...base, askedToday: 4 }).askedToday).toBe(4)
    expect(glanceOf({ ...base, askedToday: -1 }).askedToday).toBe(0)
    expect(glanceOf({ ...base, askedToday: NaN }).askedToday).toBe(0)
  })
})

describe('normalizeAccelerator', () => {
  it('folds case, aliases and modifier order', () => {
    expect(normalizeAccelerator('Control+Shift+A', 'win32')).toBe(normalizeAccelerator('shift+ctrl+a', 'win32'))
    expect(normalizeAccelerator('Option+Space', 'darwin')).toBe('alt+space')
    expect(normalizeAccelerator(' ', 'win32')).toBe('')
  })

  it('reads CommandOrControl as Ctrl off macOS and Cmd on it', () => {
    expect(normalizeAccelerator('CommandOrControl+K', 'win32')).toBe('ctrl+k')
    expect(normalizeAccelerator('CmdOrCtrl+K', 'darwin')).toBe('cmd+k')
  })
})

describe('assistantWindowsWanted', () => {
  const prefs = { summonShortcut: 'Ctrl+Alt+A', miniOrb: true }

  it('wants nothing while the gate is off, whatever the settings say', () => {
    expect(assistantWindowsWanted(false, prefs, [], 'win32')).toEqual(ASSISTANT_WINDOWS_NONE)
  })

  it('wants the shortcut and the orb the settings ask for', () => {
    expect(assistantWindowsWanted(true, prefs, ['Alt+Space'], 'win32')).toEqual({ gateOn: true, summonShortcut: 'Ctrl+Alt+A', miniOrb: true })
  })

  it('drops a shortcut that is empty or already the app’s', () => {
    expect(assistantWindowsWanted(true, { ...prefs, summonShortcut: '' }, [], 'win32').summonShortcut).toBe('')
    expect(assistantWindowsWanted(true, prefs, ['', 'alt+control+a'], 'win32').summonShortcut).toBe('')
    expect(assistantWindowsWanted(true, prefs, ['CommandOrControl+Alt+A'], 'win32').summonShortcut).toBe('')
  })
})
