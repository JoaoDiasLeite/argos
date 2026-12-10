import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'argos-tagsweep-'))

vi.mock('./claude-data', () => ({
  getSources: async () => [{ id: 'local', projectsDir: root }],
  resolveCodexFor: async () => null,
  safeSessionPath: async (_s: string, dir: string, id: string) => path.join(root, dir, `${id}.jsonl`)
}))
vi.mock('./store', () => ({
  getCodexSessionTags: () => ({ 'codex:acc:11111111-2222': ['alpha'] }),
  setCodexSessionTags: () => undefined
}))
const reads = vi.hoisted(() => ({ n: 0 }))
vi.mock('./tags', async (importOriginal) => {
  const real = await importOriginal<typeof import('./tags')>()
  return {
    ...real,
    readEffectiveTags: async (file: string) => {
      reads.n++
      return real.readEffectiveTags(file)
    }
  }
})

import { clearTagCounts, countSessionsWithTag, sessionTagCounts, writeTagsForSession } from './tags-sweep'

const tagsLine = (tags: string[]): string => JSON.stringify({ type: 'custom-tags', tags, sessionId: 's' }) + '\n'

beforeAll(() => {
  fs.mkdirSync(path.join(root, 'proj'))
  fs.writeFileSync(path.join(root, 'proj', 'a.jsonl'), tagsLine(['alpha', 'beta']))
  fs.writeFileSync(path.join(root, 'proj', 'b.jsonl'), tagsLine(['beta']))
  fs.writeFileSync(path.join(root, 'proj', 'c.jsonl'), '{"type":"user"}\n')
})
afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true })
})
beforeEach(() => {
  clearTagCounts()
  reads.n = 0
})

describe('label counts', () => {
  it('counts every label in one sweep, shared by concurrent callers', async () => {
    const [a, b, c] = await Promise.all([sessionTagCounts(), sessionTagCounts(), sessionTagCounts()])
    expect(a).toBe(b)
    expect(b).toBe(c)
    expect(Object.fromEntries(a)).toEqual({ alpha: 2, beta: 2 })
    expect(reads.n).toBe(3)
  })

  it('agrees with the fresh per-label count the destructive verbs use', async () => {
    const counts = await sessionTagCounts()
    for (const name of ['alpha', 'beta', 'gamma']) {
      expect(counts.get(name) ?? 0).toBe(await countSessionsWithTag(name))
    }
  })

  it('does not read an unchanged transcript again on the next sweep', async () => {
    await sessionTagCounts()
    const before = reads.n
    await sessionTagCounts()
    expect(reads.n).toBe(before)
  })

  it('sees a tag written through the app on the next count', async () => {
    await sessionTagCounts()
    await writeTagsForSession('local', 'proj', 'c', ['gamma'])
    expect((await sessionTagCounts()).get('gamma')).toBe(1)
  })
})
