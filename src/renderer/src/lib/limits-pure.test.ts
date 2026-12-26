import { describe, expect, it } from 'vitest'
import type { AccountPlanUsage, LimitWindow, PlanUsageReport, ToolLimits } from '../types'
import { accountToName, claudeLimits, elapsedPct, hasReset, levelOf, noteOf, paceOf, summarize, toRenew } from './limits-pure'

const NOW = new Date(2026, 11, 26, 16, 20).getTime()
const MIN = 60_000
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString()

/** A window with `elapsed` minutes gone of `minutes`. */
const win = (utilization: number, elapsed: number, minutes = 300, id = 'w'): LimitWindow => ({
  id,
  minutes,
  utilization,
  resetsAt: new Date(NOW + (minutes - elapsed) * MIN).toISOString()
})
const tool = (provider: ToolLimits['provider'], windows: LimitWindow[], over: Partial<ToolLimits> = {}): ToolLimits => ({
  provider,
  accountId: 'default',
  accountName: provider,
  isDefault: true,
  state: 'ok',
  readAt: NOW,
  windows,
  ...over
})

describe('pace', () => {
  it('sees a session that runs out before its reset', () => {
    const w: LimitWindow = { id: 's', minutes: 300, utilization: 62, resetsAt: at(26, 19, 40) }
    expect(Math.round(elapsedPct(w, NOW)!)).toBe(33)
    const pace = paceOf(w, NOW, NOW)
    expect(pace?.lasts).toBe(false)
    const end = new Date(pace && !pace.lasts ? pace.endsAt : 0)
    expect([end.getHours(), end.getMinutes()]).toEqual([17, 21])
    expect(levelOf(w, NOW, NOW)).toBe('warn')
  })

  it('sees windows that last, short and long', () => {
    const session: LimitWindow = { id: 's', minutes: 300, utilization: 18, resetsAt: at(26, 18, 5) }
    const week: LimitWindow = { id: 'w', minutes: 10080, utilization: 41, resetsAt: at(29, 9) }
    expect(paceOf(session, NOW, NOW)).toEqual({ lasts: true })
    expect(paceOf(week, NOW, NOW)).toEqual({ lasts: true })
    expect(levelOf(session, NOW, NOW)).toBe('ok')
  })

  it('works for a 30-day window', () => {
    const w = win(50, 10 * 1440, 43200)
    expect(paceOf(w, NOW, NOW)).toEqual({ lasts: false, endsAt: NOW + 10 * 1440 * MIN })
    expect(levelOf(w, NOW, NOW)).toBe('warn')
  })

  it('says nothing when there is too little to go on', () => {
    expect(paceOf(win(0, 100), NOW, NOW)).toBeNull()
    expect(paceOf(win(100, 100), NOW, NOW)).toBeNull()
    expect(paceOf(win(40, 14), NOW, NOW)).toBeNull()
    expect(paceOf(win(40, 9, 60), NOW, NOW)).toBeNull()
    expect(paceOf({ id: 'x', utilization: 40, resetsAt: at(26, 19) }, NOW, NOW)).toBeNull()
    expect(paceOf({ id: 'x', utilization: 40, minutes: 300 }, NOW, NOW)).toBeNull()
    expect(elapsedPct({ id: 'x', utilization: 40, minutes: 300 }, NOW)).toBeNull()
    expect(elapsedPct({ id: 'x', utilization: 40, resetsAt: at(26, 19) }, NOW)).toBeNull()
  })
})

describe('levelOf', () => {
  it('follows the percentage when the window lasts', () => {
    expect([69, 70, 89, 90].map((u) => levelOf(win(u, 299), NOW, NOW))).toEqual(['ok', 'warn', 'warn', 'err'])
  })
  it('warns of an early end only from 25 %', () => {
    expect(levelOf(win(24, 30), NOW, NOW)).toBe('ok')
    expect(levelOf(win(25, 30), NOW, NOW)).toBe('warn')
  })
})

