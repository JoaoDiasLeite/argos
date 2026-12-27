import { describe, expect, it } from 'vitest'
import { awayNews, type AwayEvent, type AwayNews } from './away-news'

const run = (...events: AwayEvent[]) =>
  events.reduce<AwayNews>(awayNews, { away: false, answers: 0, waiting: false })
const leave = { type: 'leave' } as const
const back = { type: 'return' } as const
const idle = { type: 'idle' } as const
const waiting = (w: boolean) => ({ type: 'waiting', waiting: w }) as const

describe('awayNews', () => {
  it('counts only the turns that end while the window is out of focus', () => {
    expect(run(idle).answers).toBe(0)
    expect(run(leave, idle, idle, back, idle).answers).toBe(2)
  })
  it('keeps the news on return, and across leaving again, until it is seen', () => {
    expect(run(leave, idle, back, leave, idle).answers).toBe(2)
    expect(run(leave, idle, back, { type: 'seen' })).toEqual({ away: false, answers: 0, waiting: false })
  })
  it('says the CLI is waiting only if it started to while away, and takes it back once answered', () => {
    expect(run(waiting(true)).waiting).toBe(false)
    expect(run(leave, waiting(true), back).waiting).toBe(true)
    expect(run(leave, waiting(true), waiting(false)).waiting).toBe(false)
  })
})
