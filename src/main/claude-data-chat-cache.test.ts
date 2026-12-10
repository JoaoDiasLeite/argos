import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() } }))

import { readChatFile, clearChatFileCache } from './claude-data'

let dir: string
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'argos-chatcache-'))
})
afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})
beforeEach(() => clearChatFileCache())

const turn = (role: 'user' | 'assistant', text: string): string =>
  JSON.stringify({ type: role, timestamp: '2026-11-30T10:00:00Z', message: { content: [{ type: 'text', text }] } })

describe('readChatFile cache', () => {
  it('does not read an unchanged file again', async () => {
    const f = path.join(dir, 'a.jsonl')
    fs.writeFileSync(f, [turn('user', 'aaaa'), turn('assistant', 'one')].join('\n') + '\n')
    // A whole-second mtime, so restoring it later is exact.
    fs.utimesSync(f, 1_700_000_000, 1_700_000_000)
    const first = await readChatFile(f)
    // Same size, same mtime, different bytes: only a re-read could notice.
    fs.writeFileSync(f, [turn('user', 'bbbb'), turn('assistant', 'one')].join('\n') + '\n')
    fs.utimesSync(f, 1_700_000_000, 1_700_000_000)
    const second = await readChatFile(f)
    expect(second).toBe(first)
    expect(second.preview).toBe('aaaa')
  })

  it('reads again once the file has grown', async () => {
    const f = path.join(dir, 'b.jsonl')
    fs.writeFileSync(f, turn('user', 'hi') + '\n')
    const first = await readChatFile(f)
    expect(first.messageCount).toBe(1)
    fs.appendFileSync(f, turn('assistant', 'hello') + '\n')
    const second = await readChatFile(f)
    expect(second.messageCount).toBe(2)
    expect(second.lastText).toBe('hello')
  })

  it('does not remember a read that failed', async () => {
    const f = path.join(dir, 'broken.jsonl')
    fs.mkdirSync(f)
    const first = await readChatFile(f)
    expect(first.complete).toBe(false)
    const second = await readChatFile(f)
    expect(second).not.toBe(first)
  })
})