describe('a window whose reset has passed', () => {
  const w: LimitWindow = { id: 'old', minutes: 300, utilization: 95, resetsAt: at(26, 9) }
  it('raises nothing and gives no room', () => {
    expect(hasReset(w, NOW)).toBe(true)
    expect(elapsedPct(w, NOW)).toBeNull()
    expect(paceOf(w, NOW, NOW)).toBeNull()
    expect(levelOf(w, NOW, NOW)).toBe('ok')
    expect(summarize([tool('codex', [w])], NOW).kind).not.toBe('alert')
    const s = summarize([tool('claude', [win(95, 200)]), tool('codex', [w])], NOW)
    expect(s.kind === 'alert' && s.room).toEqual([])
  })
})

describe('a reading that ages on screen', () => {
  // 62 % read at 16:20, resets 19:40: at that rate it runs out about 17:21.
  const w: LimitWindow = { id: 's', minutes: 300, utilization: 62, resetsAt: at(26, 19, 40) }
  const later = (min: number) => NOW + min * MIN

  it('keeps its estimate and its warning, however long ago it was read', () => {
    const first = paceOf(w, NOW, NOW)
    for (const min of [30, 60, 90, 190]) {
      expect(paceOf(w, later(min), NOW)).toEqual(first)
      expect(levelOf(w, later(min), NOW)).toBe('warn')
      const s = summarize([tool('codex', [w])], later(min))
      expect(s).toMatchObject({ kind: 'alert', window: { id: 's' } })
    }
  })

  it('still moves the mark and still ends at the reset', () => {
    expect(elapsedPct(w, later(60))!).toBeGreaterThan(elapsedPct(w, NOW)!)
    expect(paceOf(w, later(201), NOW)).toBeNull()
    expect(levelOf(w, later(201), NOW)).toBe('ok')
  })

  it('puts a limit known to be used up before one that may be', () => {
    const near: LimitWindow = { ...w, id: 'near', utilization: 95 }
    const full: LimitWindow = { ...w, id: 'full', utilization: 100 }
    expect(summarize([tool('codex', [near]), tool('claude', [full])], later(120))).toMatchObject({ window: { id: 'full' } })
  })
})

describe('toRenew', () => {
  it('asks again only where a new reading can come without the user', () => {
    expect(toRenew({ claude: [tool('claude', [])], codex: [tool('codex', [])], gemini: [tool('gemini', [], { state: 'failed' })] })).toEqual(['codex', 'gemini'])
    expect(toRenew({ codex: [tool('codex', [], { state: 'signed-out' })], gemini: [tool('gemini', [], { state: 'not-installed' })] })).toEqual([])
    expect(toRenew({ codex: [tool('codex', [], { state: 'signed-out' }), tool('codex', [])] })).toEqual(['codex'])
    expect(toRenew({})).toEqual([])
  })
})

