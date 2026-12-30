import { describe, it, expect } from 'vitest'
import { CCSessionMeta, SessionArtifact } from '../types'
import { filterArtifacts, projectArtifacts } from './project-artifacts'

function art(over: Partial<SessionArtifact>): SessionArtifact {
  return { id: 'a', title: 'T', url: 'https://example.com/a', updatedAt: 1, ...over }
}

function s(sessionId: string, artifacts: SessionArtifact[], over: Partial<CCSessionMeta> = {}): CCSessionMeta {
  return {
    sessionId,
    encodedDir: 'd',
    realPath: '/p',
    title: sessionId,
    preview: '',
    messageCount: 0,
    createdAt: 0,
    updatedAt: 0,
    sourceId: 'local',
    kind: 'local',
    tags: [],
    previewRedundant: false,
    archived: false,
    artifacts,
    ...over
  }
}

describe('projectArtifacts', () => {
  it('lists the newest first across sessions', () => {
    const list = projectArtifacts([
      s('one', [art({ id: 'old', url: 'u/old', updatedAt: 1 }), art({ id: 'new', url: 'u/new', updatedAt: 9 })]),
      s('two', [art({ id: 'mid', url: 'u/mid', updatedAt: 5 })])
    ])
    expect(list.map((a) => a.id)).toEqual(['new', 'mid', 'old'])
  })

  it('keeps one entry for an id in two sessions, owned by the later update', () => {
    const list = projectArtifacts([s('early', [art({ updatedAt: 1 })]), s('late', [art({ updatedAt: 9 })])])
    expect(list.map((a) => [a.session.sessionId, a.updatedAt])).toEqual([['late', 9]])
  })

  it('gives a tie to the first in list order', () => {
    // A forked transcript repeats its history, timestamps and creation time included.
    const list = projectArtifacts([s('first', [art({})]), s('second', [art({})])])
    expect(list.map((a) => a.session.sessionId)).toEqual(['first'])
  })

  it('folds rows that a later entry shows to be one artifact', () => {
    const uuid = '0b6f2c1e-9a4d-4c7e-8f31-2d5a6b7c8d9e'
    const list = projectArtifacts([
      s('c', [art({ id: 'short', url: '/artifact/short', updatedAt: 3 })]),
      s('a', [art({ id: uuid, url: `/code/artifact/${uuid}`, updatedAt: 2 })]),
      s('b', [art({ id: uuid, url: '/artifact/short', updatedAt: 1 })])
    ])
    expect(list.map((a) => a.session.sessionId)).toEqual(['c'])
  })

  it('treats one url under two ids as one artifact', () => {
    const list = projectArtifacts([s('one', [art({ id: 'x' })]), s('two', [art({ id: 'y' })])])
    expect(list).toHaveLength(1)
  })

  it('keeps a title from an older entry when the latest has none', () => {
    const list = projectArtifacts([
      s('one', [art({ title: 'Report', updatedAt: 1 })]),
      s('two', [art({ title: '', updatedAt: 9 })])
    ])
    expect(list.map((a) => [a.title, a.session.sessionId])).toEqual([['Report', 'two']])
  })

  it('does not write the borrowed title back into the session', () => {
    const latest = art({ title: '', updatedAt: 9 })
    projectArtifacts([s('one', [art({ title: 'Report' })]), s('two', [latest])])
    expect(latest.title).toBe('')
  })
})

describe('filterArtifacts', () => {
  const list = projectArtifacts([
    s('one', [art({ id: 'x', url: 'u/x', title: 'Relatório' })], { title: 'Sprint review' }),
    s('two', [art({ id: 'y', url: 'u/y', title: 'Dashboard' })], { title: 'Migração' })
  ])
  const ids = (q: string): string[] => filterArtifacts(list, q).map((a) => a.id)

  it('matches the artifact title, ignoring accents and case', () => {
    expect(ids('RELATORIO')).toEqual(['x'])
  })

  it('matches the session title', () => {
    expect(ids('migracao')).toEqual(['y'])
  })

  it('returns everything for an empty query', () => {
    expect(ids('  ')).toEqual(['x', 'y'])
  })
})

describe('filterArtifacts across projects', () => {
  it('also matches the name of the project', () => {
    const list = projectArtifacts([s('one', [art({ id: 'a', url: 'u/a' })]), s('two', [art({ id: 'b', url: 'u/b' })])])
    const projectOf = (x: CCSessionMeta): string => (x.sessionId === 'two' ? 'Finanças' : 'argos')
    expect(filterArtifacts(list, 'financas', projectOf).map((a) => a.id)).toEqual(['b'])
    expect(filterArtifacts(list, 'financas')).toEqual([])
  })
})
