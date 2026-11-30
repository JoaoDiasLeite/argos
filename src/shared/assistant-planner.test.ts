import { describe, expect, it } from 'vitest'
import { PLANNER_DAY_CHOICES, moveSprintItem, plannerDayChoice, plannerDayIndex, withPlannerTask } from './assistant-planner'

describe('the day choices', () => {
  it('map to the Planner day index and back', () => {
    expect(PLANNER_DAY_CHOICES.map(plannerDayIndex)).toEqual([null, 0, 1, 2, 3, 4, 5, 6])
    expect([null, 0, 3, 6, 7, -1, 1.5].map((i) => plannerDayChoice(i as number | null))).toEqual(['unscheduled', 'mon', 'thu', 'sun', 'unscheduled', 'unscheduled', 'unscheduled'])
  })
})

describe('withPlannerTask: the Planner\'s own "add a task"', () => {
  const week = { weekStart: '2026-11-23', tasks: [{ id: 't1', title: 'Old', day: 0, done: true }] }

  it('appends a task as the Planner makes one', () => {
    expect(withPlannerTask(week, { title: '  Review\nthe PR ', day: 3 }, 'new')).toEqual({
      weekStart: '2026-11-23',
      tasks: [week.tasks[0], { id: 'new', title: 'Review the PR', day: 3, done: false, effort: 'medium' }]
    })
    expect(withPlannerTask(week, { title: 'Backlog', day: null }, 'b')?.tasks[1]).toEqual({ id: 'b', title: 'Backlog', day: null, done: false, effort: 'medium' })
  })

  it('refuses a title the Planner would not take and a day that is not one', () => {
    for (const title of ['', '  ', 'x'.repeat(501)]) expect(withPlannerTask(week, { title, day: 0 }, 'x')).toBeNull()
    for (const day of [7, -1, 2.5]) expect(withPlannerTask(week, { title: 'x', day }, 'x')).toBeNull()
  })
})

describe("moveSprintItem: the sprint board's own move", () => {
  const item = { id: 'i1', title: 'DNS', status: 'done', completedAt: 5, prevStatus: 'in-progress' }
  const a = { id: 'a', status: 'active', items: [item, { id: 'i2', title: 'x', status: 'todo' }], updatedAt: 1 }
  const b = { id: 'b', status: 'planning', items: [{ id: 'i3', title: 'y', status: 'todo' }], updatedAt: 1 }

  it('takes the item out of one sprint and puts it at the end of the other, started over', () => {
    const moved = moveSprintItem(a, b, 'i1', 99)
    expect(moved?.from).toEqual({ ...a, items: [a.items[1]], updatedAt: 99 })
    expect(moved?.to).toEqual({ ...b, items: [b.items[0], { ...item, completedAt: null, prevStatus: null }], updatedAt: 99 })
  })

  it('moves nothing into or out of a completed sprint, within one sprint, or an item that left', () => {
    expect(moveSprintItem({ ...a, status: 'completed' }, b, 'i1', 9)).toBeNull()
    expect(moveSprintItem(a, { ...b, status: 'completed' }, 'i1', 9)).toBeNull()
    expect(moveSprintItem(a, a, 'i1', 9)).toBeNull()
    expect(moveSprintItem(a, b, 'i3', 9)).toBeNull()
  })
})