describe('summarize', () => {
  it('puts the level first, then the earliest end, then the percentage', () => {
    const red = win(92, 299, 300, 'red')
    const soon = win(60, 100, 300, 'soon')
    const later = win(50, 100, 300, 'later')
    const s = summarize([tool('codex', [soon]), tool('claude', [red])], NOW)
    expect(s).toMatchObject({ kind: 'alert', level: 'err', window: { id: 'red' } })
    expect(summarize([tool('codex', [later]), tool('claude', [soon])], NOW)).toMatchObject({ window: { id: 'soon' } })
    const a = win(71, 299, 300, 'a')
    const b = win(80, 299, 300, 'b')
    expect(summarize([tool('codex', [a, b])], NOW)).toMatchObject({ window: { id: 'b' }, endsAt: null })
    // One that will run out comes before one that will not, whatever their percentages.
    expect(summarize([tool('codex', [b, soon])], NOW)).toMatchObject({ window: { id: 'soon' } })
  })

  it('puts a limit that is already used up before one that still has some left', () => {
    const s = summarize([tool('codex', [win(95, 100, 300, 'nearly')]), tool('claude', [win(100, 100, 300, 'full')])], NOW)
    expect(s).toMatchObject({ window: { id: 'full' }, endsAt: null })
  })

  it('looks at every account, and counts room by the default one', () => {
    const other = tool('codex', [win(75, 299)], { accountId: 'b', isDefault: false })
    const s = summarize([tool('claude', [win(5, 100)]), tool('codex', [win(5, 100)]), other, tool('gemini', [win(5, 100)], { state: 'failed' })], NOW)
    expect(s).toMatchObject({ kind: 'alert', tool: { accountId: 'b' }, room: ['claude', 'codex'] })
  })

  it('is calm with good readings, and unknown with none', () => {
    expect(summarize([tool('claude', [win(5, 100)])], NOW)).toEqual({ kind: 'calm', partial: false })
    expect(summarize([tool('claude', [], { state: 'failed' }), tool('codex', [], { state: 'signed-out' })], NOW)).toEqual({ kind: 'unknown' })
    expect(summarize([], NOW)).toEqual({ kind: 'unknown' })
  })

  it('is unknown when every reading is older than its reset', () => {
    const old: LimitWindow = { id: 'old', minutes: 300, utilization: 5, resetsAt: at(26, 9) }
    expect(summarize([tool('codex', [old])], NOW)).toEqual({ kind: 'unknown' })
  })
})

describe('a calm summary', () => {
  const good = tool('claude', [win(5, 100)])
  const calm = (...more: ToolLimits[]) => {
    const s = summarize([good, ...more], NOW)
    return s.kind === 'calm' && s.partial
  }
  it('says so when a limit could not be read', () => {
    for (const state of ['failed', 'unclear', 'signed-out', 'rate-limited'] as const) expect(calm(tool('gemini', [], { state }))).toBe(true)
    expect(calm(tool('codex', [{ id: 'old', minutes: 300, utilization: 5, resetsAt: at(26, 9) }]))).toBe(true)
    expect(calm(tool('codex', [win(5, 100)]), tool('codex', [], { state: 'failed', accountId: 'b', isDefault: false }))).toBe(true)
  })
  it('does not when there is nothing to miss', () => {
    expect(calm(tool('codex', [], { state: 'not-installed' }))).toBe(false)
    expect(calm(tool('codex', []))).toBe(false)
    expect(calm(tool('codex', [win(5, 100)], { state: 'failed' }))).toBe(false)
    expect(calm(tool('codex', [win(5, 100)]), tool('codex', [], { state: 'signed-out', accountId: 'b', isDefault: false }))).toBe(false)
  })
})

describe('noteOf', () => {
  const kind = (w: LimitWindow) => noteOf(w, NOW, NOW)?.kind
  it('puts every warning in words, not only in the colour', () => {
    expect(kind(win(75, 299))).toBe('highLasts')
    expect(kind(win(92, 299))).toBe('nearLasts')
    // Too early in the window for a pace.
    expect(kind(win(75, 5))).toBe('high')
    expect(kind(win(92, 5))).toBe('near')
    expect(noteOf(win(62, 100), NOW, NOW)).toMatchObject({ kind: 'ends' })
  })
  it('keeps the rest as it was', () => {
    expect(kind(win(40, 200))).toBe('lasts')
    expect(kind(win(0, 100))).toBe('unused')
    expect(kind(win(100, 100))).toBe('usedUp')
    expect(kind(win(40, 5))).toBeUndefined()
    expect(kind({ id: 'old', minutes: 300, utilization: 95, resetsAt: at(26, 9) })).toBe('passed')
    expect(noteOf(win(62, 180), NOW, NOW - 100 * MIN)).toEqual({ kind: 'mayBeOver' })
  })
})

