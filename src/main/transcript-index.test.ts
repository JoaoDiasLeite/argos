import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import type { CodexSource } from './codex-data'

// Each "run" of the app is a fresh copy of the modules, the way a restart would be: the
// in-memory caches start empty and only the index file carries anything over.
type Run = {
  index: typeof import('./transcript-index')
  codex: typeof import('./codex-data')
}
async function startRun(indexFile: string, appVersion = '1.0.0'): Promise<Run> {
  vi.resetModules()
  const index = await import('./transcript-index')
  const codex = await import('./codex-data')
  await index.enableTranscriptIndex(indexFile, appVersion)
  return { index, codex }
}

const SESSION_A = '01a085ae-90a3-70c2-815d-7d542e1760f3'
const SESSION_B = '01a0a543-73f3-73c2-b1fb-86a2514b9d9a'
const LONG_OPENING = 'first words of the opening message ' + 'and more of it '.repeat(30)

let tmp: string
let home: string
let indexFile: string
let src: CodexSource
let runs: Run[] = []

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'argos-index-'))
  home = path.join(tmp, 'codex')
  indexFile = path.join(tmp, 'transcript-index.json')
  src = { id: 'codex', label: 'Codex', home, sessionsDir: path.join(home, 'sessions'), indexPath: path.join(home, 'i') }
  runs = []
})
afterEach(() => {
  for (const r of runs) r.index.disableTranscriptIndex()
  fs.rmSync(tmp, { recursive: true, force: true })
})

async function run(appVersion?: string): Promise<Run> {
  const r = await startRun(indexFile, appVersion)
  runs.push(r)
  return r
}

/** A rollout whose mtime is pinned, so a same-size rewrite keeps the stamp and only a
 *  re-read could notice the change. */
