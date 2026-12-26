import { describe, expect, it } from 'vitest'
import { agyBadgeUsage, agyLimits, agyStatusFrom, parseAgyUsage, type AgyStatus } from './agy-usage-pure'

// `agy usage --json` as agy 1.5.23 printed it on 2026-12-03, with the descriptions cut.
const REAL = JSON.stringify({
  conversation_id: '',
  status: 'SUCCESS',
  response: 'Gemini Models\tWeekly Limit Remaining\t95%\t2026-12-09T20:15:40Z\n',
  duration_seconds: 0,
  num_turns: 0,
  usage: { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 },
  command: {
    name: 'usage',
    data: {
      description: 'Within each group, models share a weekly limit and a 5-hour limit.',
      groups: [
        {
          name: 'Gemini Models',
          description: 'Models within this group: Gemini 4 Neon',
          buckets: [
            {
              id: 'gemini-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 0.9490678906440735,
              reset_time: '2026-12-09T20:15:40Z'
            },
            { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1, reset_time: '2026-12-03T14:21:27Z' }
          ]
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
            { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }
          ]
        }
      ]
    }
  }
})

describe('parseAgyUsage', () => {
  it('reads the windows from under command.data, as used percent', () => {
    expect(parseAgyUsage(REAL)).toEqual([
      { id: 'gemini-weekly', group: 'Gemini Models', utilization: 5, resetsAt: '2026-12-09T20:15:40.000Z', windowMinutes: 10080 },
      { id: 'gemini-5h', group: 'Gemini Models', utilization: 0, resetsAt: '2026-12-03T14:21:27.000Z', windowMinutes: 300 },
      { id: '3p-weekly', group: 'Claude and GPT models', utilization: 0, windowMinutes: 10080 },
      { id: '3p-5h', group: 'Claude and GPT models', utilization: 0, windowMinutes: 300 }
    ])
  })

  it('drops the epoch an unused bucket carries as its reset time', () => {
    const windows = parseAgyUsage(REAL) ?? []
    expect(windows.filter((w) => w.id.startsWith('3p-')).every((w) => w.resetsAt === undefined)).toBe(true)
  })

  it('keeps the fraction inside 0 to 100', () => {
    const one = (remaining_fraction: unknown) =>
      parseAgyUsage(
        JSON.stringify({ status: 'SUCCESS', command: { data: { groups: [{ name: 'g', buckets: [{ id: 'gemini-5h', remaining_fraction }] }] } } })
      )
    expect(one(-0.4)?.[0].utilization).toBe(100)
    expect(one(1.7)?.[0].utilization).toBe(0)
    expect(one(0.004)?.[0].utilization).toBe(100)
    expect(one('half')).toEqual([])
    expect(one(Number.NaN)).toEqual([])
  })

  it('skips text printed before the object', () => {
    expect(parseAgyUsage(`Fetching usage...\n${REAL}`)).toHaveLength(4)
  })

  it('is null for anything that is not the answer', () => {
    expect(parseAgyUsage('')).toBeNull()
    expect(parseAgyUsage('Error: not signed in')).toBeNull()
    expect(parseAgyUsage('{"status":"SUCCESS"')).toBeNull()
    expect(parseAgyUsage('{"status":"ERROR","error":"x"}')).toBeNull()
    expect(parseAgyUsage('{"status":"SUCCESS","command":{"name":"usage"}}')).toBeNull()
    // Groups at the root, where they are not.
    expect(parseAgyUsage('{"status":"SUCCESS","groups":[]}')).toBeNull()
  })

  it('leaves out a malformed group or bucket and keeps the rest', () => {
    const out = parseAgyUsage(
      JSON.stringify({
        status: 'SUCCESS',
        command: {
          data: {
            groups: [
              null,
              { name: 'no buckets' },
              { name: 'g', buckets: [null, { id: '' }, { remaining_fraction: 0.5 }, { id: 'gemini-5h', remaining_fraction: 0.25, window: 'daily' }] }
            ]
          }
        }
      })
    )
    expect(out).toEqual([{ id: 'gemini-5h', group: 'g', utilization: 75 }])
  })
})

