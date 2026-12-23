import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'

// A fake home, so the only source is a temp folder and never the real ~/.claude; no WSL
// distro, no other account. Every transcript read goes through the counted reader.
const fake = vi.hoisted(() => ({ home: '', reads: [] as string[] }))
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>()
  return { ...actual, homedir: () => fake.home }
})
vi.mock('electron', () => ({ app: { getPath: () => fake.home, getVersion: () => '0.0.0' } }))
vi.mock('./wsl', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./wsl')>()
  return { ...actual, getWslClaudeRoots: async () => [], getWslCodexHomes: async () => [] }
})
vi.mock('./accounts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./accounts')>()
  return { ...actual, getAccounts: () => [] }
})
vi.mock('./provider-accounts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./provider-accounts')>()
  return { ...actual, getProviderAccounts: () => [] }
})
vi.mock('./jsonl', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./jsonl')>()
  return {
    ...actual,
    iterJsonlEntries: (file: string, opts?: Parameters<typeof actual.iterJsonlEntries>[1]) => {
      fake.reads.push(file)
      return actual.iterJsonlEntries(file, opts)
    }
  }
})

// Each "run" reloads the modules, the way a restart would: the in-memory caches start
// empty and only the saved index carries anything over. The first load of the module
// graph is compiled on the spot and takes seconds on a busy machine: done once up front,
// with room for the reloads.
vi.setConfig({ testTimeout: 60_000 })
beforeAll(async () => {
  await import('./claude-data')
}, 120_000)

type Run = {
  index: typeof import('./search-index')
  claude: typeof import('./claude-data')
}

const PROJ = 'C--dev-shop'
const OTHER = 'C--dev-ledger'
let tmp: string
let projectsDir: string
let indexFile: string
let runs: Run[] = []

beforeEach(async () => {
  const os = await vi.importActual<typeof import('os')>('os')
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'argos-search-index-'))
  fake.home = path.join(tmp, 'home')
  fake.reads = []
  projectsDir = path.join(fake.home, '.claude', 'projects')
  fs.mkdirSync(path.join(projectsDir, PROJ), { recursive: true })
  fs.mkdirSync(path.join(projectsDir, OTHER), { recursive: true })
  indexFile = path.join(tmp, 'search-index.bin')
  runs = []
})
afterEach(() => {
  for (const r of runs) r.index.disableSearchIndex()
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

async function run(): Promise<Run> {
  vi.resetModules()
  const index = await import('./search-index')
  const claude = await import('./claude-data')
  index.enableSearchIndex(indexFile, '0.0.0')
  // Never search anything but the temp folder.
  for (const s of await claude.getSources(true)) {
    if (s.provider !== 'codex' && !s.projectsDir.startsWith(tmp)) throw new Error(`not the fake home: ${s.projectsDir}`)
  }
  const r = { index, claude }
  runs.push(r)
  return r
}

function user(text: string, at: string, cwd = 'C:\\dev\\shop'): object {
  return { type: 'user', timestamp: at, cwd, message: { role: 'user', content: text } }
}
function assistant(text: string, at: string, tool?: object): object {
  const content: object[] = [{ type: 'text', text }]
  if (tool) content.push({ type: 'tool_use', id: 't1', name: 'Bash', input: tool })
  return { type: 'assistant', timestamp: at, message: { model: 'claude-x', content } }
}

/** A transcript with a pinned mtime, so a rewrite can keep or change the stamp on purpose. */
function write(dir: string, id: string, entries: object[], mtime = 1_700_000_000): string {
  const file = path.join(projectsDir, dir, `${id}.jsonl`)
  fs.writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n')
  fs.utimesSync(file, mtime, mtime)
  return file
}

/** Text a transcript carries outside what any search matches: thinking, a reminder, the
 *  copy of a tool's output, an image. And a tool call, a tool result and an answered
 *  question, which the search across everything matches and the one inside a project
 *  matches only in part. */
function beyondProse(): object[] {
  return [
    {
      type: 'user',
      timestamp: '2026-11-30T09:00:00Z',
      message: { role: 'user', content: 'Plan the upgrade<system-reminder>hidden reminder phrase</system-reminder>' }
    },
    {
      type: 'assistant',
      timestamp: '2026-11-30T09:00:01Z',
      message: {
        model: 'claude-x',
        content: [
          { type: 'thinking', thinking: 'secret thoughts about the plan', signature: 'c2lnbmF0dXJl' },
          { type: 'text', text: 'Two\nparagraphs' },
          { type: 'text', text: 'joined here' },
          { type: 'tool_use', id: 't9', name: 'Bash', input: { command: 'kubectl rollout restart "web"' } },
          {
            type: 'tool_use',
            id: 't10',
            name: 'AskUserQuestion',
            input: { questions: [{ question: 'Which rollout strategy?', options: [{ label: 'Blue-green' }, { label: 'Canary' }] }] }
          }
        ]
      }
    },
    {
      type: 'user',
      timestamp: '2026-11-30T09:00:02Z',
      message: {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 't9', content: [{ type: 'text', text: 'postgres connection refused' }, { type: 'image', source: { type: 'base64', data: 'bXlzdGVyaW91cyBpbWFnZQ==' } }] },
          { type: 'tool_result', tool_use_id: 't10', content: 'Your questions have been answered: "Which rollout strategy?"="Blue-green". You can now continue.' }
        ]
      },
      toolUseResult: { stdout: 'postgres connection refused\nmysterious outside words', stderr: '' }
    }
  ]
}

