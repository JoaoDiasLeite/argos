import { describe, it, expect } from 'vitest'
import {
  containerPrefsFor,
  parseContainerPrefs,
  serializeContainerPrefs,
  toggleOpenProject,
  withContainerPrefs
} from './container-prefs'

describe('container list preferences', () => {
  it('start with every project closed and every container shown', () => {
    expect(containerPrefsFor({}, 'local')).toEqual({ open: [], runningOnly: false })
    expect(containerPrefsFor(parseContainerPrefs(null), 'host:a')).toEqual({ open: [], runningOnly: false })
  })

  it('open and close a project', () => {
    expect(toggleOpenProject([], 'lab')).toEqual(['lab'])
    expect(toggleOpenProject(['lab', 'web'], 'lab')).toEqual(['web'])
  })

  it('come back as they were saved', () => {
    const saved = serializeContainerPrefs(withContainerPrefs({}, 'local', { open: ['web', 'lab'], runningOnly: true }))
    expect(containerPrefsFor(parseContainerPrefs(saved), 'local')).toEqual({ open: ['lab', 'web'], runningOnly: true })
  })

  it('are kept apart for each place that lists containers', () => {
    let all = withContainerPrefs({}, 'local', { open: ['lab'], runningOnly: false })
    all = withContainerPrefs(all, 'host:a', { open: [], runningOnly: true })
    const back = parseContainerPrefs(serializeContainerPrefs(all))
    expect(containerPrefsFor(back, 'local')).toEqual({ open: ['lab'], runningOnly: false })
    expect(containerPrefsFor(back, 'host:a')).toEqual({ open: [], runningOnly: true })
    expect(containerPrefsFor(back, 'host:b')).toEqual({ open: [], runningOnly: false })
  })

  it('drop a place that is back at the defaults', () => {
    const all = withContainerPrefs({ local: { open: ['lab'], runningOnly: false } }, 'local', { open: [], runningOnly: false })
    expect(all).toEqual({})
  })

  it('read anything unexpected as nothing remembered', () => {
    expect(parseContainerPrefs('not json')).toEqual({})
    expect(parseContainerPrefs('[1,2]')).toEqual({})
    expect(parseContainerPrefs('{"local":7,"host:a":{"open":"x","runningOnly":"yes"}}')).toEqual({ 'host:a': { open: [], runningOnly: false } })
    expect(parseContainerPrefs('{"local":{"open":["a",3,null],"runningOnly":true}}')).toEqual({ local: { open: ['a'], runningOnly: true } })
  })

  it('keep a bounded number of places, the one just written among them', () => {
    let all = {}
    for (let i = 0; i < 150; i++) all = withContainerPrefs(all, `host:${i}`, { open: ['p'], runningOnly: false })
    expect(Object.keys(all)).toHaveLength(100)
    expect(Object.keys(all)).toContain('host:149')
    expect(Object.keys(all)).not.toContain('host:0')
  })
})
