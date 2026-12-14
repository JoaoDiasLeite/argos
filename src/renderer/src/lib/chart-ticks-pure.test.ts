import { describe, it, expect } from 'vitest'
import { estimateLabelWidth, labelSpan, visibleTicks } from './chart-ticks-pure'

// About what a 9 px sans serif draws per character.
const measure = (text: string): number => text.length * 3.8

/** Centres of `n` equal slots after a 40 px axis gutter, as the usage chart lays them out. */
function centers(n: number, width: number): number[] {
  const slot = (width - 40) / n
  return Array.from({ length: n }, (_, i) => 40 + slot * i + slot / 2)
}

describe('labelSpan', () => {
  it('extends from the anchor the way SVG text-anchor does', () => {
    expect(labelSpan(100, 'start', 20)).toEqual([100, 120])
    expect(labelSpan(100, 'end', 20)).toEqual([80, 100])
    expect(labelSpan(100, 'middle', 20)).toEqual([90, 110])
  })
})

describe('visibleTicks', () => {
  const week = ['segunda 30', 'terça 1', 'quarta 2', 'quinta 3', 'sexta 4']

  it("keeps the highlighted bar's neighbour when the highlight is drawn at the chart's edge", () => {
    // A narrow window: five days in a 390 px chart, the last one highlighted and its
    // label anchored at the right edge, clear of the day before it.
    const c = centers(5, 390)
    const shown = visibleTicks({
      centers: c,
      labels: week,
      every: 1,
      highlight: { index: 4, x: 390, anchor: 'end', text: 'sexta 4 · $0.24' },
      measure
    })
    expect(shown).toEqual([0, 1, 2, 3])
  })

  it('leaves out a tick that would run into the highlighted label', () => {
    const c = centers(5, 390)
    const shown = visibleTicks({
      centers: c,
      labels: week,
      every: 1,
      highlight: { index: 2, x: c[2], anchor: 'middle', text: 'quarta 2 · $0.24 and a long tail' },
      measure
    })
    expect(shown).not.toContain(1)
    expect(shown).not.toContain(3)
    expect(shown).toEqual([0, 4])
  })

  it('leaves out a tick that would run into the one before it', () => {
    // Thirty days squeezed into a narrow chart: ticks every fourth day still collide.
    const labels = Array.from({ length: 30 }, (_, i) => `segunda ${i + 1}`)
    const c = centers(30, 300)
    const shown = visibleTicks({ centers: c, labels, every: 4, highlight: null, measure })
    for (let k = 1; k < shown.length; k++) {
      const prev = labelSpan(c[shown[k - 1]], 'middle', measure(labels[shown[k - 1]]))
      const cur = labelSpan(c[shown[k]], 'middle', measure(labels[shown[k]]))
      expect(cur[0]).toBeGreaterThanOrEqual(prev[1])
    }
    expect(shown.length).toBeLessThan(Math.ceil(30 / 4))
    expect(shown[0]).toBe(0)
  })

  it('draws every n-th tick when there is room, never the highlighted one', () => {
    const labels = Array.from({ length: 8 }, (_, i) => `d${i}`)
    const shown = visibleTicks({
      centers: centers(8, 1200),
      labels,
      every: 2,
      highlight: { index: 4, x: centers(8, 1200)[4], anchor: 'middle', text: 'd4 · $1' },
      measure
    })
    expect(shown).toEqual([0, 2, 6])
  })
})

describe('estimateLabelWidth', () => {
  it('errs wide of what a sans serif draws', () => {
    expect(estimateLabelWidth('quinta 3', 9)).toBeGreaterThan(measure('quinta 3'))
  })
})