function corpus(): void {
  write(PROJ, 'aaaa1111', [
    ...beyondProse(),
    user('A Ação de despejo ficou para amanhã', '2026-11-30T10:00:00Z'),
    assistant('Combinado: a AÇÃO fica para amanhã.', '2026-11-30T10:00:05Z')
  ])
  write(PROJ, 'bbbb2222', [
    user('run the "release" script from C:\\tools\\ship', '2026-11-29T10:00:00Z'),
    assistant('Running it now.', '2026-11-29T10:00:05Z', { command: 'C:\\tools\\ship\\release.cmd --tag "v1"' })
  ])
  write(OTHER, 'cccc3333', [
    user('Reconcile the naïve ledger totals', '2026-11-28T10:00:00Z', 'C:\\dev\\ledger'),
    assistant('The ledger totals now match.\nNext: the café invoices.', '2026-11-28T10:00:05Z')
  ])
  write(OTHER, 'dddd4444', [user('kubernetes rollout stuck on the shop cluster', '2026-11-27T10:00:00Z', 'C:\\dev\\ledger')])
}

const QUERIES = [
  'ação',
  'AÇÃO',
  'Ação de despejo',
  'çã',
  'ç',
  'a',
  'ok',
  '"release"',
  'C:\\tools',
  'tools\\ship',
  '--tag "v1"',
  'naïve',
  'NAÏVE LEDGER',
  'match.\nNext',
  'café',
  'kubernetes rollout',
  'shop',
  'ledger',
  'not anywhere at all',
  'zzz',
  'hidden reminder',
  'secret thoughts',
  'mysterious outside',
  'mysterious image',
  'kubectl rollout',
  'restart "web"',
  'postgres connection',
  'Two\nparagraphs\njoined',
  'paragraphs\njoined',
  'which rollout strategy',
  '"blue-green"',
  'canary'
]

/** Every query, globally and inside one project. `noIndex` forgets every signature before
 *  each search, so each one reads every transcript: the answers without an index. */
async function everything(r: Run, noIndex = false): Promise<unknown[]> {
  const out: unknown[] = []
  for (const q of QUERIES) {
    for (const scope of [undefined, { sourceId: 'local', encodedDir: PROJ }]) {
      r.claude.clearSearchMemo()
      if (noIndex) r.index.clearSignatures()
      out.push(await r.claude.searchSessions(q, 100, scope))
    }
  }
  return out
}

