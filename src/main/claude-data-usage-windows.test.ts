import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() } }))

import { updateWindowFile } from './claude-data'
import { HOUR, WEEK, parseWindowStates } from './usage-windows-pure'

let dir: string
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'argos-usagewin-'))
})
afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const NOW = Date.UTC(2026, 11, 11, 12, 0, 0)
const reply = (id: string, minutesAgo: number, out = 100): string =>
  JSON.stringify({
    type: 'assistant',
    timestamp: new Date(NOW - minutesAgo * 60_000).toISOString(),
    message: { id, model: 'claude-test', usage: { input_tokens: 1, output_tokens: out } }
  })
const user = (text: string): string => JSON.stringify({ type: 'user', message: { content: text } })

const stamp = (f: string): { mtimeMs: number; size: number } => {
  const st = fs.statSync(f)
  return { mtimeMs: st.mtimeMs, size: st.size }
}
/** Pin the mtime inside the week, so the file counts at NOW. */
const touch = (f: string, secondsAgo: number): void => {
  const t = (NOW - secondsAgo * 1000) / 1000
  fs.utimesSync(f, t, t)
}

describe('usage window events per transcript', () => {
  it('reads only what was appended after the last read', async () => {
    const f = path.join(dir, 'append.jsonl')
    fs.writeFileSync(f, [user('hi'), reply('m1', 5)].join('\n') + '\n')
    touch(f, 60)
    const first = await updateWindowFile(f, undefined, stamp(f), NOW)
    expect(first?.events.map((e) => e.key)).toEqual(['m1'])

    // Stand-in for what was read: if the old part were read again it would show m1 back.
    const marked = { ...first!, events: [{ ...first!.events[0], key: 'kept' }] }
    fs.appendFileSync(f, reply('m2', 1) + '\n')
    touch(f, 30)
    const second = await updateWindowFile(f, marked, stamp(f), NOW)
    expect(second?.events.map((e) => e.key)).toEqual(['kept', 'm2'])
    expect(second?.consumed).toBe(fs.statSync(f).size)
  })

  it('after a restart, a saved state is reused without reading the file, and appends still work', async () => {
    const f = path.join(dir, 'restart.jsonl')
    fs.writeFileSync(f, reply('m1', 5) + '\n')
    touch(f, 60)
    const first = await updateWindowFile(f, undefined, stamp(f), NOW)
    // Saved and loaded back the way the app does it across a restart.
    const loaded = parseWindowStates(JSON.parse(JSON.stringify({ v: 1, files: { [f]: first } })), 1).get(f)!
    expect(loaded).toEqual(first)
    expect(await updateWindowFile(f, loaded, stamp(f), NOW)).toBe(loaded)
    fs.appendFileSync(f, reply('m2', 1) + '\n')
    touch(f, 30)
    const next = await updateWindowFile(f, loaded, stamp(f), NOW)
    expect(next?.events.map((e) => e.key)).toEqual(['m1', 'm2'])
  })

  it('keeps the same state when the file has not changed', async () => {
    const f = path.join(dir, 'same.jsonl')
    fs.writeFileSync(f, reply('m1', 5) + '\n')
    touch(f, 60)
    const first = await updateWindowFile(f, undefined, stamp(f), NOW)
    expect(await updateWindowFile(f, first!, stamp(f), NOW)).toBe(first)
  })

  it('reads a file again from the start when it changed after it was aggregated', async () => {
    const f = path.join(dir, 'rewrite.jsonl')
    fs.writeFileSync(f, [reply('m1', 5, 100), reply('m2', 4)].join('\n') + '\n')
    touch(f, 60)
    const first = await updateWindowFile(f, undefined, stamp(f), NOW)
    // Rewritten, then grown: the bytes before the old end differ, so appending would be wrong.
    fs.writeFileSync(f, [reply('m1', 5, 9999), reply('m9', 4), reply('m3', 1)].join('\n') + '\n')
    touch(f, 30)
    const second = await updateWindowFile(f, first!, stamp(f), NOW)
    expect(second?.events.map((e) => [e.key, e.tokens])).toEqual([
      ['m1', 10000],
      ['m9', 101],
      ['m3', 101]
    ])
  })

  it('counts a last line still without its newline, then once it is finished', async () => {
    const f = path.join(dir, 'partial.jsonl')
    const line = reply('m2', 1)
    fs.writeFileSync(f, reply('m1', 5) + '\n' + line.slice(0, 20))
    touch(f, 60)
    const half = await updateWindowFile(f, undefined, stamp(f), NOW)
    expect(half?.events.map((e) => e.key)).toEqual(['m1'])
    expect(half?.pending).toEqual([])
    fs.appendFileSync(f, line.slice(20))
    touch(f, 50)
    const whole = await updateWindowFile(f, half!, stamp(f), NOW)
    expect(whole?.events.map((e) => e.key)).toEqual(['m1'])
    expect(whole?.pending.map((e) => e.key)).toEqual(['m2'])
    fs.appendFileSync(f, '\n')
    touch(f, 40)
    const done = await updateWindowFile(f, whole!, stamp(f), NOW)
    expect(done?.events.map((e) => e.key)).toEqual(['m1', 'm2'])
    expect(done?.pending).toEqual([])
  })

  it('skips a transcript not written for longer than a week, and drops events that aged out', async () => {
    const f = path.join(dir, 'old.jsonl')
    fs.writeFileSync(f, reply('m1', 5) + '\n')
    touch(f, WEEK / 1000 + 1)
    expect(await updateWindowFile(f, undefined, stamp(f), NOW)).toBeNull()

    // Written a minute ago, holding one reply from two days ago and one from just now.
    fs.writeFileSync(f, [reply('m1', 2 * 24 * 60), reply('m2', 1)].join('\n') + '\n')
    touch(f, 60)
    const fresh = await updateWindowFile(f, undefined, stamp(f), NOW)
    expect(fresh?.events).toHaveLength(2)
    // Unchanged, six days on: the file is still inside the week, the older reply is not.
    const later = await updateWindowFile(f, fresh!, stamp(f), NOW + 6 * 24 * HOUR)
    expect(later?.events.map((e) => e.key)).toEqual(['m2'])
    // A week after it was last written, nothing in it can count.
    expect(await updateWindowFile(f, fresh!, stamp(f), NOW + WEEK)).toBeNull()
  })
})
