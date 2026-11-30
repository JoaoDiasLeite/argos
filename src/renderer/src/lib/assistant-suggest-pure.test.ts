import { describe, it, expect } from 'vitest'
import { suggest } from './assistant-suggest-pure'

const quiet = { waiting: 0, running: 0, endedRecently: false, dueToday: 0, askedToday: 3, weekday: 2 }

describe('suggest', () => {
  it('offers a couple of general questions on a quiet day', () => {
    expect(suggest(quiet)).toEqual(['today', 'week'])
  })

  it('puts what waits on the user first', () => {
    expect(suggest({ ...quiet, waiting: 2, running: 1 })).toEqual(['waiting', 'running'])
  })

  it('follows the fixed priority and keeps at most three', () => {
    expect(suggest({ waiting: 1, running: 1, endedRecently: true, dueToday: 4, askedToday: 0, weekday: 5 })).toEqual(['waiting', 'lastEnded', 'running'])
  })

  it('asks how the last one ended only when it ended recently', () => {
    expect(suggest({ ...quiet, endedRecently: true })).toEqual(['lastEnded', 'today'])
  })

  it('offers the day so far before anything was asked today', () => {
    expect(suggest({ ...quiet, dueToday: 1, askedToday: 0 })).toEqual(['due', 'today'])
  })

  it('offers the week on Friday', () => {
    expect(suggest({ ...quiet, weekday: 5, dueToday: 1 })).toEqual(['due', 'week'])
  })

  it('never repeats a key', () => {
    const keys = suggest({ waiting: 1, running: 1, endedRecently: true, dueToday: 1, askedToday: 0, weekday: 5 })
    expect(new Set(keys).size).toBe(keys.length)
  })
})
