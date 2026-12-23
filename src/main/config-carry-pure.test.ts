import { describe, it, expect } from 'vitest'
import { carriedKeys, forgetCarried, withCarried } from './config-carry-pure'

describe('carriedKeys', () => {
  it('keeps what a section had on disk and its loaded form left out', () => {
    const raw = {
      ui: { theme: 'dark', language: 'fr', newer: 1 },
      ops: { reportsDir: 'C:\\r', future: { a: 1 } },
      companion: { walk: true, mood: 'calm' }
    }
    const loaded = { ui: { theme: 'dark', mode: 'dark' }, ops: { reportsDir: 'C:\\r' }, companion: { walk: true } }
    expect(carriedKeys(raw, loaded)).toEqual({
      ui: { language: 'fr', newer: 1 },
      ops: { future: { a: 1 } },
      companion: { mood: 'calm' }
    })
  })

  it('does not carry keys dropped on purpose, nor sections that are not objects', () => {
    expect(carriedKeys({ ui: { workMode: 'chat', defaultChatView: 'x' }, ops: 'nonsense', providers: [true] }, { ui: {} })).toEqual({})
  })

  it('carries the limits a newer build wrote, now that only the three known ones are loaded', () => {
    expect(carriedKeys({ limits: { hourUsd: 1, monthUsd: 40 } }, { limits: { hourUsd: 1, sessionUsd: 0, weekUsd: 0 } })).toEqual({
      limits: { monthUsd: 40 }
    })
  })

  it('carries nothing from top-level keys (they are kept as they are)', () => {
    expect(carriedKeys({ futureTopLevel: true }, {})).toEqual({})
  })
})

describe('withCarried', () => {
  it('writes carried keys under what this build holds', () => {
    const config = { ui: { theme: 'light' }, ops: {}, other: 1 }
    expect(withCarried(config, { ui: { language: 'fr', theme: 'dark' }, ops: { future: 2 } })).toEqual({
      ui: { language: 'fr', theme: 'light' },
      ops: { future: 2 },
      other: 1
    })
  })

  it('leaves the config alone when nothing is carried', () => {
    const config = { ui: { theme: 'light' } }
    expect(withCarried(config, {})).toEqual(config)
  })
})

describe('forgetCarried', () => {
  it('drops the keys the user set in this build', () => {
    expect(forgetCarried({ ui: { language: 'fr', newer: 1 } }, 'ui', ['language'])).toEqual({ ui: { newer: 1 } })
  })

  it('returns the same object when nothing changes', () => {
    const c = { ui: { newer: 1 } }
    expect(forgetCarried(c, 'ui', ['language'])).toBe(c)
    expect(forgetCarried(c, 'ops', ['reportsDir'])).toBe(c)
  })
})