describe('the saved search signatures', () => {
  it('give the same results cold, warm and after a restart', async () => {
    corpus()
    const first = await run()
    const plain = await everything(first, true)
    // The corpus does reach the hits it is meant to: not an empty comparison.
    const global = (q: string): unknown[] => plain[QUERIES.indexOf(q) * 2] as unknown[]
    expect(global('ação')).toHaveLength(1)
    expect(global('café')).toHaveLength(1)
    expect(global('"release"')).toHaveLength(1)
    expect(global('match.\nNext')).toHaveLength(1)
    // One by its words, one only by its project's name: a transcript the signature
    // passes over must still come back as a project match.
    expect(global('ledger')).toHaveLength(2)
    const inProject = (q: string): unknown[] => plain[QUERIES.indexOf(q) * 2 + 1] as unknown[]
    // Each depth reaches text the other does not.
    expect(global('kubectl rollout')).toHaveLength(1)
    expect(inProject('kubectl rollout')).toHaveLength(0)
    expect(global('paragraphs\njoined')).toHaveLength(0)
    expect(inProject('paragraphs\njoined')).toHaveLength(1)
    expect(inProject('"blue-green"')).toHaveLength(1)
    expect(global('canary')).toHaveLength(1)
    expect(global('postgres connection')).toHaveLength(1)
    expect(global('secret thoughts')).toHaveLength(0)

    // Cold: the first query takes the signatures, the rest use them.
    first.index.clearSignatures()
    expect(await everything(first)).toEqual(plain)
    // Warm.
    expect(await everything(first)).toEqual(plain)
    first.index.saveSearchIndex()
    expect(fs.existsSync(indexFile)).toBe(true)

    const second = await run()
    expect(await everything(second)).toEqual(plain)
    // And the restart did use the saved signatures: the transcripts without "zzz" were
    // not opened for it.
    fake.reads = []
    second.claude.clearSearchMemo()
    expect(await second.claude.searchSessions('zzz')).toEqual([])
    expect(fake.reads).toEqual([])
  })

  it('does not open a transcript whose signature lacks the query', async () => {
    corpus()
    const r = await run()
    await r.claude.searchSessions('warm up')
    r.claude.clearSearchMemo()
    fake.reads = []
    const hits = await r.claude.searchSessions('kubernetes')
    expect(hits.map((h) => h.sessionId)).toEqual(['dddd4444'])
    expect(fake.reads.map((f) => path.basename(f))).toEqual(['dddd4444.jsonl'])
  })

  it('reads every transcript for a query shorter than three characters, as before', async () => {
    corpus()
    const r = await run()
    await r.claude.searchSessions('warm up')
    r.claude.clearSearchMemo()
    fake.reads = []
    await r.claude.searchSessions('ab')
    expect(fake.reads).toHaveLength(4)
  })

  it('decides a query with quotes or backslashes too, on the decoded text', async () => {
    corpus()
    const r = await run()
    await r.claude.searchSessions('warm up')
    for (const q of ['"release"', 'C:\\tools']) {
      r.claude.clearSearchMemo()
      fake.reads = []
      expect((await r.claude.searchSessions(q)).map((h) => h.sessionId)).toEqual(['bbbb2222'])
      expect(fake.reads.map((f) => path.basename(f))).toEqual(['bbbb2222.jsonl'])
    }
  })

  it('does not open a transcript for words it holds only outside what a search matches', async () => {
    corpus()
    const r = await run()
    await r.claude.searchSessions('warm up')
    for (const q of ['hidden reminder', 'secret thoughts', 'mysterious outside', 'mysterious image']) {
      r.claude.clearSearchMemo()
      fake.reads = []
      expect(await r.claude.searchSessions(q)).toEqual([])
      expect(fake.reads).toEqual([])
    }
    // A command is matched across everything, never inside a project: only the first opens it.
    r.claude.clearSearchMemo()
    fake.reads = []
    expect((await r.claude.searchSessions('kubectl rollout')).map((h) => h.sessionId)).toEqual(['aaaa1111'])
    expect(fake.reads).toHaveLength(1)
    fake.reads = []
    expect(await r.claude.searchSessions('kubectl rollout', 100, { sourceId: 'local', encodedDir: PROJ })).toEqual([])
    expect(fake.reads).toEqual([])
  })

  it('removes the index an earlier build kept', async () => {
    const legacy = path.join(tmp, 'search-index.json')
    fs.writeFileSync(legacy, '{"v":1}')
    corpus()
    const r = await run()
    await r.claude.searchSessions('warm up')
    expect(fs.existsSync(legacy)).toBe(false)
  })

  it('reads a transcript again once it has changed', async () => {
    const file = write(PROJ, 'aaaa1111', [user('first words', '2026-11-30T10:00:00Z')])
    const r = await run()
    expect(await r.claude.searchSessions('kubernetes')).toEqual([])

    // Grown: another size.
    fs.appendFileSync(file, JSON.stringify(user('now about kubernetes', '2026-11-30T11:00:00Z')) + '\n')
    fs.utimesSync(file, 1_700_000_000, 1_700_000_000)
    r.claude.clearSearchMemo()
    expect((await r.claude.searchSessions('kubernetes')).map((h) => h.sessionId)).toEqual(['aaaa1111'])

    // Same size, another mtime.
    const text = fs.readFileSync(file, 'utf-8').replace('kubernetes', 'terraform!')
    fs.writeFileSync(file, text)
    fs.utimesSync(file, 1_700_000_100, 1_700_000_100)
    r.claude.clearSearchMemo()
    expect((await r.claude.searchSessions('terraform')).map((h) => h.sessionId)).toEqual(['aaaa1111'])
  })

  it('forgets a transcript, and a project, that are gone', async () => {
    corpus()
    const r = await run()
    await r.claude.searchSessions('warm up')
    r.index.saveSearchIndex()
    let saved = fs.readFileSync(indexFile, 'utf-8')
    expect(saved).toContain('bbbb2222')
    expect(saved).toContain('cccc3333')

    fs.rmSync(path.join(projectsDir, PROJ, 'bbbb2222.jsonl'))
    fs.rmSync(path.join(projectsDir, OTHER), { recursive: true, maxRetries: 10, retryDelay: 50 })
    r.claude.clearSearchMemo()
    await r.claude.searchSessions('warm up')
    r.index.saveSearchIndex()
    saved = fs.readFileSync(indexFile, 'utf-8')
    expect(saved).toContain('aaaa1111')
    expect(saved).not.toContain('bbbb2222')
    expect(saved).not.toContain('cccc3333')
    expect(saved).not.toContain('dddd4444')
  })

  it('keeps nothing of a search cancelled part-way, and finds what lay past the cut next time', async () => {
    const lines = Array.from({ length: 40 }, (_, i) => user(`line ${i} about nothing much`, '2026-11-30T10:00:00Z'))
    lines.push(user('the very last line names kubernetes', '2026-11-30T10:05:00Z'))
    const file = write(PROJ, 'aaaa1111', lines)
    const r = await run()
    const st = fs.statSync(file)
    let checks = 0
    const cancelling = {
      lane: 'test',
      query: 'nothing',
      get cancelled(): boolean {
        return ++checks > 10
      }
    }
    expect(await r.claude.searchTranscriptFile(file, 'nothing', 'all', st, cancelling)).toBeUndefined()
    expect(checks).toBeGreaterThan(10)

    // No signature was kept from the partial read: a query only the tail holds is found.
    fake.reads = []
    const found = await r.claude.searchTranscriptFile(file, 'kubernetes', 'all', st)
    expect(found?.matches.matchCount).toBe(1)
    expect(fake.reads).toHaveLength(1)
  })
})
