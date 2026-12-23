/**
 * Pure helpers of the server sheet's Activity view (components/ServerActivity.tsx): where a
 * series' line goes in its box, where it breaks, and what to say of it. Free of React.
 */

import type { ActivityPoint } from '../../../shared/ipc-contract'

/** The box every chart is drawn in; the SVG stretches it to the width it has. */
export const CHART_W = 1000
export const CHART_H = 100

/** A round number at or above `value`, for the top of a scale: 1, 2, 2.5, 5 times a power of ten. */
export function niceMax(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1
  const pow = 10 ** Math.floor(Math.log10(value))
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (value <= step * pow * (1 + 1e-9)) return step * pow
  }
  return 10 * pow
}

/** The usual time between two samples: the median of the steps. Null with fewer than two. */
export function usualStep(points: readonly ActivityPoint[]): number | null {
  if (points.length < 2) return null
  const steps: number[] = []
  for (let i = 1; i < points.length; i++) steps.push(points[i][0] - points[i - 1][0])
  steps.sort((a, b) => a - b)
  return steps[Math.floor(steps.length / 2)]
}

/**
 * The series cut where samples are missing (the server was off, or the collector was): a
 * line is not drawn across a hole, which would invent the values in it.
 */
export function segments(points: readonly ActivityPoint[]): ActivityPoint[][] {
  const step = usualStep(points)
  const out: ActivityPoint[][] = []
  let cur: ActivityPoint[] = []
  for (let i = 0; i < points.length; i++) {
    if (i > 0 && step !== null && step > 0 && points[i][0] - points[i - 1][0] > step * 2.5) {
      out.push(cur)
      cur = []
    }
    cur.push(points[i])
  }
  if (cur.length) out.push(cur)
  return out
}

export interface Scale {
  t0: number
  t1: number
  yMax: number
}

/** The span of time and the top of the scale that hold every series given. */
export function scaleFor(all: readonly (readonly ActivityPoint[])[], fixedMax?: number): Scale | null {
  let t0 = Infinity
  let t1 = -Infinity
  let top = 0
  for (const points of all) {
    for (const [at, v] of points) {
      if (at < t0) t0 = at
      if (at > t1) t1 = at
      if (v > top) top = v
    }
  }
  if (!Number.isFinite(t0)) return null
  return { t0, t1, yMax: fixedMax ?? niceMax(top) }
}

const fix = (n: number): string => (Math.round(n * 10) / 10).toString()

export function xOf(scale: Scale, at: number): number {
  return scale.t1 === scale.t0 ? CHART_W / 2 : ((at - scale.t0) / (scale.t1 - scale.t0)) * CHART_W
}

export function yOf(scale: Scale, value: number): number {
  return CHART_H - Math.min(1, Math.max(0, value / scale.yMax)) * CHART_H
}

/** The line's path, broken at the holes. A sample alone between two holes is a short dash. */
export function linePath(points: readonly ActivityPoint[], scale: Scale): string {
  return segments(points)
    .map((seg) =>
      seg.length === 1
        ? `M${fix(xOf(scale, seg[0][0]) - 1)} ${fix(yOf(scale, seg[0][1]))}h2`
        : seg.map(([at, v], i) => `${i ? 'L' : 'M'}${fix(xOf(scale, at))} ${fix(yOf(scale, v))}`).join('')
    )
    .join('')
}

/** The same line closed down to the baseline, for the wash under a single series. */
export function areaPath(points: readonly ActivityPoint[], scale: Scale): string {
  return segments(points)
    .filter((seg) => seg.length > 1)
    .map((seg) => {
      const line = seg.map(([at, v], i) => `${i ? 'L' : 'M'}${fix(xOf(scale, at))} ${fix(yOf(scale, v))}`).join('')
      return `${line}L${fix(xOf(scale, seg[seg.length - 1][0]))} ${CHART_H}L${fix(xOf(scale, seg[0][0]))} ${CHART_H}Z`
    })
    .join('')
}

/** The sample closest in time, or null when the series is empty or none is within `within` ms. */
export function nearest(points: readonly ActivityPoint[], at: number, within = Infinity): ActivityPoint | null {
  let best: ActivityPoint | null = null
  let lo = 0
  let hi = points.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const p = points[mid]
    if (!best || Math.abs(p[0] - at) < Math.abs(best[0] - at)) best = p
    if (p[0] < at) lo = mid + 1
    else hi = mid - 1
  }
  return best && Math.abs(best[0] - at) <= within ? best : null
}

export interface SeriesFacts {
  last: ActivityPoint
  peak: ActivityPoint
  average: number
}

export function facts(points: readonly ActivityPoint[]): SeriesFacts | null {
  if (!points.length) return null
  let peak = points[0]
  let sum = 0
  for (const p of points) {
    if (p[1] > peak[1]) peak = p
    sum += p[1]
  }
  return { last: points[points.length - 1], peak, average: sum / points.length }
}

/** The local midnights strictly inside the span, for the day lines. */
export function midnights(t0: number, t1: number): number[] {
  const out: number[] = []
  const d = new Date(t0)
  d.setHours(24, 0, 0, 0)
  while (d.getTime() < t1 && out.length < 10) {
    out.push(d.getTime())
    d.setDate(d.getDate() + 1)
  }
  return out
}
