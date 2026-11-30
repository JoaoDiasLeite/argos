import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

// claude-data reaches the store, which imports electron; nothing here touches it.
vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() } }))

import { readTranscriptFile } from './claude-data'

let dir: string

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'argos-read-'))
})

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const turn = (role: 'user' | 'assistant', text: string): string =>
  JSON.stringify({ type: role, timestamp: '2026-11-30T10:00:00Z', message: { content: [{ type: 'text', text }] } })

describe('readTranscriptFile', () => {
  it('reads a whole transcript as complete', async () => {
    const f = path.join(dir, 'ok.jsonl')
    fs.writeFileSync(f, [turn('user', 'hi'), turn('assistant', 'hello')].join('\n') + '\n', 'utf-8')
    const r = await readTranscriptFile(f)
    expect(r.complete).toBe(true)
    expect(r.messages.map((m) => m.text)).toEqual(['hi', 'hello'])
  })

  it('says so when the read fails, instead of passing it off as a short transcript', async () => {
    // A directory where the file should be: it exists, and reading it fails (EISDIR),
    // the way a `\\wsl.localhost` read can fail after the file was found.
    const f = path.join(dir, 'broken.jsonl')
    fs.mkdirSync(f)
    const r = await readTranscriptFile(f)
    expect(r.complete).toBe(false)
    expect(r.messages).toEqual([])
  })

  it('treats a file that vanished after it was found as a failed read, not an empty chat', async () => {
    const r = await readTranscriptFile(path.join(dir, 'gone.jsonl'))
    expect(r.complete).toBe(false)
    expect(r.messages).toEqual([])
  })
})
