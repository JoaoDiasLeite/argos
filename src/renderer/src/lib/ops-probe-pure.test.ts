import { describe, expect, it } from 'vitest'
import {
  nextProbe,
  PROBE_FAIL_TTL_MS,
  PROBE_MAX_CONCURRENT,
  PROBE_OK_TTL_MS,
  shouldProbe,
  takeProbes,
  type ProbeEntry
} from './ops-probe-pure'

const ok = (at: number): ProbeEntry => ({ state: 'ok', at })
const bad = (at: number): ProbeEntry => ({ state: 'error', at })

describe('shouldProbe', () => {
  it('probes a server that was never checked when it is chosen', () => {
    expect(shouldProbe(1000, undefined, 'select')).toBe(true)
    expect(shouldProbe(1000, { state: 'idle' }, 'select')).toBe(true)
  })
  it('reuses a good answer for 60 s and probes again after', () => {
    expect(shouldProbe(1000 + PROBE_OK_TTL_MS - 1, ok(1000), 'select')).toBe(false)
    expect(shouldProbe(1000 + PROBE_OK_TTL_MS, ok(1000), 'select')).toBe(true)
  })
  it('reuses a failed answer for only 10 s', () => {
    expect(PROBE_FAIL_TTL_MS).toBeLessThan(PROBE_OK_TTL_MS)
    expect(shouldProbe(1000 + PROBE_FAIL_TTL_MS - 1, bad(1000), 'select')).toBe(false)
    expect(shouldProbe(1000 + PROBE_FAIL_TTL_MS, bad(1000), 'select')).toBe(true)
  })
  it('a Check press ignores the cache', () => {
    expect(shouldProbe(1001, ok(1000), 'check')).toBe(true)
    expect(shouldProbe(1001, bad(1000), 'check')).toBe(true)
  })
  it('never starts a second probe for a server already being checked', () => {
    expect(shouldProbe(1000, { state: 'checking' }, 'select')).toBe(false)
    expect(shouldProbe(1000, { state: 'checking', at: 1 }, 'check')).toBe(false)
  })
})

describe('nextProbe', () => {
  it('goes not-checked → checking → ok / failed', () => {
    const c = nextProbe(undefined, { type: 'start' })
    expect(c.state).toBe('checking')
    expect(nextProbe(c, { type: 'done', ok: true, now: 5 })).toEqual({ state: 'ok', at: 5 })
    expect(nextProbe(c, { type: 'done', ok: false, now: 6 })).toEqual({ state: 'error', at: 6 })
  })
  it('keeps the earlier answer time while rechecking, and ignores a stray result', () => {
    expect(nextProbe(ok(3), { type: 'start' })).toEqual({ state: 'checking', at: 3 })
    expect(nextProbe(ok(3), { type: 'done', ok: false, now: 9 })).toEqual(ok(3))
    expect(nextProbe(undefined, { type: 'done', ok: true, now: 9 })).toEqual({ state: 'idle' })
  })
})

describe('takeProbes', () => {
  it('starts at most the cap at once and keeps the rest queued', () => {
    const { start, rest } = takeProbes(['a', 'b', 'c', 'd', 'e'], new Set())
    expect(start).toEqual(['a', 'b', 'c'])
    expect(start.length).toBe(PROBE_MAX_CONCURRENT)
    expect(rest).toEqual(['d', 'e'])
  })
  it('counts the running ones against the cap', () => {
    expect(takeProbes(['c', 'd'], new Set(['a', 'b']))).toEqual({ start: ['c'], rest: ['d'] })
    expect(takeProbes(['d'], new Set(['a', 'b', 'c']))).toEqual({ start: [], rest: ['d'] })
  })
  it('never starts a server twice, running or repeated in the queue', () => {
    expect(takeProbes(['a', 'b', 'b'], new Set(['a']))).toEqual({ start: ['b'], rest: [] })
  })
})
