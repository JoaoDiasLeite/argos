import { describe, expect, it } from 'vitest'
import { stopsWhenClosed, withReflection } from './planner-assist-pure'

describe('withReflection', () => {
  it('writes the reflection into the week the run read', () => {
    const week = { weekStart: '2026-12-07', reflection: undefined as string | undefined, tasks: [1] }
    expect(withReflection(week, '2026-12-07', 'went well')).toEqual({ ...week, reflection: 'went well' })
  })

  it('refuses another week, so a late answer never lands on the week now on screen', () => {
    expect(withReflection({ weekStart: '2026-12-14' }, '2026-12-07', 'went well')).toBeNull()
  })
})

describe('stopsWhenClosed', () => {
  it('stops a run whose answer only the drawer shows', () => {
    for (const mode of ['draft', 'review', 'rebalance', 'import']) expect(stopsWhenClosed(mode)).toBe(true)
  })

  it('lets a reflection finish, since it is saved to its week', () => {
    expect(stopsWhenClosed('reflect')).toBe(false)
  })
})
