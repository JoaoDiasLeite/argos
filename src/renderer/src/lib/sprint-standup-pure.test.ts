import { describe, it, expect } from 'vitest'
import type { Sprint } from '../types'
import { upsertStandup } from './sprint-standup-pure'

const sprint = (over: Partial<Sprint> = {}): Sprint => ({
  id: 's1',
  name: 'Sprint 1',
  startDate: '2026-12-01',
  endDate: '2026-12-14',
  status: 'active',
  items: [{ id: 'i1', title: 'Fix login', status: 'todo' } as Sprint['items'][number]],
  standups: [],
  createdAt: 1,
  updatedAt: 1,
  ...over
})

const result = { yesterday: 'Did A', today: 'Do B', blockers: '' }

describe('upsertStandup', () => {
  it('adds the standup for a day that has none', () => {
    const next = upsertStandup(sprint(), '2026-12-07', result, 50)
    expect(next.standups).toEqual([{ date: '2026-12-07', ...result, updatedAt: 50 }])
  })

  it('replaces only that day and keeps the others', () => {
    const other = { date: '2026-12-04', yesterday: 'x', today: 'y', blockers: 'z', updatedAt: 9 }
    const mine = { date: '2026-12-07', yesterday: 'old', today: 'old', blockers: 'old', updatedAt: 9 }
    const next = upsertStandup(sprint({ standups: [other, mine] }), '2026-12-07', result, 50)
    expect(next.standups).toEqual([other, { date: '2026-12-07', ...result, updatedAt: 50 }])
  })

  it('keeps the board edits made while the model ran when applied to the current sprint', () => {
    // The sprint as it was when Generate was clicked, and as it is when the answer arrives.
    const atClick = sprint()
    const nowOnBoard = sprint({
      items: [{ id: 'i1', title: 'Fix login', status: 'done' } as Sprint['items'][number], { id: 'i2', title: 'New', status: 'todo' } as Sprint['items'][number]],
      name: 'Renamed'
    })
    const next = upsertStandup(nowOnBoard, '2026-12-07', result, 50)
    expect(next.items).toEqual(nowOnBoard.items)
    expect(next.name).toBe('Renamed')
    // The snapshot would have reverted them: this is what the old path wrote.
    expect(upsertStandup(atClick, '2026-12-07', result, 50).items).toEqual(atClick.items)
  })

  it('a patch with only some fields leaves the others on the day', () => {
    const mine = { date: '2026-12-07', yesterday: 'keep', today: 'old', blockers: 'b', updatedAt: 9 }
    const next = upsertStandup(sprint({ standups: [mine] }), '2026-12-07', { today: 'new' }, 50)
    expect(next.standups[0]).toEqual({ date: '2026-12-07', yesterday: 'keep', today: 'new', blockers: 'b', updatedAt: 50 })
  })
})
