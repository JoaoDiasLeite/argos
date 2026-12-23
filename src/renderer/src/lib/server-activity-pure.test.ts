import { describe, it, expect } from 'vitest'
import type { ActivityPoint } from '../../../shared/ipc-contract'
import { CHART_H, CHART_W, areaPath, facts, linePath, midnights, nearest, niceMax, scaleFor, segments, usualStep, xOf, yOf } from './server-activity-pure'

const MIN = 60_000
const every10 = (values: number[], from = 0): ActivityPoint[] => values.map((v, i) => [from + i * 10 * MIN, v])

describe('niceMax', () => {
  it('rounds up to a round number', () => {
    expect(niceMax(0.42)).toBe(0.5)
    expect(niceMax(3.1)).toBe(5)
    expect(niceMax(100)).toBe(100)
    expect(niceMax(101)).toBe(200)
    expect(niceMax(2_300_000)).toBe(2_500_000)
  })

  it('never gives a scale of zero', () => {
    expect(niceMax(0)).toBe(1)
    expect(niceMax(-3)).toBe(1)
    expect(niceMax(NaN)).toBe(1)
  })
})

describe('segments', () => {
  it('keeps an even series whole', () => {
    const points = every10([1, 2, 3, 4])
    expect(usualStep(points)).toBe(10 * MIN)
    expect(segments(points)).toEqual([points])
  })

  it('cuts where samples are missing, so no line crosses the hole', () => {
    const before = every10([1, 2, 3])
    const after = every10([4, 5], 3 * 3600_000)
    expect(segments([...before, ...after])).toEqual([before, after])
  })

  it('handles one sample and none', () => {
    expect(segments([])).toEqual([])
    expect(segments([[5, 1]])).toEqual([[[5, 1]]])
    expect(usualStep([[5, 1]])).toBeNull()
  })
})

describe('scale and paths', () => {
  it('spans every series and tops the scale at a round number', () => {
    expect(scaleFor([every10([1, 7]), every10([3, 2, 12])])).toEqual({ t0: 0, t1: 20 * MIN, yMax: 20 })
    expect(scaleFor([every10([1, 7])], 100)).toEqual({ t0: 0, t1: 10 * MIN, yMax: 100 })
    expect(scaleFor([[], []])).toBeNull()
  })

  it('places a sample in the box, and holds one above the scale at the top', () => {
    const scale = { t0: 0, t1: 100, yMax: 50 }
    expect(xOf(scale, 50)).toBe(CHART_W / 2)
    expect(yOf(scale, 0)).toBe(CHART_H)
    expect(yOf(scale, 25)).toBe(CHART_H / 2)
    expect(yOf(scale, 80)).toBe(0)
    // One moment only: in the middle rather than dividing by zero.
    expect(xOf({ t0: 7, t1: 7, yMax: 1 }, 7)).toBe(CHART_W / 2)
  })

  it('draws one stroke a run of samples, and a dash for a sample alone', () => {
    const scale = { t0: 0, t1: 100, yMax: 100 }
    expect(linePath([[0, 0], [50, 50], [100, 100]], scale)).toBe('M0 100L500 50L1000 0')
    const holed: ActivityPoint[] = [[0, 0], [10, 0], [20, 0], [100, 50]]
    expect(linePath(holed, scale)).toBe('M0 100L100 100L200 100M999 50h2')
    expect(linePath([], scale)).toBe('')
  })

  it('closes the wash to the baseline, a run at a time', () => {
    const scale = { t0: 0, t1: 100, yMax: 100 }
    expect(areaPath([[0, 50], [100, 100]], scale)).toBe('M0 50L1000 0L1000 100L0 100Z')
    expect(areaPath([[0, 50]], scale)).toBe('')
  })
})

describe('nearest', () => {
  const points = every10([1, 2, 3, 4, 5])

  it('finds the closest sample in time', () => {
    expect(nearest(points, 0)).toEqual([0, 1])
    expect(nearest(points, 14 * MIN)).toEqual([10 * MIN, 2])
    expect(nearest(points, 16 * MIN)).toEqual([20 * MIN, 3])
    expect(nearest(points, 9_999 * MIN)).toEqual([40 * MIN, 5])
  })

  it('gives none inside a hole, or for an empty series', () => {
    expect(nearest(points, 9_999 * MIN, 15 * MIN)).toBeNull()
    expect(nearest([], 5)).toBeNull()
  })
})

describe('facts', () => {
  it('gives the latest, the peak with its time, and the average', () => {
    expect(facts(every10([2, 9, 4]))).toEqual({ last: [20 * MIN, 4], peak: [10 * MIN, 9], average: 5 })
    expect(facts([])).toBeNull()
  })
})

describe('midnights', () => {
  it('lists the local midnights inside the span', () => {
    const start = new Date(2026, 11, 15, 15, 0).getTime()
    const end = new Date(2026, 11, 16, 14, 50).getTime()
    expect(midnights(start, end)).toEqual([new Date(2026, 11, 16, 0, 0).getTime()])
    expect(midnights(start, start + 3600_000)).toEqual([])
  })
})
