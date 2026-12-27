import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { UsageReport, UsageEntry, SourceInfo, UsageLimits, AccountPlanUsage, AssistantUsageResult, ProviderId } from '../types'
import { useAssistant } from '../hooks/useLabs'
import { useToolLimits } from '../hooks/useToolLimits'
import { useToolUsage, type OtherTool } from '../hooks/useToolUsage'
import { TOOL_NAME, useVisibleCliProviders } from '../lib/cli-providers'
import { bucketsFor, inRange } from '../lib/usage-buckets-pure'
import { RANGES, daysOf, rangeOf, type RangeKey } from '../lib/usage-range'
import { dearest, plus } from '../lib/tool-usage-pure'
import { shortModel } from '../lib/model-id'
import { dateLocale, relTime } from '../lib/usage-format'
import LimitCards from './LimitCards'
import ToolCost, { AllCost } from './ToolCost'
import UsageChart, { dayMonth, longDay } from './UsageChart'
import './views.css'
import './UsageView.css'
import { useLanguage, useMoney, useT } from '../i18n'
import { plural } from '../../../shared/i18n'
import { formatCompact } from '../lib/number-format-pure'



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

// ── View ────────────────────────────────────────────────────────────────────

type Agg = {
  /** Null when there was use and none of it has a price. */
  cost: number | null
  /** Tokens of models with no known price, which `cost` leaves out. */
  unpricedTokens: number
  inTok: number
  outTok: number
  cacheTok: number
  byModel: { model: string; costUsd: number | null; inputTokens: number; outputTokens: number }[]
  byProject: { project: string; costUsd: number | null; tokens: number; distros: string[] }[]
}

function aggregate(entries: UsageEntry[], srcMeta: Map<string, SourceInfo>): Agg {
  let cost: number | null = entries.length > 0 ? null : 0
  let unpricedTokens = 0
  let inTok = 0
  let outTok = 0
  let cacheTok = 0
  const byModel = new Map<string, { costUsd: number | null; inputTokens: number; outputTokens: number }>()
  const byProject = new Map<string, { costUsd: number | null; tokens: number; distros: Set<string> }>()
  for (const e of entries) {
    cost = plus(cost, e.costUsd)
    if (e.costUsd === null) unpricedTokens += e.inputTokens + e.outputTokens + e.cacheTokens
    inTok += e.inputTokens
    outTok += e.outputTokens
    cacheTok += e.cacheTokens
    const m = byModel.get(e.model) ?? { costUsd: null, inputTokens: 0, outputTokens: 0 }
    m.costUsd = plus(m.costUsd, e.costUsd)
    m.inputTokens += e.inputTokens
    m.outputTokens += e.outputTokens
    byModel.set(e.model, m)
    const p = byProject.get(e.project) ?? { costUsd: null, tokens: 0, distros: new Set<string>() }
    p.costUsd = plus(p.costUsd, e.costUsd)
    p.tokens += e.inputTokens + e.outputTokens
    const src = srcMeta.get(e.source)
    if (src?.kind === 'wsl') p.distros.add(src.distro ?? src.label)
    byProject.set(e.project, p)
  }
  return {
    cost,
    unpricedTokens,
    inTok,
    outTok,
    cacheTok,
    byModel: [...byModel.entries()].map(([model, v]) => ({ model, ...v })).sort(dearest),
    byProject: [...byProject.entries()]
      .map(([project, v]) => ({ project, costUsd: v.costUsd, tokens: v.tokens, distros: [...v.distros] }))
      .sort(dearest)
  }
}