describe('agyBadgeUsage', () => {
  it('is the Gemini five-hour window', () => {
    expect(agyBadgeUsage(parseAgyUsage(REAL) ?? [])).toEqual({ utilization: 0, resetsAt: '2026-12-03T14:21:27.000Z', windowMinutes: 300 })
  })

  it('falls back to the weekly window, and is null with neither', () => {
    expect(agyBadgeUsage([{ id: 'gemini-weekly', group: 'g', utilization: 40, windowMinutes: 10080 }])).toEqual({
      utilization: 40,
      windowMinutes: 10080
    })
    expect(agyBadgeUsage([{ id: '3p-5h', group: 'g', utilization: 40 }])).toBeNull()
    expect(agyBadgeUsage([])).toBeNull()
  })
})

describe('agyStatusFrom', () => {
  const good: AgyStatus = { installed: true, loggedIn: true, windows: [{ id: 'gemini-5h', group: 'g', utilization: 12 }] }

  it('is not installed when the binary is not found', () => {
    expect(agyStatusFrom({ notFound: true, exitedOk: false, stdout: '' }, good)).toEqual({ installed: false, loggedIn: false, windows: [] })
  })

  it('is signed in with its windows on a real answer', () => {
    const s = agyStatusFrom({ notFound: false, exitedOk: true, stdout: REAL }, null)
    expect(s.installed && s.loggedIn).toBe(true)
    expect(s.windows).toHaveLength(4)
    expect(s.stale).toBeUndefined()
  })

  it('stays signed in on a clean exit it cannot read, without windows', () => {
    expect(agyStatusFrom({ notFound: false, exitedOk: true, stdout: 'usage: 95% left' }, null)).toEqual({
      installed: true,
      loggedIn: true,
      windows: []
    })
  })

  it('keeps the last known answer, marked stale, when a run fails', () => {
    expect(agyStatusFrom({ notFound: false, exitedOk: false, stdout: '' }, good)).toEqual({ ...good, stale: true })
    const out: AgyStatus = { installed: true, loggedIn: false, windows: [] }
    expect(agyStatusFrom({ notFound: false, exitedOk: false, stdout: '' }, out)).toEqual({ ...out, stale: true })
  })

  it('shows not signed in when a run fails and nothing is known', () => {
    expect(agyStatusFrom({ notFound: false, exitedOk: false, stdout: 'network error' }, null)).toEqual({
      installed: true,
      loggedIn: false,
      windows: []
    })
    // What was known was "not installed": that says nothing about the login.
    expect(agyStatusFrom({ notFound: false, exitedOk: false, stdout: '' }, { installed: false, loggedIn: false, windows: [] })).toEqual({
      installed: true,
      loggedIn: false,
      windows: []
    })
  })
})

describe('agyLimits', () => {
  const windows = parseAgyUsage(REAL) ?? []

  it('passes on all four windows with their group and length', () => {
    const l = agyLimits({ installed: true, loggedIn: true, windows }, 1000)
    expect(l).toMatchObject({ provider: 'gemini', accountId: 'default', isDefault: true, state: 'ok', readAt: 1000 })
    expect(l.windows.map((w) => [w.id, w.group, w.minutes, w.utilization])).toEqual([
      ['gemini-weekly', 'Gemini Models', 10080, 5],
      ['gemini-5h', 'Gemini Models', 300, 0],
      ['3p-weekly', 'Claude and GPT models', 10080, 0],
      ['3p-5h', 'Claude and GPT models', 300, 0]
    ])
    expect(l.windows[0].resetsAt).toBe('2026-12-09T20:15:40.000Z')
    expect(l.windows[2]).not.toHaveProperty('resetsAt')
  })

  it('says not installed, and unclear when it is not known to be signed in', () => {
    expect(agyLimits({ installed: false, loggedIn: false, windows: [] }, null)).toMatchObject({ state: 'not-installed', windows: [], readAt: null })
    expect(agyLimits({ installed: true, loggedIn: false, windows: [] }, null)).toMatchObject({ state: 'unclear', windows: [], readAt: null })
    expect(agyLimits({ installed: true, loggedIn: false, stale: true, windows: [] }, null).state).toBe('unclear')
  })

  it('keeps the earlier windows and their time when the last run failed', () => {
    const l = agyLimits({ installed: true, loggedIn: true, stale: true, windows }, 500)
    expect(l.state).toBe('failed')
    expect(l.readAt).toBe(500)
    expect(l.windows).toHaveLength(4)
  })

  it('is a good reading with no windows after a clean run that listed none', () => {
    expect(agyLimits({ installed: true, loggedIn: true, windows: [] }, 1000)).toMatchObject({ state: 'ok', windows: [], readAt: 1000 })
  })
})
