import { describe, expect, it } from 'vitest'
import {
  FileWindowState,
  HOUR,
  SESSION,
  UsageEvent,
  WEEK,
  parseWindowStates,
  planRead,
  pruneEvents,
  takeLines,
  windowsCheckDue,
  windowsFrom
} from './usage-windows-pure'

const NOW = Date.UTC(2026, 11, 11, 12, 0, 0)
const ev = (ts: number, costUsd: number, key: string | null = null, tokens = 10): UsageEvent => ({ ts, costUsd, tokens, key })

describe('windowsFrom', () => {
  it('counts an event exactly at each bound, and not one millisecond past it', () => {
    const w = windowsFrom(
      [[ev(NOW - HOUR, 1), ev(NOW - HOUR - 1, 2), ev(NOW - SESSION, 4), ev(NOW - SESSION - 1, 8), ev(NOW - WEEK, 16), ev(NOW - WEEK - 1, 32)]],
      NOW
    )
    expect(w.hour.costUsd).toBe(1)
    expect(w.session.costUsd).toBe(1 + 2 + 4)
    expect(w.week.costUsd).toBe(1 + 2 + 4 + 8 + 16)
    expect(w.week.tokens).toBe(50)
  })

  it('uses the clock it is given: the same events age out of the hour as time passes', () => {
    const files = [[ev(NOW - 10 * 60_000, 3)]]
    expect(windowsFrom(files, NOW).hour.costUsd).toBe(3)
    expect(windowsFrom(files, NOW + 51 * 60_000).hour.costUsd).toBe(0)
    expect(windowsFrom(files, NOW + 51 * 60_000).session.costUsd).toBe(3)
  })

  it('counts a response logged in several files once, whatever the order', () => {
    // The re-logged copy carries a later time; the earliest one is when it was made.
    const a = [ev(NOW - HOUR - 5, 7, 'msg_1'), ev(NOW - 60_000, 1, 'msg_2')]
    const b = [ev(NOW - 60_000, 7, 'msg_1'), ev(NOW - 60_000, 1, 'msg_2')]
    for (const files of [[a, b], [b, a], [[...a].reverse(), [...b].reverse()]]) {
      const w = windowsFrom(files, NOW)
      expect(w.hour.costUsd).toBe(1)
      expect(w.session.costUsd).toBe(8)
    }
  })

  it('never merges events without a key, and ignores events without a time', () => {
    const w = windowsFrom([[ev(NOW - 1, 1), ev(NOW - 1, 1), ev(0, 99, 'k')]], NOW)
    expect(w.hour.costUsd).toBe(2)
  })

  it('counts a timestamp ahead of the clock in every window', () => {
    const w = windowsFrom([[ev(NOW + 5_000, 1)]], NOW)
    expect([w.hour.costUsd, w.session.costUsd, w.week.costUsd]).toEqual([1, 1, 1])
  })
})

describe('pruneEvents', () => {
  it('drops only what no window can reach, and keeps the same array when nothing goes', () => {
    const keep = [ev(NOW - WEEK, 1), ev(NOW, 1)]
    expect(pruneEvents(keep, NOW)).toBe(keep)
    expect(pruneEvents([ev(NOW - WEEK - 1, 1), ev(NOW, 2)], NOW)).toEqual([ev(NOW, 2)])
  })
})

describe('planRead', () => {
  const prev: FileWindowState = { mtimeMs: NOW - 1000, size: 500, consumed: 480, tail: 'x', events: [], pending: [] }
  it('skips a file untouched for longer than a week, read before or not', () => {
    expect(planRead(undefined, { mtimeMs: NOW - WEEK - 1, size: 9 }, NOW)).toEqual({ kind: 'skip' })
    expect(planRead(prev, { mtimeMs: NOW - WEEK - 1, size: 500 }, NOW)).toEqual({ kind: 'skip' })
  })
  it('reads a new file whole and keeps an unchanged one', () => {
    expect(planRead(undefined, { mtimeMs: NOW, size: 9 }, NOW)).toEqual({ kind: 'full' })
    expect(planRead(prev, { mtimeMs: prev.mtimeMs, size: prev.size }, NOW)).toEqual({ kind: 'keep' })
  })
  it('reads from the last complete line when the file changed but did not shrink below it', () => {
    expect(planRead(prev, { mtimeMs: NOW, size: 900 }, NOW)).toEqual({ kind: 'append', from: 480 })
    expect(planRead(prev, { mtimeMs: NOW, size: 480 }, NOW)).toEqual({ kind: 'append', from: 480 })
  })
  it('reads a file that shrank below what was read again from the start', () => {
    expect(planRead(prev, { mtimeMs: NOW, size: 100 }, NOW)).toEqual({ kind: 'full' })
    expect(planRead({ ...prev, consumed: 0 }, { mtimeMs: NOW, size: 900 }, NOW)).toEqual({ kind: 'full' })
  })
})

describe('takeLines', () => {
  it('returns complete lines and leaves the unfinished one', () => {
    const buf = Buffer.from('{"a":1}\r\n{"b":"é"}\n{"c"')
    const { lines, used } = takeLines(buf)
    expect(lines).toEqual(['{"a":1}', '{"b":"é"}'])
    expect(buf.subarray(used).toString()).toBe('{"c"')
    expect(takeLines(Buffer.from('no newline'))).toEqual({ lines: [], used: 0 })
  })
})

describe('windowsCheckDue', () => {
  it('is due before the first check, after the interval, and if the clock went back', () => {
    expect(windowsCheckDue(0, NOW, 30_000)).toBe(true)
    expect(windowsCheckDue(NOW - 29_999, NOW, 30_000)).toBe(false)
    expect(windowsCheckDue(NOW - 30_000, NOW, 30_000)).toBe(true)
    expect(windowsCheckDue(NOW + 1000, NOW, 30_000)).toBe(true)
  })
})

describe('parseWindowStates', () => {
  const good = { mtimeMs: 1, size: 2, consumed: 2, tail: 'AA==', events: [ev(5, 1, 'k')], pending: [] }
  it('reads back what was saved, for the current version only', () => {
    const m = parseWindowStates({ v: 1, files: { 'a.jsonl': good } }, 1)
    expect(m.get('a.jsonl')).toEqual(good)
    expect(parseWindowStates({ v: 0, files: { 'a.jsonl': good } }, 1).size).toBe(0)
    expect(parseWindowStates(null, 1).size).toBe(0)
  })
  it('drops a malformed file entry and keeps the rest', () => {
    const m = parseWindowStates(
      { v: 1, files: { 'a.jsonl': good, 'b.jsonl': { ...good, events: [{ ts: 'x' }] }, 'c.jsonl': 7 } },
      1
    )
    expect([...m.keys()]).toEqual(['a.jsonl'])
  })
})
