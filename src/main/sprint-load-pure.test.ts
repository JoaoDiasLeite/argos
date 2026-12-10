import { describe, it, expect } from 'vitest'
import type { JsonLoad } from './json-load-pure'
import { isSavedSprint, loadSprintFiles } from './sprint-load-pure'

describe('loadSprintFiles', () => {
  const loads: Record<string, JsonLoad<string>> = {
    'a.json': { kind: 'ok', value: 'A' },
    'bad.json': { kind: 'corrupt' },
    'busy.json': { kind: 'unreadable', error: new Error('EBUSY') },
    'gone.json': { kind: 'missing' },
    'c.json': { kind: 'ok', value: 'C' }
  }
  const read = (f: string) => loads[f]

  it('one damaged file does not hide the sprints that read fine', () => {
    const r = loadSprintFiles(Object.keys(loads), read)
    expect(r.sprints).toEqual(['A', 'C'])
  })

  it('names the damaged and the locked files, not the vanished one', () => {
    expect(loadSprintFiles(Object.keys(loads), read).unreadable).toEqual(['bad.json', 'busy.json'])
  })

  it('an empty folder is no sprints and nothing unreadable', () => {
    expect(loadSprintFiles([], read)).toEqual({ sprints: [], unreadable: [] })
  })
})

describe('isSavedSprint', () => {
  it('wants an object with an id', () => {
    expect(isSavedSprint({ id: 's1' })).toBe(true)
    for (const v of [null, [], 'x', {}, { id: '' }, { id: 4 }]) expect(isSavedSprint(v)).toBe(false)
  })
})
