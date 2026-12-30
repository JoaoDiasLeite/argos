import { describe, it, expect } from 'vitest'
import { CCProject, CCSessionMeta } from '../types'
import { filterSessions, readFolders, sameSession } from './every-project'

const folder = (encodedDir: string): CCProject => ({ sourceId: 'local', encodedDir }) as CCProject
const session = (sessionId: string, updatedAt: number, encodedDir = 'd'): CCSessionMeta =>
  ({ sessionId, updatedAt, encodedDir, sourceId: 'local', title: sessionId }) as CCSessionMeta
const ids = (list: CCSessionMeta[]): string[] => list.map((s) => s.sessionId)

describe('readFolders', () => {
  it('merges every folder, newest first, handing over what it has on the way', async () => {
    const data: Record<string, CCSessionMeta[]> = { a: [session('old', 1)], b: [], c: [session('new', 9), session('mid', 5)] }
    const seen: string[][] = []
    const all = await readFolders(['a', 'b', 'c'].map(folder), async (f) => data[f.encodedDir], (s) => seen.push(ids(s)), () => true)
    expect(ids(all)).toEqual(['new', 'mid', 'old'])
    expect(seen).toHaveLength(2)
    expect(seen[1]).toEqual(['new', 'mid', 'old'])
  })

  it('leaves out a folder that cannot be read', async () => {
    const read = async (f: CCProject): Promise<CCSessionMeta[]> => {
      if (f.encodedDir === 'bad') throw new Error('gone')
      return [session('ok', 1)]
    }
    expect(ids(await readFolders(['bad', 'good'].map(folder), read, () => {}, () => true))).toEqual(['ok'])
  })

  it('reads a few folders at a time', async () => {
    let now = 0
    let most = 0
    const read = async (): Promise<CCSessionMeta[]> => {
      most = Math.max(most, ++now)
      await new Promise((r) => setTimeout(r, 1))
      now--
      return []
    }
    await readFolders(Array.from({ length: 20 }, (_, i) => folder(String(i))), read, () => {}, () => true)
    expect(most).toBe(4)
  })

  it('stops, and reports nothing more, once it is not wanted', async () => {
    let wanted = true
    let reads = 0
    const seen: string[][] = []
    const read = async (): Promise<CCSessionMeta[]> => {
      reads++
      wanted = false
      return [session('late', 1)]
    }
    await readFolders(Array.from({ length: 20 }, (_, i) => folder(String(i))), read, (s) => seen.push(ids(s)), () => wanted)
    expect(reads).toBe(1)
    expect(seen).toEqual([])
  })
})

describe('sameSession', () => {
  it('tells apart one id filed in two folders', () => {
    expect(sameSession(session('a', 1), session('a', 2))).toBe(true)
    expect(sameSession(session('a', 1), session('a', 1, 'other'))).toBe(false)
    expect(sameSession(session('a', 1), null)).toBe(false)
  })
})

describe('filterSessions', () => {
  it('matches the title or the project, whatever the case and accents', () => {
    const list = [session('Migração', 1, 'x'), session('Outra', 1, 'y')]
    const projectOf = (s: CCSessionMeta): string => (s.encodedDir === 'y' ? 'Finanças' : 'argos')
    expect(ids(filterSessions(list, 'MIGRACAO', projectOf))).toEqual(['Migração'])
    expect(ids(filterSessions(list, 'financas', projectOf))).toEqual(['Outra'])
    expect(filterSessions(list, '  ', projectOf)).toBe(list)
  })
})
