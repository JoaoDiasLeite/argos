import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { UsageReport, UsageEntry, SourceInfo, UsageLimits, AccountPlanUsage, AssistantUsageResult } from '../types'
import { useAssistant } from '../hooks/useLabs'
import { useToolLimits } from '../hooks/useToolLimits'
import { shortModel } from '../lib/model-id'
import { dateLocale, relTime } from '../lib/usage-format'
import LimitCards from './LimitCards'
import './views.css'
import './UsageView.css'
import { useLanguage, useT } from '../i18n'
import { plural, type MessageKey } from '../../../shared/i18n'
import { formatCompact, formatUsd, formatUsdWhole } from '../lib/number-format-pure'
import { estimateLabelWidth, visibleTicks } from '../lib/chart-ticks-pure'

// ── Formatting ──────────────────────────────────────────────────────────────

/** "$9" / "$0.42" for the chart's y label. */
const fmtAxis = (n: number, locale: string | undefined): string => (n >= 10 ? formatUsdWhole(n, locale) : formatUsd(n, locale))

type RangeKey = '2d' | 'week' | 'month' | 'year' | 'all'
const RANGES: { key: RangeKey; label: MessageKey; days: number | null; caption: MessageKey }[] = [
  { key: '2d', label: 'usage.range.2d.label', days: 2, caption: 'usage.range.2d.caption' },
  { key: 'week', label: 'usage.range.week.label', days: 7, caption: 'usage.range.week.caption' },
  { key: 'month', label: 'usage.range.month.label', days: 30, caption: 'usage.range.month.caption' },
  { key: 'year', label: 'usage.range.year.label', days: 365, caption: 'usage.range.year.caption' },
  { key: 'all', label: 'usage.range.all.label', days: null, caption: 'usage.range.all.caption' }
]

const pad2 = (n: number): string => String(n).padStart(2, '0')
const ymd = (dt: Date): string => `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`
const dayDate = (d: string): Date => new Date(`${d}T00:00:00`)
/** "Thu 2" */
const shortDay = (loc: string, d: string): string => {
  const dt = dayDate(d)
  return `${dt.toLocaleDateString(loc, { weekday: 'short' })} ${dt.getDate()}`
}
/** "Thu 2 Oct" */
const longDay = (loc: string, d: string): string => `${shortDay(loc, d)} ${dayDate(d).toLocaleDateString(loc, { month: 'short' })}`
/** "29 Sep" */
const dayMonth = (loc: string, d: string): string => dayDate(d).toLocaleDateString(loc, { day: 'numeric', month: 'short' })

// ── Budgets ─────────────────────────────────────────────────────────────────

type Level = 'ok' | 'warn' | 'err'
const budgetLevel = (pct: number): Level => (pct >= 90 ? 'err' : pct >= 70 ? 'warn' : 'ok')

function Bar({ pct, level }: { pct: number; level: Level }) {
  return (
    <div className="us-bar">
      <span className={level} style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
    </div>
  )
}

function RefreshIcon({ spinning }: { spinning: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={spinning ? 'spin' : ''} aria-hidden="true">
      <polyline points="23 4 23 10 17 10" />
      <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
    </svg>
  )
}

function ChartIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 3v18h18" />
      <path d="M8 17v-5M13 17V8M18 17v-9" />
    </svg>
  )
}

// ── Chart ───────────────────────────────────────────────────────────────────

type Bucket = { key: string; label: string; cost: number; from: string; to: string }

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
 * Cost per day (per week past 92 days) as plain SVG bars, drawn in pixels against the
 * measured width so the 9 px labels stay 9 px. The highlighted bar (the selected one, or
 * the latest) is solid and its label carries its total.
 */
