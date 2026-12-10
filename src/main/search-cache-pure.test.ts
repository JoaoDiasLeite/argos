import { describe, expect, it } from 'vitest'
import { SearchMemo, SearchRuns, type FileSearchResult } from './search-cache-pure'

const hit = (n: number): FileSearchResult => ({
  matches: { matchCount: n, snippets: [] },
  title: 't',
  updatedAt: 1
})

describe('SearchMemo', () => {
  it('answers a repeated query from memory while the file is unchanged', () => {
    const m = new SearchMemo()
    m.remember('all', 'f', 1, 10, 'Build', hit(2))
    expect(m.lookup('all', 'f', 1, 10, 'build')).toEqual({ known: true, result: hit(2) })
    expect(m.lookup('all', 'f', 2, 10, 'build')).toEqual({ known: false })
  })

  it('rules out every longer query once a shorter one found nothing', () => {
    const m = new SearchMemo()
    m.remember('all', 'f', 1, 10, 'bu', null)
    expect(m.lookup('all', 'f', 1, 10, 'Build')).toEqual({ known: true, result: null })
    expect(m.lookup('all', 'f', 1, 10, 'rebuilt')).toEqual({ known: true, result: null })
    // A query that does not contain it says nothing.
    expect(m.lookup('all', 'f', 1, 10, 'b')).toEqual({ known: false })
  })

  it('keeps the two depths apart', () => {
    const m = new SearchMemo()
    m.remember('prose', 'f', 1, 10, 'deploy', null)
    expect(m.lookup('all', 'f', 1, 10, 'deploy')).toEqual({ known: false })
  })

  it('forgets everything about a file once it changes', () => {
    const m = new SearchMemo()
    m.remember('all', 'f', 1, 10, 'x1', null)
    m.remember('all', 'f', 1, 12, 'x2', null)
    expect(m.lookup('all', 'f', 1, 12, 'x1')).toEqual({ known: false })
    expect(m.lookup('all', 'f', 1, 12, 'x2')).toEqual({ known: true, result: null })
  })
})

describe('SearchRuns', () => {
  it('a new global query stops the global sweep before it, whatever it searched', () => {
    const runs = new SearchRuns()
    const a = runs.start('global', 'de', false)
    const b = runs.start('global', 'de', false)
    expect(a.cancelled).toBe(true)
    expect(b.cancelled).toBe(false)
  })

  it('in a project, the same query on sibling folders runs side by side; a new query stops them', () => {
    const runs = new SearchRuns()
    const a = runs.start('project', 'deploy', true)
    const b = runs.start('project', 'Deploy', true)
    expect(a.cancelled || b.cancelled).toBe(false)
    const c = runs.start('project', 'deployed', true)
    expect(a.cancelled && b.cancelled).toBe(true)
    expect(c.cancelled).toBe(false)
  })

  it('lanes do not stop each other, and a finished sweep is not touched', () => {
    const runs = new SearchRuns()
    const g = runs.start('global', 'x', false)
    runs.start('project', 'y', true)
    expect(g.cancelled).toBe(false)
    runs.end(g)
    runs.start('global', 'z', false)
    expect(g.cancelled).toBe(false)
  })
})
