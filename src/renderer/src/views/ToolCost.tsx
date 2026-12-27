import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useLanguage, useMoney, useT } from '../i18n'
import { plural } from '../../../shared/i18n'
import { TOOL_NAME } from '../lib/cli-providers'
import { shortModel } from '../lib/model-id'
import { formatCompact } from '../lib/number-format-pure'
import { sumToolUsage } from '../lib/tool-usage-pure'
import { bucketsFor, inRange } from '../lib/usage-buckets-pure'
import { dateLocale } from '../lib/usage-format'
import { daysOf, rangeOf, type RangeKey } from '../lib/usage-range'
import { allTools, byTool, type AllTools, type ToolEntry } from '../lib/all-tools-pure'
import type { ProviderId, ToolUsageEntry, ToolUsageReport, UsageEntry } from '../types'
import UsageChart, { dayMonth, longDay } from './UsageChart'

type Report<P> = Extract<ToolUsageReport, { provider: P }>

function Stat({ value, caption }: { value: string; caption: string }) {
  return (
    <div className="us-stat">
      <span className="us-num">{value}</span>
      <span className="us-cap">{caption}</span>
    </div>
  )
}

/** What the conversations kept here would cost, laid out like Claude's. `notes` say what is missing. */
function CostHistory<E extends ToolUsageEntry>({
  all,
  notes,
  range,
  above
}: {
  all: E[]
  notes: string[]
  range: RangeKey
  /** Goes over the tables, and follows the selected bar as they do. */
  above?: (shown: E[]) => ReactNode
}) {
  const t = useT()
  const { locale } = useLanguage()
  const money = useMoney()
  const loc = dateLocale(locale)
  const [selected, setSelected] = useState<string | null>(null)
  useEffect(() => setSelected(null), [range])

  const days = daysOf(range)
  const { entries, total, chart } = useMemo(() => {
    const entries = all.filter((e) => inRange(e.day, days))
    const byDay = new Map<string, number>()
    for (const e of entries) byDay.set(e.day, (byDay.get(e.day) ?? 0) + (e.costUsd ?? 0))
    return { entries, total: sumToolUsage(entries), chart: bucketsFor(byDay, days) }
  }, [all, days])
  const bucket = chart.buckets.find((b) => b.key === selected) ?? null
  // The tables follow the selected bar; the numbers row stays on the whole range.
  const shown = bucket ? entries.filter((e) => e.day >= bucket.from && e.day <= bucket.to) : entries
  const tables = bucket ? sumToolUsage(shown) : total

  const usd = (n: number | null): string => (n === null ? t('usage.cost.noPrice') : money.format(n))
  const input = total.inTok + total.cacheTok
  return (
    <>
      <div className="us-stats">
        <Stat
          value={total.cost === null ? '—' : money.format(total.cost)}
          caption={t(total.cost === null ? 'usage.cost.unknown' : rangeOf(range).caption)}
        />
        <Stat value={formatCompact(total.inTok, locale)} caption={t('usage.stats.input')} />
        <Stat value={formatCompact(total.outTok, locale)} caption={t('usage.stats.output')} />
        <Stat
          value={formatCompact(total.cacheTok, locale)}
          caption={t('usage.stats.cache', { share: input > 0 ? Math.round((total.cacheTok / input) * 100) : 0 })}
        />
      </div>
      <UsageChart
        buckets={chart.buckets}
        max={chart.max}
        tickEvery={chart.tickEvery}
        weekly={chart.weekly}
        selected={bucket?.key ?? null}
        onSelect={(k) => setSelected((cur) => (cur === k ? null : k))}
        format={(n) => money.format(n)}
        axis={(n) => money.axis(n)}
        aria={t('usage.chart.aria')}
      />
      <p className="help">
        {bucket
          ? t('usage.chart.showing', {
              what: chart.weekly ? t('usage.chart.theWeekOf', { date: dayMonth(loc, bucket.from) }) : longDay(loc, bucket.from)
            })
          : t(chart.weekly ? 'usage.chart.clickWeek' : 'usage.chart.clickDay')}
      </p>
      {total.unpricedTokens > 0 && <p className="help">{t('usage.cost.unpriced', { tokens: formatCompact(total.unpricedTokens, locale) })}</p>}
      {notes.map((n) => <p key={n} className="help">{n}</p>)}

      {above?.(shown)}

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
                <tr key={p.project ?? ''}>
                  <td><span className="us-project-name">{p.project ?? t('usage.cost.noProject')}</span></td>
                  <td className="r">{formatCompact(p.tokens, locale)}</td>
                  <td className="r">{usd(p.costUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}

/** The whole account's tokens per day: Codex gives no split and no model for them, so no cost. */
function AccountTokens({ report, range }: { report: Report<'codex'>; range: RangeKey }) {
  const t = useT()
  const { locale } = useLanguage()
  const [selected, setSelected] = useState<string | null>(null)
  useEffect(() => setSelected(null), [range])

  const days = daysOf(range)
  const { sum, chart } = useMemo(() => {
    const shown = report.days.filter((d) => inRange(d.day, days))
    return {
      sum: shown.reduce((n, d) => n + d.tokens, 0),
      chart: bucketsFor(new Map(shown.map((d) => [d.day, d.tokens])), days)
    }
  }, [report, days])
  const lifetime = days === null ? report.lifetimeTokens : null
  const tokens = (n: number): string => formatCompact(n, locale)
  return (
    <div className="us-account">
      <h3>{t('usage.cost.account')}</h3>
      <p className="us-sub">{t('usage.cost.accountSub')}</p>
      <div className="us-stats">
        <Stat value={tokens(lifetime ?? sum)} caption={t(rangeOf(range).tokens)} />
      </div>
      <UsageChart
        buckets={chart.buckets}
        max={Math.max(chart.max, 1)}
        tickEvery={chart.tickEvery}
        weekly={chart.weekly}
        selected={selected}
        onSelect={(k) => setSelected((cur) => (cur === k ? null : k))}
        format={tokens}
        axis={tokens}
        aria={t('usage.chart.ariaTokens')}
      />
      {lifetime !== null && lifetime > sum && <p className="help">{t('usage.cost.older', { tokens: tokens(sum) })}</p>}
      {report.unread > 0 && <p className="help">{plural(t, 'usage.cost.unreadAccounts', report.unread)}</p>}
    </div>
  )
}

/** The history of one tool other than Claude, or why there is none. */
export default function ToolCost({
  tool,
  report,
  failed,
  range
}: {
  tool: 'codex' | 'gemini'
  report: ToolUsageReport | null
  failed: boolean
  range: RangeKey
}) {
  const t = useT()
  const say = (body: ReactNode) => <div className="us-state">{body}</div>
  const name = { tool: TOOL_NAME[tool] }
  if (!report && !failed)
    return say(
      <>
        <div className="view-spinner" />
        <p className="help">{t('usage.cost.loading')}</p>
      </>
    )
  if (!report) return say(<p className="help">{t('usage.cost.failed', name)}</p>)
  if (report.provider === 'codex') {
    const here = report.entries.length > 0
    const lost = report.unreadSessions > 0 ? plural(t, 'usage.cost.unread', report.unreadSessions) : null
    const account =
      report.state === 'ok' ? (
        <AccountTokens report={report} range={range} />
      ) : (
        <p className="help us-account">
          {report.state === 'not-installed'
            ? t('usage.limits.state.notInstalled', name)
            : t(report.state === 'signed-out' ? 'usage.cost.accountSignedOut' : 'usage.cost.accountFailed')}
        </p>
      )
    return (
      <>
        {here ? (
          <CostHistory all={report.entries} notes={lost ? [lost] : []} range={range} />
        ) : (
          <p className="help">{lost ?? t('usage.cost.noneCodex')}</p>
        )}
        {account}
      </>
    )
  }
  if (report.state === 'failed') return say(<p className="help">{t('usage.cost.failed', name)}</p>)
  if (report.entries.length === 0 && report.unread === 0) return say(<p className="help">{t('usage.cost.none', name)}</p>)
  return <CostHistory all={report.entries} notes={report.unread > 0 ? [plural(t, 'usage.cost.unread', report.unread)] : []} range={range} />
}

function ToolTable({ shown, tools, onPick }: { shown: ToolEntry[]; tools: ProviderId[]; onPick: (tool: ProviderId) => void }) {
  const t = useT()
  const { locale } = useLanguage()
  const money = useMoney()
  return (
    <table className="us-table us-tools">
      <thead>
        <tr><th>{t('usage.cost.tool')}</th><th className="r">{t('usage.tables.tokens')}</th><th className="r">{t('usage.tables.cost')}</th></tr>
      </thead>
      <tbody>
        {byTool(shown, tools).map((r) => (
          <tr key={r.tool}>
            <td><button className="us-tool-link" onClick={() => onPick(r.tool)}>{TOOL_NAME[r.tool]}</button></td>
            <td className="r">{formatCompact(r.tokens, locale)}</td>
            <td className="r">{r.costUsd === null ? t('usage.cost.noPrice') : money.format(r.costUsd)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** Every tool's history as one, once all were read: a total that grows by itself would mislead. */
export function AllCost({
  tools,
  loading,
  claude,
  codex,
  gemini,
  range,
  onPick
}: {
  tools: ProviderId[]
  loading: boolean
  /** Null when it could not be read; the same for the other two. */
  claude: UsageEntry[] | null
  codex: ToolUsageReport | null
  gemini: ToolUsageReport | null
  range: RangeKey
  onPick: (tool: ProviderId) => void
}) {
  const t = useT()
  const key = tools.join()
  const all: AllTools = useMemo(() => allTools(tools, { claude, codex, gemini }), [key, claude, codex, gemini])
  if (loading)
    return (
      <div className="us-state">
        <div className="view-spinner" />
        <p className="help">{t('usage.cost.loading')}</p>
      </div>
    )
  const notes = [
    ...all.missing.map((p) => t('usage.cost.missing', { tool: TOOL_NAME[p] })),
    ...all.unread.map((u) => `${TOOL_NAME[u.tool]}: ${plural(t, 'usage.cost.unread', u.n)}`)
  ]
  if (all.read.length === 0)
    return (
      <div className="us-state">
        {notes.map((n) => <p key={n} className="help">{n}</p>)}
      </div>
    )
  return (
    <CostHistory
      all={all.entries}
      notes={notes}
      range={range}
      above={(shown) => <ToolTable shown={shown} tools={all.read} onPick={onPick} />}
    />
  )
}
