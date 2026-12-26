import { describe, expect, it } from 'vitest'
import type { ToolLimits } from '../shared/ipc-contract'
import { codexBadge, codexReadingFrom, keepLastGood } from './codex-usage-pure'

const answer = (rateLimits: unknown) => ({ result: { rateLimits } })

describe('codexReadingFrom', () => {
  it('reads the one 30-day window of a Free plan', () => {
    const r = codexReadingFrom(
      answer({
        primary: { usedPercent: 0, windowDurationMins: 43200, resetsAt: 1800381077 },
        secondary: null,
        planType: 'free'
      })
    )
    expect(r).toEqual({
      state: 'ok',
      plan: 'free',
      windows: [{ id: 'primary', utilization: 0, minutes: 43200, resetsAt: new Date(1800381077 * 1000).toISOString() }]
    })
  })

  it('reads both windows, primary first', () => {
    const r = codexReadingFrom(
      answer({
        secondary: { usedPercent: 29, windowDurationMins: 10080, resetsAt: 1800381077 },
        primary: { usedPercent: 18, windowDurationMins: 300, resetsAt: 1800381077 }
      })
    )
    expect(r.state === 'ok' && r.windows.map((w) => [w.id, w.minutes, w.utilization])).toEqual([
      ['primary', 300, 18],
      ['secondary', 10080, 29]
    ])
  })

  it('keeps a window with no length or reset, and drops one with no percentage', () => {
    const r = codexReadingFrom(answer({ primary: { usedPercent: 7 }, secondary: { windowDurationMins: 10080 } }))
    expect(r).toEqual({ state: 'ok', windows: [{ id: 'primary', utilization: 7 }] })
  })

  it('tells signed out from any other error', () => {
    const error = { code: -32600, message: 'codex account authentication required to read rate limits' }
    expect(codexReadingFrom({ error })).toEqual({ state: 'signed-out' })
    expect(codexReadingFrom({ error: { code: -32603, message: 'boom' } })).toEqual({ state: 'failed' })
  })

  it('is a failure when the answer has no rate limits', () => {
    expect(codexReadingFrom({ result: {} })).toEqual({ state: 'failed' })
    expect(codexReadingFrom({ result: null })).toEqual({ state: 'failed' })
  })
})

describe('codexBadge', () => {
  it('is the primary window, in the shape the badge had', () => {
    const r = codexReadingFrom(
      answer({
        primary: { usedPercent: 18, windowDurationMins: 300, resetsAt: 1800381077 },
        secondary: { usedPercent: 90 },
        planType: 'plus'
      })
    )
    expect(codexBadge(r)).toEqual({
      utilization: 18,
      windowMinutes: 300,
      resetsAt: new Date(1800381077 * 1000).toISOString(),
      planType: 'plus'
    })
  })

  it('is null without a primary window or a good reading', () => {
    expect(codexBadge(codexReadingFrom(answer({ secondary: { usedPercent: 90 } })))).toBeNull()
    expect(codexBadge({ state: 'failed' })).toBeNull()
    expect(codexBadge({ state: 'signed-out' })).toBeNull()
  })
})

describe('keepLastGood', () => {
  const good: ToolLimits = {
    provider: 'codex',
    accountId: 'a',
    accountName: 'Work',
    isDefault: true,
    plan: 'plus',
    state: 'ok',
    readAt: 1000,
    windows: [{ id: 'primary', utilization: 18 }]
  }
  const next = (state: ToolLimits['state'], accountId = 'a'): ToolLimits => ({
    provider: 'codex',
    accountId,
    accountName: 'Renamed',
    isDefault: false,
    state,
    readAt: null,
    windows: []
  })

  it('keeps the earlier windows and their time after a failure', () => {
    expect(keepLastGood(good, next('failed'))).toEqual({
      ...next('failed'),
      plan: 'plus',
      readAt: 1000,
      windows: good.windows
    })
  })

  it('keeps nothing once signed out or not installed', () => {
    expect(keepLastGood(good, next('signed-out'))).toEqual(next('signed-out'))
    expect(keepLastGood(good, next('not-installed'))).toEqual(next('not-installed'))
  })

  it('never gives one account the reading of another', () => {
    expect(keepLastGood(good, next('failed', 'b'))).toEqual(next('failed', 'b'))
    expect(keepLastGood(undefined, next('failed'))).toEqual(next('failed'))
  })
})
