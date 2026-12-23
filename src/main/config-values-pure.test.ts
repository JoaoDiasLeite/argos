import { describe, it, expect } from 'vitest'
import { cleanLimitsPatch, isModelId, loadLimits } from './config-values-pure'

const DEFAULTS = { hourUsd: 0, sessionUsd: 0, weekUsd: 0 }

describe('cleanLimitsPatch', () => {
  it('keeps the three limits when each is an amount of zero or more', () => {
    expect(cleanLimitsPatch({ hourUsd: 10, sessionUsd: 0, weekUsd: 150.5 })).toEqual({ hourUsd: 10, sessionUsd: 0, weekUsd: 150.5 })
  })

  it('drops a limit of the wrong type, negative or not finite, and keeps the others', () => {
    expect(cleanLimitsPatch({ hourUsd: 'lots', sessionUsd: -1, weekUsd: 20 })).toEqual({ weekUsd: 20 })
    expect(cleanLimitsPatch({ hourUsd: Number.NaN, sessionUsd: Number.POSITIVE_INFINITY, weekUsd: null })).toEqual({})
  })

  it('drops keys it does not know', () => {
    expect(cleanLimitsPatch({ hourUsd: 5, other: { x: 1 } })).toEqual({ hourUsd: 5 })
  })

  it('takes nothing from a value that is not an object', () => {
    for (const raw of [null, undefined, 'x', 3, [1, 2]]) expect(cleanLimitsPatch(raw)).toEqual({})
  })
})

describe('loadLimits', () => {
  it('reads valid limits and gives the default to the rest', () => {
    expect(loadLimits({ hourUsd: 4, sessionUsd: 'x', other: 1 }, DEFAULTS)).toEqual({ hourUsd: 4, sessionUsd: 0, weekUsd: 0 })
  })

  it('reads the defaults from a section that is not an object', () => {
    expect(loadLimits('abc', DEFAULTS)).toEqual(DEFAULTS)
    expect(loadLimits(undefined, DEFAULTS)).toEqual(DEFAULTS)
  })
})

describe('isModelId', () => {
  it('accepts the ids the catalog uses, and any an override file may add', () => {
    for (const id of ['claude-sonnet-5-5', 'gpt-5.6-sol', 'gemini-3.1-pro-preview', 'vendor/model:latest', 'My local model']) {
      expect(isModelId(id), id).toBe(true)
    }
  })

  it('refuses anything that is not a bounded line of text', () => {
    for (const v of ['', ' claude', 'claude ', 'line\nbreak', 'tab\there', 'x'.repeat(201), 42, null, undefined, { id: 'claude' }, ['claude']]) {
      expect(isModelId(v), String(v)).toBe(false)
    }
  })
})
