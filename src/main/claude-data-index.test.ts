import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'

// A fake home, so the local source is a temp folder and never the real ~/.claude.
const fake = vi.hoisted(() => ({ home: '' }))
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>()
  return { ...actual, homedir: () => fake.home }
})
vi.mock('electron', async () => {
  const os = await vi.importActual<typeof import('os')>('os')
  return { app: { getPath: () => os.tmpdir(), getVersion: () => '0.0.0' } }
})

type Run = {
  index: typeof import('./transcript-index')
  claude: typeof import('./claude-data')
}

// Each run reloads claude-data and everything it imports. The first load of that graph
// is compiled on the spot, which on a machine busy with the rest of the suite took longer
// than the default 5 s limit. Compile it once up front, and give each test room to reload.
vi.setConfig({ testTimeout: 60_000 })
beforeAll(async () => {
  await import('./claude-data')
}, 120_000)

const ENCODED = 'C--dev-proj'
let tmp: string
let projectDir: string
let indexFile: string
let runs: Run[] = []

beforeEach(async () => {
  const os = await vi.importActual<typeof import('os')>('os')
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'argos-cc-index-'))
  fake.home = path.join(tmp, 'home')
  projectDir = path.join(fake.home, '.claude', 'projects', ENCODED)
  fs.mkdirSync(projectDir, { recursive: true })
  indexFile = path.join(tmp, 'transcript-index.json')
  runs = []
})
afterEach(() => {
  for (const r of runs) r.index.disableTranscriptIndex()
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

/** A fresh copy of the modules, the way a restart would be, with the index turned on. */
async function run(): Promise<Run> {
  vi.resetModules()
  const index = await import('./transcript-index')
  const claude = await import('./claude-data')
  // Never list anything but the temp folder.
  if (!claude.localSource().projectsDir.startsWith(tmp)) throw new Error('not the fake home')
  await index.enableTranscriptIndex(indexFile, '0.0.0')
  const r = { index, claude }
  runs.push(r)
  return r
}

/** A transcript with a pinned mtime, so a same-size rewrite keeps the stamp. */
function writeTranscript(sessionId: string, opening: string): string {
  const file = path.join(projectDir, `${sessionId}.jsonl`)
  const lines = [
    { type: 'user', timestamp: '2026-11-30T10:00:00Z', cwd: 'C:\\dev\\proj', message: { role: 'user', content: opening } },
    { type: 'assistant', timestamp: '2026-11-30T10:00:05Z', message: { model: 'claude-x', content: [{ type: 'text', text: 'a reply' }] } }
  ]
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  fs.utimesSync(file, 1_700_000_000, 1_700_000_000)
  return file
}

describe('session lists across a restart', () => {
  it('answer an unchanged transcript from the saved index', async () => {
    writeTranscript('aaaa1111', 'deploy the app please')
    const first = await run()
    expect((await first.claude.listSessions('local', ENCODED))[0].preview).toBe('deploy the app please')
    first.index.saveTranscriptIndex()

    // Same size, same mtime, different words: only a re-read could see them.
    writeTranscript('aaaa1111', 'xxxxxx the app please')
    const second = await run()
    const [s] = await second.claude.listSessions('local', ENCODED)
    expect(s.preview).toBe('deploy the app please')
    expect(s.messageCount).toBe(2)
    expect(s.model).toBe('claude-x')
  })

  it('keep the artifacts a session made', async () => {
    const file = writeTranscript('aaaa1111', 'make a page')
    const url = 'https://claude.ai/artifact/AbC123'
    const call = { type: 'tool_use', id: 't1', name: 'Artifact', input: { title: 'A page' } }
    const result = { type: 'tool_result', tool_use_id: 't1', content: `Published at ${url}` }
    const more = [
      { type: 'assistant', timestamp: '2026-11-30T10:01:00Z', message: { model: 'claude-x', content: [call] } },
      { type: 'user', timestamp: '2026-11-30T10:01:05Z', message: { role: 'user', content: [result] } }
    ]
    fs.appendFileSync(file, more.map((l) => JSON.stringify(l)).join('\n') + '\n')
    const made = [{ id: 'AbC123', title: 'A page', url, updatedAt: Date.parse('2026-11-30T10:01:05Z') }]
    const first = await run()
    expect((await first.claude.listSessions('local', ENCODED))[0].artifacts).toEqual(made)
    first.index.saveTranscriptIndex()
    expect(fs.readFileSync(indexFile, 'utf-8')).toContain(url)

    const second = await run()
    expect((await second.claude.listSessions('local', ENCODED))[0].artifacts).toEqual(made)
  })

  it('forget a transcript that is no longer in the project', async () => {
    writeTranscript('aaaa1111', 'first one')
    const gone = writeTranscript('bbbb2222', 'second one')
    const r = await run()
    expect(await r.claude.listSessions('local', ENCODED)).toHaveLength(2)
    fs.rmSync(gone)
    expect(await r.claude.listSessions('local', ENCODED)).toHaveLength(1)
    r.index.saveTranscriptIndex()
    const saved = fs.readFileSync(indexFile, 'utf-8')
    expect(saved).toContain('aaaa1111')
    expect(saved).not.toContain('bbbb2222')
  })
})