describe('accountToName', () => {
  it('names the account only when its CLI has several', () => {
    const personal = tool('codex', [], { accountName: 'Personal' })
    const work = tool('codex', [], { accountId: 'b', accountName: 'Work', isDefault: false })
    expect(accountToName(personal, [personal, tool('claude', [])])).toBeNull()
    expect(accountToName(personal, [personal, work])).toBe('Personal')
  })
})

describe('claudeLimits', () => {
  const acc = (over: Partial<AccountPlanUsage>): AccountPlanUsage => ({
    accountKey: 'acct:a',
    accountName: 'Personal',
    status: 'ok',
    fetchedAt: 1000,
    windows: [],
    ...over
  })
  const report = (accounts: AccountPlanUsage[], primary?: string): PlanUsageReport => ({ accounts, primary, generatedAt: 0 })

  it('gives the windows their length and the plan its name', () => {
    const [l] = claudeLimits(
      report([
        acc({
          accountIds: ['m1'],
          subscriptionType: 'max',
          rateLimitTier: 'default_claude_max_5x',
          windows: [
            { key: 'five_hour', label: 'Session', utilization: 62, resetsAt: at(26, 19, 40) },
            { key: 'seven_day', label: 'Week · all models', utilization: 41 },
            { key: 'seven_day_opus', label: 'Week · Opus', utilization: 28 },
            { key: 'other', label: 'Other', utilization: 1 }
          ]
        })
      ])
    )
    expect(l).toMatchObject({ provider: 'claude', accountId: 'm1', accountName: 'Personal', plan: 'Max 5x', state: 'ok', readAt: 1000 })
    expect(l.windows.map((w) => w.minutes)).toEqual([300, 10080, 10080, undefined])
    expect(l.windows[2].label).toBe('Week · Opus')
  })

  it('maps every status, and keeps the windows an old fetch left', () => {
    const windows = [{ key: 'five_hour', label: 'S', utilization: 3 }]
    const state = (status: AccountPlanUsage['status']) => claudeLimits(report([acc({ status, windows })]))[0]
    expect(state('unauthorized').state).toBe('signed-out')
    expect(state('no-credentials').state).toBe('signed-out')
    expect(state('rate-limited').state).toBe('rate-limited')
    expect(state('error').state).toBe('failed')
    expect(state('error').windows).toHaveLength(1)
    expect(claudeLimits(report([acc({ status: 'error' })]))[0].readAt).toBeNull()
  })

  it('dates kept windows by when they were read, not by the fetch that failed', () => {
    const windows = [{ key: 'five_hour', label: 'S', utilization: 3 }]
    expect(claudeLimits(report([acc({ status: 'error', stale: true, windows, fetchedAt: 9000, windowsAt: 2000 })]))[0].readAt).toBe(2000)
  })

  it('takes the primary account as the default, first in the list', () => {
    const l = claudeLimits(report([acc({}), acc({ accountKey: 'acct:b', isDefault: true })], 'acct:b'))
    expect(l.map((x) => [x.accountId, x.isDefault])).toEqual([
      ['default', true],
      ['acct:a', false]
    ])
  })

  it('keeps the default account first when its login expired and main fell back to another', () => {
    const l = claudeLimits(report([acc({ accountKey: 'acct:b', accountIds: ['b'] }), acc({ isDefault: true, status: 'unauthorized' })], 'acct:b'))
    expect(l.map((x) => [x.accountId, x.isDefault, x.state])).toEqual([
      ['default', true, 'signed-out'],
      ['b', false, 'ok']
    ])
  })

  it('leaves out logins that do not exist, unless there is nothing else to show', () => {
    const none = acc({ accountKey: 'path:x', status: 'no-credentials' })
    expect(claudeLimits(report([none, acc({})]))).toHaveLength(1)
    expect(claudeLimits(report([none]))).toHaveLength(1)
    expect(claudeLimits(report([none]))[0].isDefault).toBe(true)
  })
})
