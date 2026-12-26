import { describe, expect, it } from 'vitest'
import {
  MAX_SAVED_TEXT,
  TRANSCRIPT_INDEX_FORMAT,
  goneFrom,
  indexText,
  parseIndex,
  readValue,
  serializeIndex,
  type IndexCacheSpec
} from './transcript-index-pure'

const SPECS: Record<string, IndexCacheSpec> = {
  sessions: { fields: { title: 'string', model: 'string?', count: 'number', tags: 'string[]' }, max: 3 }
}
const value = (title: string) => ({ title, count: 2, tags: ['a'] })

describe('the saved transcript index', () => {
  it('reads back what it saved', () => {
    const text = serializeIndex('3.17.0', { sessions: [['/p/a', 10, 20, value('A')], ['/p/b', 11, 21, { ...value('B'), model: 'm' }]] })
    expect(parseIndex(text, '3.17.0', SPECS)).toEqual({
      sessions: [
        ['/p/a', 10, 20, value('A')],
        ['/p/b', 11, 21, { ...value('B'), model: 'm' }]
      ]
    })
  })

  it('takes nothing back from text that is not JSON, or not an index', () => {
    expect(parseIndex('{"v":1,', '3.17.0', SPECS)).toEqual({})
    expect(parseIndex('[]', '3.17.0', SPECS)).toEqual({})
    expect(parseIndex('null', '3.17.0', SPECS)).toEqual({})
    expect(parseIndex(JSON.stringify({ v: TRANSCRIPT_INDEX_FORMAT, app: '3.17.0', caches: [] }), '3.17.0', SPECS)).toEqual({})
  })

  it('takes nothing back from another format or another app version', () => {
    const entries = { sessions: [['/p/a', 10, 20, value('A')]] as [string, number, number, unknown][] }
    const other = JSON.stringify({ v: TRANSCRIPT_INDEX_FORMAT + 1, app: '3.17.0', caches: entries })
    expect(parseIndex(other, '3.17.0', SPECS)).toEqual({})
    expect(parseIndex(serializeIndex('3.16.0', entries), '3.17.0', SPECS)).toEqual({})
  })

  it('tolerates a byte order mark', () => {
    const text = '\ufeff' + serializeIndex('1', { sessions: [['/p/a', 1, 2, value('A')]] })
    expect(parseIndex(text, '1', SPECS).sessions).toHaveLength(1)
  })

  it('drops the entries of the wrong shape and keeps the rest', () => {
    const text = JSON.stringify({
      v: TRANSCRIPT_INDEX_FORMAT,
      app: '1',
      caches: {
        sessions: [
          ['/p/ok', 1, 2, value('ok')],
          ['/p/short', 1, 2],
          ['', 1, 2, value('no file')],
          ['/p/size', 1, -1, value('negative size')],
          ['/p/stamp', 'x', 2, value('bad stamp')],
          ['/p/count', 1, 2, { title: 't', count: '2', tags: [] }],
          ['/p/tags', 1, 2, { title: 't', count: 2, tags: [1] }],
          ['/p/model', 1, 2, { title: 't', count: 2, tags: [], model: 5 }],
          ['/p/long', 1, 2, { title: 'x'.repeat(MAX_SAVED_TEXT + 1), count: 2, tags: [] }],
          'not an entry'
        ],
        unknown: [['/p/x', 1, 2, {}]]
      }
    })
    expect(parseIndex(text, '1', SPECS)).toEqual({ sessions: [['/p/ok', 1, 2, value('ok')]] })
  })

  it('reads a list of objects, and drops an entry with a missing or malformed one', () => {
    const fields: IndexCacheSpec['fields'] = { title: 'string', links: { listOf: { url: 'string', at: 'number' } } }
    const link = { url: 'https://claude.ai/artifact/a', at: 1 }
    expect(readValue({ title: 't', links: [{ ...link, extra: 'x' }] }, fields)).toEqual({ title: 't', links: [link] })
    expect(readValue({ title: 't', links: [] }, fields)).toEqual({ title: 't', links: [] })
    // Saved by a build that did not know the field: read the transcript again.
    expect(readValue({ title: 't' }, fields)).toBeNull()
    expect(readValue({ title: 't', links: [link, { url: 5, at: 1 }] }, fields)).toBeNull()
    expect(readValue({ title: 't', links: [null] }, fields)).toBeNull()
  })

  it('keeps only the fields it knows', () => {
    expect(readValue({ title: 't', count: 1, tags: [], extra: 'conversation text' }, SPECS.sessions.fields)).toEqual({
      title: 't',
      count: 1,
      tags: []
    })
  })

  it('keeps the newest entries of a cache over its cap', () => {
    const list = ['a', 'b', 'c', 'd', 'e'].map((n, i) => [`/p/${n}`, i, i, value(n)] as [string, number, number, unknown])
    const back = parseIndex(serializeIndex('1', { sessions: list }), '1', SPECS)
    expect(back.sessions.map((e) => e[0])).toEqual(['/p/c', '/p/d', '/p/e'])
  })
})

describe('the text saved', () => {
  it('leaves out what the reader would refuse', () => {
    const text = indexText(
      '1',
      { sessions: [['/p/ok', 1, 2, value('ok')], ['/p/long', 1, 2, value('x'.repeat(MAX_SAVED_TEXT + 1))]], other: [['/p/x', 1, 2, {}]] },
      SPECS
    )
    expect(JSON.parse(text).caches).toEqual({ sessions: [['/p/ok', 1, 2, value('ok')]] })
  })

  it('is never larger than the reader takes, giving up the oldest entries first', () => {
    const specs = { sessions: { ...SPECS.sessions, max: 1000 } }
    const list = Array.from({ length: 200 }, (_, i) => [`/p/${i}`, i, i, value('t'.repeat(100))] as [string, number, number, unknown])
    const full = indexText('1', { sessions: list }, specs)
    const text = indexText('1', { sessions: list }, specs, Math.floor(full.length / 2))
    expect(text.length).toBeLessThanOrEqual(full.length / 2)
    const back = parseIndex(text, '1', specs).sessions
    expect(back.length).toBeGreaterThan(0)
    expect(back.at(-1)?.[0]).toBe('/p/199')
    expect(back[0][0]).not.toBe('/p/0')
  })
})

describe('knowing a cached file is gone', () => {
  const present = new Set(['/p/a.x', '/p/sub/b.x'])

  it('only from the listing of its own folder', () => {
    expect(goneFrom('/p/a.x', '/p', present, '/')).toBe(false)
    expect(goneFrom('/p/c.x', '/p', present, '/')).toBe(true)
    expect(goneFrom('/p/c.x', '/p/', present, '/')).toBe(true)
    // Another folder, or one whose name merely starts the same, says nothing about it.
    expect(goneFrom('/q/c.x', '/p', present, '/')).toBe(false)
    expect(goneFrom('/pp/c.x', '/p', present, '/')).toBe(false)
  })

  it('looks below the folder only when the listing walked it', () => {
    expect(goneFrom('/p/sub/c.x', '/p', present, '/')).toBe(false)
    expect(goneFrom('/p/sub/c.x', '/p', present, '/', true)).toBe(true)
    expect(goneFrom('/p/sub/b.x', '/p', present, '/', true)).toBe(false)
  })

  it('works with Windows separators', () => {
    expect(goneFrom('C:\\p\\c.x', 'C:\\p', new Set(), '\\')).toBe(true)
    expect(goneFrom('C:\\p\\s\\c.x', 'C:\\p', new Set(), '\\')).toBe(false)
  })
})
