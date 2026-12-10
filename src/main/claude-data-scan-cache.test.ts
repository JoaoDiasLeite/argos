import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() } }))

import { clearPeekCache, clearSearchMemo, peekFile, searchTranscriptFile } from './claude-data'
import { clearSessionBodyCache, readSessionBody } from './codex-data'

let dir: string
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'argos-scancache-'))
})
afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})
beforeEach(() => {
  clearSearchMemo()
  clearPeekCache()
  clearSessionBodyCache()
})

const turn = (role: 'user' | 'assistant', text: string): string =>
  JSON.stringify({ type: role, timestamp: '2026-11-30T10:00:00Z', message: { content: [{ type: 'text', text }] } })

/** Write `lines`, then pin the mtime to a whole second so a same-size rewrite keeps the stamp. */
function writePinned(file: string, lines: string[]): fs.Stats {
  fs.writeFileSync(file, lines.join('\n') + '\n')
  fs.utimesSync(file, 1_700_000_000, 1_700_000_000)
  return fs.statSync(file)
}

describe('searching a transcript', () => {
  it('does not read an unchanged file again for the same query', async () => {
    const f = path.join(dir, 'search-a.jsonl')
    const st = writePinned(f, [turn('user', 'deploy the app'), turn('assistant', 'done')])
    const first = await searchTranscriptFile(f, 'deploy', 'all', st)
    expect(first?.matches.matchCount).toBe(1)
    // Same size, same mtime, different words: only a re-read could notice.
    writePinned(f, [turn('user', 'xxxxxx the app'), turn('assistant', 'done')])
    expect(await searchTranscriptFile(f, 'deploy', 'all', fs.statSync(f))).toBe(first)
  })

  it('does not read an unchanged file for a longer query once a shorter one found nothing', async () => {
    const f = path.join(dir, 'search-b.jsonl')
    const st = writePinned(f, [turn('user', 'nothing to see'), turn('assistant', 'ok')])
    expect(await searchTranscriptFile(f, 'bu', 'all', st)).toBeNull()
    writePinned(f, [turn('user', 'build to see!!'), turn('assistant', 'ok')])
    expect(await searchTranscriptFile(f, 'build', 'all', fs.statSync(f))).toBeNull()
  })

  it('reads again once the file has changed', async () => {
    const f = path.join(dir, 'search-c.jsonl')
    const st = writePinned(f, [turn('user', 'hello')])
    expect(await searchTranscriptFile(f, 'deploy', 'all', st)).toBeNull()
    fs.appendFileSync(f, turn('assistant', 'deploy now') + '\n')
    const found = await searchTranscriptFile(f, 'deploy', 'all', fs.statSync(f))
    expect(found?.matches.matchCount).toBe(1)
  })

  it('stops a cancelled sweep and remembers nothing of it', async () => {
    const f = path.join(dir, 'search-d.jsonl')
    const st = writePinned(f, [turn('user', 'deploy'), turn('assistant', 'deploy')])
    const run = { lane: 'global', query: 'deploy', cancelled: true }
    expect(await searchTranscriptFile(f, 'deploy', 'all', st, run)).toBeUndefined()
    const found = await searchTranscriptFile(f, 'deploy', 'all', st)
    expect(found?.matches.matchCount).toBe(2)
  })

  it('counts every hit but keeps three snippets, as before', async () => {
    const f = path.join(dir, 'search-e.jsonl')
    const lines = Array.from({ length: 6 }, (_, i) => turn(i % 2 ? 'assistant' : 'user', `step ${i}: deploy`))
    const found = await searchTranscriptFile(f, 'deploy', 'all', writePinned(f, lines))
    expect(found?.matches.matchCount).toBe(6)
    expect(found?.matches.snippets).toHaveLength(3)
    expect(found?.matches.snippets[0].before).toContain('step 0')
  })
})

describe('peeking a transcript', () => {
  it('does not read an unchanged file again', async () => {
    const f = path.join(dir, 'peek-a.jsonl')
    writePinned(f, [turn('user', 'aaaa'), turn('assistant', 'one')])
    const first = await peekFile(f)
    expect(first.first).toBe('aaaa')
    writePinned(f, [turn('user', 'bbbb'), turn('assistant', 'one')])
    expect(await peekFile(f)).toBe(first)
  })

  it('reads again once the file has grown', async () => {
    const f = path.join(dir, 'peek-b.jsonl')
    writePinned(f, [turn('user', 'hi')])
    expect((await peekFile(f)).last).toBe('hi')
    fs.appendFileSync(f, turn('assistant', 'hello') + '\n')
    expect((await peekFile(f)).last).toBe('hello')
  })

  it('does not remember a read that failed', async () => {
    const f = path.join(dir, 'peek-broken.jsonl')
    fs.mkdirSync(f)
    const first = await peekFile(f)
    expect(await peekFile(f)).not.toBe(first)
  })
})

describe('listing a codex session', () => {
  const message = (role: string, text: string): string =>
    JSON.stringify({
      type: 'response_item',
      timestamp: '2026-11-30T10:00:00Z',
      payload: { type: 'message', role, content: [{ type: 'input_text', text }] }
    })

  it('does not read an unchanged rollout again', async () => {
    const f = path.join(dir, 'rollout-a.jsonl')
    writePinned(f, [message('user', 'aaaa'), message('assistant', 'ok')])
    const first = await readSessionBody(f)
    expect(first.messageCount).toBe(2)
    writePinned(f, [message('user', 'bbbb'), message('assistant', 'ok')])
    expect(await readSessionBody(f)).toBe(first)
  })

  it('reads again once the rollout has grown', async () => {
    const f = path.join(dir, 'rollout-b.jsonl')
    writePinned(f, [message('user', 'aaaa')])
    expect((await readSessionBody(f)).messageCount).toBe(1)
    fs.appendFileSync(f, message('assistant', 'more') + '\n')
    expect((await readSessionBody(f)).messageCount).toBe(2)
  })
})
