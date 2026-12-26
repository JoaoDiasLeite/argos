import { useLayoutEffect, useRef, useState } from 'react'
import { useLanguage, useT } from '../i18n'
import { estimateLabelWidth, visibleTicks } from '../lib/chart-ticks-pure'
import { dayDate, type Bucket } from '../lib/usage-buckets-pure'
import { dateLocale } from '../lib/usage-format'

/** "Thu 2" */
export const shortDay = (loc: string, d: string): string => {
  const dt = dayDate(d)
  return `${dt.toLocaleDateString(loc, { weekday: 'short' })} ${dt.getDate()}`
}
/** "Thu 2 Oct" */
export const longDay = (loc: string, d: string): string => `${shortDay(loc, d)} ${dayDate(d).toLocaleDateString(loc, { month: 'short' })}`
/** "29 Sep" */
export const dayMonth = (loc: string, d: string): string => dayDate(d).toLocaleDateString(loc, { day: 'numeric', month: 'short' })

/** The chart labels' size in `.us-chart-label`. */
const CHART_LABEL_PX = 9
let labelCanvas: CanvasRenderingContext2D | null | undefined

/** The drawn width of a chart label, in the app's sans serif at the labels' size. */
function measureLabel(text: string): number {
  if (labelCanvas === undefined) labelCanvas = document.createElement('canvas').getContext('2d')
  const family = getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim()
  if (!labelCanvas || !family) return estimateLabelWidth(text, CHART_LABEL_PX)
  labelCanvas.font = `${CHART_LABEL_PX}px ${family}`
  return labelCanvas.measureText(text).width
}

/**
 * A cost, or tokens, per day (per week past 92 days) as plain SVG bars, drawn in pixels against the
 * measured width so the 9 px labels stay 9 px. The highlighted bar (the selected one, or
 * the latest) is solid and its label carries its total.
 */
export default function UsageChart({
  buckets,
  max,
  tickEvery,
  weekly,
  selected,
  onSelect,
  format,
  axis,
  aria
}: {
  buckets: Bucket[]
  max: number
  tickEvery: number
  weekly: boolean
  selected: string | null
  onSelect: (key: string) => void
  /** A bar's value, in its label and tooltip. */
  format: (n: number) => string
  /** The value on the y axis. */
  axis: (n: number) => string
  aria: string
}) {
  const t = useT()
  const { locale } = useLanguage()
  const loc = dateLocale(locale)
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setWidth(el.clientWidth)
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const H = 130
  const base = 110
  const top = 16
  const left = 40
  const n = buckets.length
  const slot = n > 0 && width > left ? (width - left) / n : 0
  const barW = Math.max(1, Math.min(slot * 0.8, slot - 1, 72))
  const hi = selected ?? buckets[n - 1]?.key
  const hiIdx = buckets.findIndex((b) => b.key === hi)
  const cx = (i: number) => left + slot * i + slot / 2
  const hiX = hiIdx >= 0 ? cx(hiIdx) : 0
  const hiAnchor = hiX > width - 70 ? 'end' : hiX < left + 50 ? 'start' : 'middle'
  const labelOf = (b: Bucket) => (weekly ? dayMonth(loc, b.from) : shortDay(loc, b.from))
  const hiText = hiIdx >= 0 ? `${labelOf(buckets[hiIdx])} · ${format(buckets[hiIdx].value)}` : ''
  const hiLabelX = hiAnchor === 'end' ? width : hiAnchor === 'start' ? left : hiX
  // A tick is left out only where its text would touch the highlighted label or the tick
  // before it, measured in the labels' own font.
  const ticks = new Set(
    width > 0
      ? visibleTicks({
          centers: buckets.map((_, i) => cx(i)),
          labels: buckets.map(labelOf),
          every: tickEvery,
          highlight: hiIdx >= 0 ? { index: hiIdx, x: hiLabelX, anchor: hiAnchor, text: hiText } : null,
          measure: measureLabel
        })
      : []
  )

  return (
    <div className="us-chart" ref={ref}>
      {width > 0 && (
        <svg width={width} height={H} role="img" aria-label={aria}>
          <line className="us-chart-base" x1={left} y1={base} x2={width} y2={base} />
          <text className="us-chart-label" x={0} y={top + 3}>{axis(max)}</text>
          <text className="us-chart-label" x={0} y={base}>{axis(0)}</text>
          {buckets.map((b, i) => {
            const h = (b.value / max) * (base - top)
            const x = left + slot * i + (slot - barW) / 2
            const tip = t('usage.chart.tip', {
              label: weekly ? t('usage.chart.weekOf', { date: dayMonth(loc, b.from) }) : longDay(loc, b.from),
              cost: format(b.value)
            })
            const pick = () => onSelect(b.key)
            return (
              <g
                key={b.key}
                className="us-chart-col"
                role="button"
                tabIndex={0}
                aria-label={tip}
                aria-pressed={selected === b.key}
                onClick={pick}
                onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), pick())}
              >
                <title>{tip}</title>
                <rect className="us-chart-hit" x={left + slot * i} y={top} width={slot} height={base - top} />
                {b.value > 0 && (
                  <rect className={`us-chart-bar${b.key === hi ? ' on' : ''}`} x={x} y={base - h} width={barW} height={Math.max(h, 1)} />
                )}
              </g>
            )
          })}
          {buckets.map((b, i) =>
            ticks.has(i) ? (
              <text key={b.key} className="us-chart-label" x={cx(i)} y={H - 3} textAnchor="middle">
                {labelOf(b)}
              </text>
            ) : null
          )}
          {hiIdx >= 0 && (
            <text className="us-chart-label hi" x={hiLabelX} y={H - 3} textAnchor={hiAnchor}>
              {hiText}
            </text>
          )}
        </svg>
      )}
    </div>
  )
}