export default function UsageView() {
  const t = useT()
  const { locale } = useLanguage()
  const money = useMoney()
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
  const visible = useVisibleCliProviders()
  const [picked, setPicked] = useState<ProviderId | 'all'>('all')
  const others = (['codex', 'gemini'] as const).filter((p) => visible.some((v) => v.id === p))
  // One switched off in Settings has no tab; the page falls back to Claude, always here.
  // With Claude alone there is nothing to add up.
  const tool = picked === 'all' ? (others.length > 0 ? 'all' : 'claude') : visible.some((p) => p.id === picked) ? picked : 'claude'
  const onScreen: OtherTool[] = tool === 'all' ? others : tool === 'claude' ? [] : [tool]
  const toolUsage = useToolUsage(onScreen)
  const [claudeFailed, setClaudeFailed] = useState(false)
  const { tools, claudeReport: planReport, refresh: refreshLimits } = useToolLimits()
  // 'all' or an accountKey: scopes the cost history. The cards have their own switch.
  const [accountFilter, setAccountFilter] = useState<string>('all')

  const apply = (rep: UsageReport, srcs: SourceInfo[], lim: UsageLimits) => {
    setReport(rep)
    setClaudeFailed(false)
    // These are Claude's transcripts; Codex and Antigravity have their own tabs and reads.
    const own = srcs.filter((s) => s.provider !== 'codex')
    setSources(own)
    setLimits(lim)
    setActiveSources((prev) => (prev.size ? prev : new Set(own.map((s) => s.id))))
  }

  // Recompute in the background (no full-screen spinner) and update in place.
  const refresh = async () => {
    setRefreshing(true)
    // Read side by side: the slowest CLI holds back the button, not the new cost.
    const rest = Promise.all([refreshLimits(), toolUsage.refresh()])
    try {
      const [rep, srcs, cfg] = await Promise.all([
        window.electronAPI.ccUsage(true),
        window.electronAPI.ccSources(),
        window.electronAPI.getConfig()
      ])
      apply(rep, srcs, cfg.limits)
      await rest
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
    init().catch(() => {
      if (cancelled) return
      setClaudeFailed(true)
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [])

  // Argos's own tally per day (labs, and its switch), for the range on screen: the model's
  // calls are not in the CLIs' logs the report reads, so they are shown apart.
  const argosOn = useAssistant()
  const [argosUsage, setArgosUsage] = useState<AssistantUsageResult | null>(null)
  const rangeDays = daysOf(range) ?? 365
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
    const days = daysOf(range)
    const entries = report.entries.filter((e) => effectiveSources.has(e.source) && e.day !== 'unknown' && inRange(e.day, days))
    const byDay = new Map<string, number>()
    for (const e of entries) byDay.set(e.day, (byDay.get(e.day) ?? 0) + (e.costUsd ?? 0))
    return { entries, byDay, total: aggregate(entries, srcMeta) }
  }, [report, range, activeSources, srcMeta, accountFilter, accounts])

  const chart = useMemo(() => (view ? bucketsFor(view.byDay, daysOf(range)) : null), [view, range])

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

  // The tools' tabs, and the range they share, stay when one of them has nothing to show.
  const inEuros = money.rate && money.shown === 'eur' ? t('usage.cost.inEuros', { date: dayMonth(loc, money.rate.date) }) : null
  const section = (body: ReactNode, sub: ReactNode = t('usage.cost.sub')) => (
    <section className="us-cost">
      <div className="us-cost-head">
        <div className="us-cost-title">
          <h2>{t('usage.cost.title')}</h2>
          <p className="us-sub">{sub}{inEuros && <> · {inEuros}</>}</p>
        </div>
        {others.length > 0 && (
          <div className="seg-control" role="group" aria-label={t('usage.cost.tool')}>
            {(['all', 'claude', ...others] as const).map((p) => (
              <button key={p} className={tool === p ? 'on' : ''} aria-pressed={tool === p} onClick={() => setPicked(p)}>
                {p === 'all' ? t('usage.cost.allTools') : TOOL_NAME[p]}
              </button>
            ))}
          </div>
        )}
        <div className="seg-control">
          {RANGES.map((r) => (
            <button key={r.key} className={range === r.key ? 'on' : ''} onClick={() => setRange(r.key)}>
              {t(r.label)}
            </button>
          ))}
        </div>
      </div>
      {body}
    </section>
  )

  const argos = argosOn === true && (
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
                <span className="us-muted">{plural(t, 'usage.argos.row', d.questions, { cost: money.format(d.costUsd, 3) })}</span>
              </span>
            </div>
          </div>
        ))
      )}
    </section>
  )

  if (tool === 'all')
    return page(
      <>
        {section(
          <AllCost
            tools={['claude', ...others]}
            loading={loading || others.some((p) => !toolUsage.reports[p] && !toolUsage.failed(p))}
            claude={report?.entries ?? null}
            codex={toolUsage.reports.codex ?? null}
            gemini={toolUsage.reports.gemini ?? null}
            range={range}
            onPick={setPicked}
          />,
          t('usage.cost.subAll')
        )}
        {argos}
      </>
    )
  if (tool !== 'claude')
    return page(
      <>
        {section(
          <ToolCost key={tool} tool={tool} report={toolUsage.reports[tool] ?? null} failed={toolUsage.failed(tool)} range={range} />,
          t(tool === 'codex' ? 'usage.cost.subCodex' : 'usage.cost.subGemini')
        )}
        {argos}
      </>
    )
  if (loading)
    return page(
      section(
        <div className="us-state">
          <div className="view-spinner" />
          <p className="help">{t('usage.loading')}</p>
        </div>
      )
    )
  if (!report || !view || !chart || !tables)
    return page(
      section(
        <div className="us-state">
          <span className="us-muted"><ChartIcon /></span>
          <p className="help">{claudeFailed ? t('usage.cost.failed', { tool: TOOL_NAME.claude }) : t('usage.empty')}</p>
        </div>
      )
    )

  const tot = view.total
  const usd = (n: number | null): string => (n === null ? t('usage.cost.noPrice') : money.format(n))
  const cacheShare = tot.inTok + tot.cacheTok > 0 ? Math.round((tot.cacheTok / (tot.inTok + tot.cacheTok)) * 100) : 0

  const win = report.windows

  return page(
    <>
      {section(
        <>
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
                <span className="us-num">{tot.cost === null ? '—' : money.format(tot.cost)}</span>
                <span className="us-cap">{t(tot.cost === null ? 'usage.cost.unknown' : rangeOf(range).caption)}</span>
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

            <UsageChart
              buckets={chart.buckets}
              max={chart.max}
              tickEvery={chart.tickEvery}
              weekly={chart.weekly}
              selected={selBucket?.key ?? null}
              onSelect={(k) => setSelectedDay((cur) => (cur === k ? null : k))}
              format={(n) => money.format(n)}
              axis={(n) => money.axis(n)}
              aria={t('usage.chart.aria')}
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
            {tot.unpricedTokens > 0 && <p className="help">{t('usage.cost.unpriced', { tokens: formatCompact(tot.unpricedTokens, locale) })}</p>}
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
                      <span className="us-mono">{money.format(cost)}</span>
                      <span className="us-muted">{cap > 0 ? t('usage.budgets.of', { cap: money.format(cap, money.shown === 'usd' && Number.isInteger(cap) ? 0 : 2) }) : t('usage.budgets.none')}</span>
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
                    <td className="r">{usd(m.costUsd)}</td>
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
                    <td className="r">{usd(p.costUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        </>
      )}

      {argos}
    </>
  )
}
