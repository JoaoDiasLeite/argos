/**
 * Which axis labels a bar chart can draw under its bars without any two touching.
 *
 * The highlighted bar's label (its day and total) always shows; a regular tick is left
 * out only when its text would actually overlap that label or the tick drawn before it.
 * Deciding by the labels' real extent, rather than by a fixed distance from the
 * highlighted bar, keeps the neighbour of the highlighted bar when the window is narrow
 * and the label sits at the chart's edge, away from it.
 */

export type LabelAnchor = 'start' | 'middle' | 'end'

export interface HighlightLabel {
  index: number
  /** Where the label is anchored, in the chart's pixels. */
  x: number
  anchor: LabelAnchor
  text: string
}

export interface TickLayout {
  /** The x of each bucket's centre, in order. */
  centers: readonly number[]
  labels: readonly string[]
  /** Only every n-th bucket carries a tick. */
  every: number
  highlight: HighlightLabel | null
  /** The drawn width of a label, in pixels. */
  measure: (text: string) => number
  /** Free space kept between two labels. */
  gap?: number
}

/** The horizontal extent of a label of width `w` anchored at `x`. */
export function labelSpan(x: number, anchor: LabelAnchor, w: number): [number, number] {
  if (anchor === 'start') return [x, x + w]
  if (anchor === 'end') return [x - w, x]
  return [x - w / 2, x + w / 2]
}

const overlaps = (a: [number, number], b: [number, number], gap: number): boolean => a[0] < b[1] + gap && b[0] < a[1] + gap

/** The bucket indexes whose tick label is drawn, in order. */
export function visibleTicks({ centers, labels, every, highlight, measure, gap = 6 }: TickLayout): number[] {
  const step = Math.max(1, Math.floor(every))
  const hiSpan = highlight ? labelSpan(highlight.x, highlight.anchor, measure(highlight.text)) : null
  const shown: number[] = []
  let last: [number, number] | null = null
  for (let i = 0; i < centers.length; i += step) {
    if (highlight && i === highlight.index) continue
    const span = labelSpan(centers[i], 'middle', measure(labels[i] ?? ''))
    if (hiSpan && overlaps(span, hiSpan, gap)) continue
    if (last && overlaps(span, last, gap)) continue
    shown.push(i)
    last = span
  }
  return shown
}

/** A width for a label when the real one cannot be measured: on the wide side for a sans
 *  serif, so an estimate leaves a label out rather than let two touch. */
export function estimateLabelWidth(text: string, fontPx: number): number {
  return text.length * fontPx * 0.6
}