function writeRollout(sessionId: string, cwd: string, opening: string, reply = 'the reply'): string {
  const file = path.join(home, 'sessions', '2026', '09', '15', `rollout-2026-09-15T14-30-56-${sessionId}.jsonl`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const lines = [
    { type: 'session_meta', timestamp: '2026-09-15T13:30:56.000Z', payload: { id: sessionId, cwd } },
    { type: 'response_item', timestamp: '2026-09-15T13:31:00.000Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: opening }] } },
    { type: 'response_item', timestamp: '2026-09-15T13:32:00.000Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: reply }] } }
  ]
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  fs.utimesSync(file, 1_700_000_000, 1_700_000_000)
  return file
}

describe('the transcript index', () => {
  it('answers an unchanged transcript after a restart without reading it', async () => {
    const file = writeRollout(SESSION_A, 'C:\\dev\\one', 'hello there')
    const first = await run()
    expect((await first.codex.scanCodexRollouts(src, true))[0].cwd).toBe('C:\\dev\\one')
    expect((await first.codex.readSessionBody(file)).preview).toBe('hello there')
    first.index.saveTranscriptIndex()

    // Same size, same mtime, different words: only reading the file again could see them.
    writeRollout(SESSION_A, 'C:\\dev\\two', 'xxxxx there')
    const second = await run()
    expect((await second.codex.scanCodexRollouts(src, true))[0].cwd).toBe('C:\\dev\\one')
    expect((await second.codex.readSessionBody(file)).preview).toBe('hello there')
  })

  it('reads a transcript again once it has changed', async () => {
    const file = writeRollout(SESSION_A, 'C:\\dev\\one', 'hello there')
    const first = await run()
    await first.codex.readSessionBody(file)
    first.index.saveTranscriptIndex()

    fs.appendFileSync(file, JSON.stringify({ type: 'response_item', timestamp: '2026-09-15T13:33:00.000Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'more' }] } }) + '\n')
    const second = await run()
    expect((await second.codex.readSessionBody(file)).messageCount).toBe(3)
  })

  it('starts over from the transcripts when the saved copy is from another app version', async () => {
    const file = writeRollout(SESSION_A, 'C:\\dev\\one', 'hello there')
    const first = await run('1.0.0')
    await first.codex.readSessionBody(file)
    first.index.saveTranscriptIndex()

    writeRollout(SESSION_A, 'C:\\dev\\one', 'xxxxx there')
    const second = await run('1.1.0')
    expect((await second.codex.readSessionBody(file)).preview).toBe('xxxxx there')
  })

  it('ignores a damaged saved copy and replaces it', async () => {
    fs.writeFileSync(indexFile, '{"v":1,"app":"1.0.0","caches":{"codex-sessions":[["')
    const file = writeRollout(SESSION_A, 'C:\\dev\\one', 'hello there')
    const r = await run()
    expect((await r.codex.readSessionBody(file)).preview).toBe('hello there')
    r.index.saveTranscriptIndex()
    expect(JSON.parse(fs.readFileSync(indexFile, 'utf-8')).caches['codex-sessions']).toHaveLength(1)
  })

  it('forgets the transcripts that are gone from a folder it has just listed', async () => {
    const a = writeRollout(SESSION_A, 'C:\\dev\\one', 'hello there')
    const b = writeRollout(SESSION_B, 'C:\\dev\\one', 'second one')
    const r = await run()
    await r.codex.scanCodexRollouts(src, true)
    await r.codex.readSessionBody(b)
    fs.rmSync(b)
    await r.codex.scanCodexRollouts(src, true)
    r.index.saveTranscriptIndex()
    const saved = fs.readFileSync(indexFile, 'utf-8')
    expect(saved).toContain(JSON.stringify(a).slice(1, -1))
    expect(saved).not.toContain(SESSION_B)
  })

  it('keeps what it knows when the folder cannot be listed at all', async () => {
    const a = writeRollout(SESSION_A, 'C:\\dev\\one', 'hello there')
    const r = await run()
    await r.codex.scanCodexRollouts(src, true)
    await r.codex.readSessionBody(a)
    // A home that cannot be read (a distro not running) is not a home whose transcripts are gone.
    const away = { ...src, sessionsDir: path.join(tmp, 'not-there') }
    await r.codex.scanCodexRollouts(away, true)
    // Retried: on Windows a folder that was just read can refuse to go for a moment.
    fs.rmSync(path.join(home, 'sessions'), { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
    await r.codex.scanCodexRollouts(src, true)
    r.index.saveTranscriptIndex()
    expect(fs.readFileSync(indexFile, 'utf-8')).toContain(SESSION_A)
  })

  it('keeps no more of the conversation than the list shows', async () => {
    const file = writeRollout(SESSION_A, 'C:\\dev\\one', LONG_OPENING, 'a reply that is never listed')
    const r = await run()
    await r.codex.scanCodexRollouts(src, true)
    const body = await r.codex.readSessionBody(file)
    r.index.saveTranscriptIndex()
    const saved = fs.readFileSync(indexFile, 'utf-8')
    expect(saved).toContain(body.preview)
    expect(body.preview.length).toBeLessThan(LONG_OPENING.length)
    expect(saved).not.toContain(LONG_OPENING.trim())
    expect(saved).not.toContain('a reply that is never listed')
  })

  it('is written readable by its owner only, and atomically', async () => {
    const file = writeRollout(SESSION_A, 'C:\\dev\\one', 'hello there')
    const r = await run()
    await r.codex.readSessionBody(file)
    const writes: { file: string; mode: number }[] = []
    const renames: [string, string][] = []
    r.index.saveTranscriptIndex({
      writeFileSync: (f, data, opts) => {
        writes.push({ file: f, mode: opts.mode })
        fs.writeFileSync(f, data, opts)
      },
      renameSync: (from, to) => {
        renames.push([from, to])
        fs.renameSync(from, to)
      },
      unlinkSync: (f) => fs.unlinkSync(f)
    })
    expect(writes).toHaveLength(1)
    expect(writes[0].mode).toBe(0o600)
    expect(renames).toEqual([[writes[0].file, indexFile]])
    if (process.platform !== 'win32') expect(fs.statSync(indexFile).mode & 0o777).toBe(0o600)
  })

  it('reads and writes nothing until it is turned on', async () => {
    vi.resetModules()
    const index = await import('./transcript-index')
    const codex = await import('./codex-data')
    const file = writeRollout(SESSION_A, 'C:\\dev\\one', 'hello there')
    await codex.readSessionBody(file)
    index.saveTranscriptIndex()
    expect(fs.existsSync(indexFile)).toBe(false)
  })
})