function CostChart({
  buckets,
  max,
  tickEvery,
  weekly,
  selected,
  onSelect
}: {
  buckets: Bucket[]
  max: number
  tickEvery: number
  weekly: boolean
  selected: string | null
  onSelect: (key: string) => void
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
  const hiText = hiIdx >= 0 ? `${labelOf(buckets[hiIdx])} · ${formatUsd(buckets[hiIdx].cost, locale)}` : ''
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
        <svg width={width} height={H} role="img" aria-label={t('usage.chart.aria')}>
          <line className="us-chart-base" x1={left} y1={base} x2={width} y2={base} />
          <text className="us-chart-label" x={0} y={top + 3}>{fmtAxis(max, locale)}</text>
          <text className="us-chart-label" x={0} y={base}>$0</text>
          {buckets.map((b, i) => {
            const h = (b.cost / max) * (base - top)
            const x = left + slot * i + (slot - barW) / 2
            const tip = t('usage.chart.tip', {
              label: weekly ? t('usage.chart.weekOf', { date: dayMonth(loc, b.from) }) : longDay(loc, b.from),
              cost: formatUsd(b.cost, locale)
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
                {b.cost > 0 && (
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

// ── View ────────────────────────────────────────────────────────────────────

type Agg = {
  cost: number
  inTok: number
  outTok: number
  cacheTok: number
  byModel: { model: string; costUsd: number; inputTokens: number; outputTokens: number }[]
  byProject: { project: string; costUsd: number; tokens: number; distros: string[] }[]
}

function aggregate(entries: UsageEntry[], srcMeta: Map<string, SourceInfo>): Agg {
  let cost = 0
  let inTok = 0
  let outTok = 0
  let cacheTok = 0
  const byModel = new Map<string, { costUsd: number; inputTokens: number; outputTokens: number }>()
  const byProject = new Map<string, { costUsd: number; tokens: number; distros: Set<string> }>()
  for (const e of entries) {
    cost += e.costUsd
    inTok += e.inputTokens
    outTok += e.outputTokens
    cacheTok += e.cacheTokens
    const m = byModel.get(e.model) ?? { costUsd: 0, inputTokens: 0, outputTokens: 0 }
    m.costUsd += e.costUsd
    m.inputTokens += e.inputTokens
    m.outputTokens += e.outputTokens
    byModel.set(e.model, m)
    const p = byProject.get(e.project) ?? { costUsd: 0, tokens: 0, distros: new Set<string>() }
    p.costUsd += e.costUsd
    p.tokens += e.inputTokens + e.outputTokens
    const src = srcMeta.get(e.source)
    if (src?.kind === 'wsl') p.distros.add(src.distro ?? src.label)
    byProject.set(e.project, p)
  }
  return {
    cost,
    inTok,
    outTok,
    cacheTok,
    byModel: [...byModel.entries()].map(([model, v]) => ({ model, ...v })).sort((a, b) => b.costUsd - a.costUsd),
    byProject: [...byProject.entries()]
      .map(([project, v]) => ({ project, costUsd: v.costUsd, tokens: v.tokens, distros: [...v.distros] }))
      .sort((a, b) => b.costUsd - a.costUsd)
  }
}

export default function UsageView() {
  const t = useT()
  const { locale } = useLanguage()
  const loc = dateLocale(locale)
  const [report, setReport] = useState<UsageReport | null>(null)
  const [sources, setSources] = useState<SourceInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [range, setRange] = useState<RangeKey>('week')
  const [activeSources, setActiveSources] = useState<Set<string>>(new Set())
  const [limits, setLimits] = useState<UsageLimits>({ hourUsd: 10, sessionUsd: 25, weekUsd: 150 })
  const [editingLimits, setEditingLimits] = useState(false)
  const [selectedDay, setSelectedDay] = useState<string | null>(null)
  const { tools, claudeReport: planReport, refresh: refreshLimits } = useToolLimits()
  // 'all' or an accountKey: scopes the cost history. The cards have their own switch.
  const [accountFilter, setAccountFilter] = useState<string>('all')

  const apply = (rep: UsageReport, srcs: SourceInfo[], lim: UsageLimits) => {
    setReport(rep)
    // The cost is Claude's: Codex keeps no token counts here, so its sources add nothing.
    const own = srcs.filter((s) => s.provider !== 'codex')
    setSources(own)
    setLimits(lim)
    setActiveSources((prev) => (prev.size ? prev : new Set(own.map((s) => s.id))))
  }

  // Recompute in the background (no full-screen spinner) and update in place.
  const refresh = async () => {
    setRefreshing(true)
    // Read side by side: the slowest CLI holds back the button, not the new cost.
    const limitsRead = refreshLimits()
    try {
      const [rep, srcs, cfg] = await Promise.all([
        window.electronAPI.ccUsage(true),
        window.electronAPI.ccSources(),
        window.electronAPI.getConfig()
      ])
      apply(rep, srcs, cfg.limits)
      await limitsRead
    } finally {
      setRefreshing(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    const init = async () => {
      // Paint the cached report (main decides when it is too old to reuse); the refresh
      // button is the only thing that forces a new sweep of the transcripts.
      const [rep, srcs, cfg] = await Promise.all([
        window.electronAPI.ccUsage(false),
        window.electronAPI.ccSources(),
        window.electronAPI.getConfig()
      ])
      if (cancelled) return
      apply(rep, srcs, cfg.limits)
      setLoading(false)
    }
    init()
    return () => {
      cancelled = true
    }
  }, [])

  // Argos's own tally per day (labs, and its switch), for the range on screen: the model's
  // calls are not in the CLIs' logs the report reads, so they are shown apart.
  const argosOn = useAssistant()
  const [argosUsage, setArgosUsage] = useState<AssistantUsageResult | null>(null)
  const rangeDays = RANGES.find((r) => r.key === range)?.days ?? 365
  useEffect(() => {
    if (argosOn !== true) {
      setArgosUsage(null)
      return
    }
    let live = true
    window.electronAPI
      .assistantUsage(rangeDays)
      .then((u) => {
        if (live) setArgosUsage(u)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [argosOn, rangeDays])
  const argosDays = (argosUsage?.days ?? []).filter((d) => d.questions > 0)

  // A different range draws different bars; a day picked in the old one means nothing.
  useEffect(() => setSelectedDay(null), [range, accountFilter])

  const toggleSource = (id: string) => {
    setActiveSources((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const saveLimits = async (next: UsageLimits) => {
    setLimits(next)
    await window.electronAPI.setLimits(next)
  }

  // Accounts the history can be scoped to: every login the poller knows, except ones with no login.
  const accounts = useMemo(
    () =>
      (planReport?.accounts ?? [])
        .filter((a) => !(a.status === 'no-credentials' && a.windows.length === 0))
        .sort((a, b) => Number(!!b.isDefault) - Number(!!a.isDefault)),
    [planReport]
  )
  // An account that went away (logged out) drops the filter back to All.
  useEffect(() => {
    if (accountFilter !== 'all' && !accounts.some((a) => a.accountKey === accountFilter)) setAccountFilter('all')
  }, [accounts, accountFilter])

  // Which usage sources belong to an account: email match first. The env-name fallback
  // only applies to sources WITHOUT their own identity — otherwise an account whose
  // managed login lives locally would wrongly swallow another account's Local source.
  const sourcesFor = (acc: AccountPlanUsage | undefined): Set<string> => {
    const ids = new Set<string>()
    for (const s of sources) {
      if (acc?.email && s.account?.email === acc.email) ids.add(s.id)
      else if (!s.account?.email && acc?.envs?.includes(s.kind === 'wsl' ? s.label : 'Local')) ids.add(s.id)
    }
    return ids
  }

  const selectedAcc = accountFilter === 'all' ? undefined : accounts.find((a) => a.accountKey === accountFilter)
  const accountSources = selectedAcc ? sourcesFor(selectedAcc) : null
  // The sources the history uses: the chip toggles, within the selected account.
  const effectiveSources = accountSources
    ? new Set([...accountSources].filter((id) => activeSources.has(id)))
    : activeSources
  const shownSources = accountSources ? sources.filter((s) => accountSources.has(s.id)) : sources
  const srcMeta = useMemo(() => new Map(sources.map((s) => [s.id, s])), [sources])

  const view = useMemo(() => {
    if (!report) return null
    const days = RANGES.find((r) => r.key === range)?.days ?? null
    const cutoff = days ? ymd(new Date(Date.now() - (days - 1) * 86400_000)) : null
    const entries = report.entries.filter(
      (e) => effectiveSources.has(e.source) && e.day !== 'unknown' && (!cutoff || e.day >= cutoff)
    )
    const byDay = new Map<string, number>()
    for (const e of entries) byDay.set(e.day, (byDay.get(e.day) ?? 0) + e.costUsd)
    return { entries, byDay, total: aggregate(entries, srcMeta) }
  }, [report, range, activeSources, srcMeta, accountFilter, accounts])

  // A CONTINUOUS timeline (empty days at $0) over the range, clamped to the first active
  // day; past 92 days it buckets by week to stay legible.
  const chart = useMemo(() => {
    if (!view) return null
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    const days = RANGES.find((r) => r.key === range)?.days ?? null
    const firstDay = [...view.byDay.keys()].sort()[0]
    let start: Date
    if (days) {
      start = new Date(today)
      start.setDate(start.getDate() - (days - 1))
    } else {
      start = firstDay ? dayDate(firstDay) : new Date(today)
    }
    if (firstDay && dayDate(firstDay) > start) start = dayDate(firstDay)
    if (start > today) start = new Date(today)
    const spanDays = Math.round((today.getTime() - start.getTime()) / 86_400_000) + 1
    const weekly = spanDays > 92
    const buckets: Bucket[] = []
    if (!weekly) {
      const cur = new Date(start)
      for (let i = 0; i < spanDays; i++) {
        const k = ymd(cur)
        buckets.push({ key: k, label: k, cost: view.byDay.get(k) ?? 0, from: k, to: k })
        cur.setDate(cur.getDate() + 1)
      }
    } else {
      const cur = new Date(start)
      cur.setDate(cur.getDate() - ((cur.getDay() + 6) % 7)) // align to Monday
      while (cur <= today) {
        let sum = 0
        for (let i = 0; i < 7; i++) {
          sum += view.byDay.get(ymd(new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + i))) ?? 0
        }
        const end = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + 6)
        buckets.push({ key: ymd(cur), label: ymd(cur), cost: sum, from: ymd(cur), to: ymd(end) })
        cur.setDate(cur.getDate() + 7)
      }
    }
    const max = Math.max(...buckets.map((b) => b.cost), 0.0001)
    const tickEvery = Math.max(1, Math.ceil(buckets.length / 8))
    return { buckets, max, weekly, tickEvery }
  }, [view, range])

  const selBucket = chart?.buckets.find((b) => b.key === selectedDay) ?? null
  // The tables follow the selected bar; the numbers row stays on the whole range.
  const tables = useMemo(() => {
    if (!view) return null
    if (!selBucket) return view.total
    return aggregate(
      view.entries.filter((e) => e.day >= selBucket.from && e.day <= selBucket.to),
      srcMeta
    )
  }, [view, selBucket, srcMeta])

  // The limits do not wait for the history, and show when there is none.
  const page = (body: ReactNode) => (
    <div className="view">
      <div className="us-main">
        <div className="us-head">
          <div className="us-head-text">
            <h1>{t('usage.title')}</h1>
            {report && (
              <p className="us-sub">
                {refreshing ? t('usage.refreshing') : t('usage.updated', { when: relTime(t, locale, report.generatedAt) })}
              </p>
            )}
          </div>
          <button className="btn-ghost us-icon-btn" onClick={refresh} disabled={refreshing} aria-label={t('usage.refresh')} title={t('usage.refresh')}>
            <RefreshIcon spinning={refreshing} />
          </button>
        </div>
        <div className="us-body">
          <LimitCards tools={tools} onRefresh={refreshLimits} />
          {body}
        </div>
      </div>
    </div>
  )

  if (loading)
    return page(
      <div className="us-state">
        <div className="view-spinner" />
        <p className="help">{t('usage.loading')}</p>
      </div>
    )
  if (!report || !view || !chart || !tables)
    return page(
      <div className="us-state">
        <span className="us-muted"><ChartIcon /></span>
        <p className="help">{t('usage.empty')}</p>
      </div>
    )

  const rangeInfo = RANGES.find((r) => r.key === range)!
  const tot = view.total
  const cacheShare = tot.inTok + tot.cacheTok > 0 ? Math.round((tot.cacheTok / (tot.inTok + tot.cacheTok)) * 100) : 0

  const win = report.windows

  return page(
    <>
      <section className="us-cost">
        <div className="us-cost-head">
          <div className="us-cost-title">
            <h2>{t('usage.cost.title')}</h2>
            <p className="us-sub">{t('usage.cost.sub')}</p>
          </div>
          <div className="seg-control">
            {RANGES.map((r) => (
              <button key={r.key} className={range === r.key ? 'on' : ''} onClick={() => setRange(r.key)}>
                {t(r.label)}
              </button>
            ))}
          </div>
        </div>
        {(accounts.length > 1 || shownSources.length > 1) && (
          <div className="us-range-row">
            {accounts.length > 1 && (
              <div className="seg-control us-accounts" role="group" aria-label={t('usage.limits.accounts', { tool: 'Claude' })}>
                <button className={accountFilter === 'all' ? 'on' : ''} aria-pressed={accountFilter === 'all'} onClick={() => setAccountFilter('all')}>
                  {t('usage.plan.all')}
                </button>
                {accounts.map((a) => (
                  <button
                    key={a.accountKey}
                    className={accountFilter === a.accountKey ? 'on' : ''}
                    aria-pressed={accountFilter === a.accountKey}
                    onClick={() => setAccountFilter(a.accountKey)}
                    title={a.email}
                  >
                    {a.accountName}
                  </button>
                ))}
              </div>
            )}
            <span className="us-grow" />
            {shownSources.length > 1 &&
              shownSources.map((s) => (
                <button
                  key={s.id}
                  className={`chip us-src${activeSources.has(s.id) ? ' on' : ''}`}
                  onClick={() => toggleSource(s.id)}
                  aria-pressed={activeSources.has(s.id)}
                  title={s.account?.email}
                >
                  {s.label}
                </button>
              ))}
          </div>
        )}

        <div className="us-cost-row">
          <div className="us-cost-main">
            <div className="us-stats">
              <div className="us-stat">
                <span className="us-num">{formatUsd(tot.cost, locale)}</span>
                <span className="us-cap">{t(rangeInfo.caption)}</span>
              </div>
              <div className="us-stat">
                <span className="us-num">{formatCompact(tot.inTok, locale)}</span>
                <span className="us-cap">{t('usage.stats.input')}</span>
              </div>
              <div className="us-stat">
                <span className="us-num">{formatCompact(tot.outTok, locale)}</span>
                <span className="us-cap">{t('usage.stats.output')}</span>
              </div>
              <div className="us-stat">
                <span className="us-num">{formatCompact(tot.cacheTok, locale)}</span>
                <span className="us-cap">{t('usage.stats.cache', { share: cacheShare })}</span>
              </div>
            </div>

            <CostChart
              buckets={chart.buckets}
              max={chart.max}
              tickEvery={chart.tickEvery}
              weekly={chart.weekly}
              selected={selBucket?.key ?? null}
              onSelect={(k) => setSelectedDay((cur) => (cur === k ? null : k))}
            />
            <p className="help">
              {selBucket
                ? t('usage.chart.showing', {
                    what: chart.weekly ? t('usage.chart.theWeekOf', { date: dayMonth(loc, selBucket.from) }) : longDay(loc, selBucket.from)
                  })
                : chart.weekly
                  ? t('usage.chart.clickWeek')
                  : t('usage.chart.clickDay')}
            </p>
          </div>

          <div className="us-budgets">
            <div className="us-sec-head">
              <h3>{t('usage.budgets.title')}</h3>
              {/* The windows are fresher than the history above: they carry their own time. */}
              <span className="us-muted">{t('usage.updated', { when: relTime(t, locale, report.windowsAt) })}</span>
              <span className="us-grow" />
              <button className="btn-ghost small" onClick={() => setEditingLimits((v) => !v)}>
                {editingLimits ? t('settings.sheet.done') : t('common.edit')}
              </button>
            </div>
            {editingLimits && (
              <div className="us-budget-edit">
                {(['hourUsd', 'sessionUsd', 'weekUsd'] as const).map((k) => (
                  <label key={k} className="us-budget-field">
                    <span>{k === 'hourUsd' ? t('usage.budgets.hour') : k === 'sessionUsd' ? t('usage.budgets.session') : t('usage.budgets.week')}</span>
                    <input
                      className="text-input"
                      type="number"
                      min={0}
                      placeholder={t('usage.budgets.off')}
                      value={limits[k] || ''}
                      onChange={(e) => saveLimits({ ...limits, [k]: Number(e.target.value) || 0 })}
                    />
                  </label>
                ))}
              </div>
            )}
            {(
              [
                [t('usage.budgets.lastHour'), win.hour.costUsd, limits.hourUsd],
                [t('usage.budgets.lastSession'), win.session.costUsd, limits.sessionUsd],
                [t('usage.budgets.lastWeek'), win.week.costUsd, limits.weekUsd]
              ] as const
            ).map(([label, cost, cap]) => {
              const pct = cap > 0 ? (cost / cap) * 100 : 0
              return (
                <div key={label} className="us-limit">
                  <div className="us-limit-head">
                    <span className="us-limit-label">{label}</span>
                    <span className="us-budget-figs">
                      <span className="us-mono">{formatUsd(cost, locale)}</span>
                      <span className="us-muted">{cap > 0 ? t('usage.budgets.of', { cap }) : t('usage.budgets.none')}</span>
                    </span>
                  </div>
                  {cap > 0 && <Bar pct={pct} level={budgetLevel(pct)} />}
                </div>
              )
            })}
          </div>
        </div>

        {tables.byModel.length === 0 ? (
          <p className="help us-tables-empty">{t('usage.tables.empty')}</p>
        ) : (
          <div className="us-tables">
            <table className="us-table">
              <thead>
                <tr><th>{t('usage.tables.model')}</th><th className="r">{t('usage.tables.in')}</th><th className="r">{t('usage.tables.out')}</th><th className="r">{t('usage.tables.cost')}</th></tr>
              </thead>
              <tbody>
                {tables.byModel.map((m) => (
                  <tr key={m.model}>
                    <td className="us-mono" title={m.model}>{shortModel(m.model)}</td>
                    <td className="r">{formatCompact(m.inputTokens, locale)}</td>
                    <td className="r">{formatCompact(m.outputTokens, locale)}</td>
                    <td className="r">{formatUsd(m.costUsd, locale)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <table className="us-table">
              <thead>
                <tr><th>{t('usage.tables.project')}</th><th className="r">{t('usage.tables.tokens')}</th><th className="r">{t('usage.tables.cost')}</th></tr>
              </thead>
              <tbody>
                {tables.byProject.map((p) => (
                  <tr key={p.project}>
                    <td>
                      <span className="us-project">
                        <span className="us-project-name">{p.project}</span>
                        {p.distros.map((d) => (
                          <span key={d} className="chip">{d}</span>
                        ))}
                      </span>
                    </td>
                    <td className="r">{formatCompact(p.tokens, locale)}</td>
                    <td className="r">{formatUsd(p.costUsd, locale)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {argosOn === true && (
        <section className="us-argos">
          <div className="us-sec-head">
            <h2>{t('usage.argos.title')}</h2>
          </div>
          {argosDays.length === 0 ? (
            <p className="help">{t('usage.argos.empty')}</p>
          ) : (
            argosDays.map((d) => (
              <div key={d.day} className="us-limit">
                <div className="us-limit-head">
                  <span className="us-limit-label">{d.day}</span>
                  <span className="us-budget-figs">
                    <span className="us-muted">{plural(t, 'usage.argos.row', d.questions, { cost: formatUsd(d.costUsd, locale, 3) })}</span>
                  </span>
                </div>
              </div>
            ))
          )}
        </section>
      )}
    </>
  )
}
