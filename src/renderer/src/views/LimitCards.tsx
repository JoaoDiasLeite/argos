import { useEffect, useState } from 'react'
import ProviderIcon from '../components/ProviderIcon'
import { useLanguage, useT } from '../i18n'
import { useVisibleCliProviders } from '../lib/cli-providers'
import { accountToName, elapsedPct, hasReset, levelOf, noteOf, summarize, type Level, type Summary } from '../lib/limits-pure'
import { clockOf, dateLocale, relTime } from '../lib/usage-format'
import type { LimitWindow, ProviderId, ToolLimits } from '../types'
import type { TFunction } from '../../../shared/i18n'

const TOOL_NAME: Record<ProviderId, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Antigravity' }
const DAY_MIN = 1440

/** Whole numbers, but never "100" for a window that still has something left. */
const pctText = (u: number): string => String(u < 100 ? Math.min(99, Math.round(u)) : 100)

/** Named by its length, never by its position: a Free Codex plan's first window is 30 days. */
function windowName(t: TFunction, w: LimitWindow): string {
  if (w.minutes === 300) return t('usage.limits.window.session')
  if (w.label) return w.label
  if (!w.minutes) return t('usage.limits.window.other')
  if (w.minutes === 7 * DAY_MIN) return t('usage.limits.window.week')
  if (w.minutes >= 2 * DAY_MIN) return t('usage.limits.window.days', { n: Math.round(w.minutes / DAY_MIN) })
  return t('usage.limits.window.hours', { n: Math.round(w.minutes / 60) })
}

function groupName(t: TFunction, w: LimitWindow): string {
  if (w.id.startsWith('gemini-')) return t('usage.limits.group.gemini')
  if (w.id.startsWith('3p-')) return t('usage.limits.group.others')
  return w.group ?? ''
}

/** The same window inside a sentence: "week (Opus)", "5-hour session (Gemini models)". */
function inlineName(t: TFunction, w: LimitWindow): string {
  const base =
    w.minutes === 300
      ? t('usage.limits.inline.session')
      : w.minutes === 7 * DAY_MIN
        ? t('usage.limits.inline.week')
        : w.minutes && w.minutes >= 2 * DAY_MIN
          ? t('usage.limits.inline.days', { n: Math.round(w.minutes / DAY_MIN) })
          : t('usage.limits.inline.other')
  // Claude's per-model weeks are "Week · Opus"; the plain week needs no more said.
  const model = w.id.startsWith('seven_day_') ? w.label?.split(' · ')[1] : undefined
  const extra = model ?? groupName(t, w)
  return extra ? `${base} (${extra})` : base
}

function paceText(t: TFunction, locale: string | undefined, w: LimitWindow, now: number, readAt: number | null): string {
  const note = noteOf(w, now, readAt)
  if (!note) return ''
  if (note.kind !== 'ends') return t(`usage.limits.${note.kind}`)
  const { time, day } = clockOf(locale, note.endsAt, now)
  return day ? t('usage.limits.endsDay', { day, time }) : t('usage.limits.ends', { time })
}

function resetText(t: TFunction, locale: string | undefined, w: LimitWindow, now: number): string {
  const ms = w.resetsAt ? Date.parse(w.resetsAt) : NaN
  if (!Number.isFinite(ms) || ms <= now) return ''
  const { time, day } = clockOf(locale, ms, now)
  return day ? t('usage.reset.atDay', { day, time }) : t('usage.reset.at', { time })
}

function WindowRow({ w, name, now, readAt }: { w: LimitWindow; name: string; now: number; readAt: number | null }) {
  const t = useT()
  const { locale } = useLanguage()
  const level = levelOf(w, now, readAt)
  const mark = elapsedPct(w, now)
  const pace = paceText(t, locale, w, now, readAt)
  return (
    <div className={`ul-win ${level}${hasReset(w, now) ? ' old' : ''}`}>
      <div className="ul-win-head">
        <span className="ul-win-name">{windowName(t, w)}</span>
        <span className="ul-pct">{pctText(w.utilization)} %</span>
      </div>
      <div
        className="ul-bar"
        role="progressbar"
        aria-label={name}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.max(0, Math.min(100, Math.round(w.utilization)))}
        aria-valuetext={[`${pctText(w.utilization)} %`, pace].filter(Boolean).join(', ')}
      >
        <span className="ul-fill" style={{ width: `${Math.max(0, Math.min(100, w.utilization))}%` }} />
        {mark !== null && <span className="ul-mark" style={{ left: `${mark}%` }} />}
      </div>
      <div className="ul-win-foot">
        <span className="ul-pace">{pace}</span>
        <span>{resetText(t, locale, w, now)}</span>
      </div>
    </div>
  )
}

function Windows({ tool, now }: { tool: ToolLimits; now: number }) {
  const t = useT()
  const groups = new Map<string, LimitWindow[]>()
  for (const w of tool.windows) groups.set(groupName(t, w), [...(groups.get(groupName(t, w)) ?? []), w])
  return (
    <>
      {[...groups].map(([group, windows]) => {
        const rows = [...windows].sort((a, b) => (a.minutes ?? Infinity) - (b.minutes ?? Infinity) || 0)
        const unused = group !== '' && rows.every((w) => w.utilization <= 0)
        return (
          <div key={group} className="ul-group">
            {group && <h3>{group}</h3>}
            {unused ? (
              <p className="ul-note">{t('usage.limits.group.unused')}</p>
            ) : (
              rows.map((w) => (
                <WindowRow key={w.id} w={w} now={now} readAt={tool.readAt} name={[TOOL_NAME[tool.provider], group, windowName(t, w)].filter(Boolean).join(' · ')} />
              ))
            )}
          </div>
        )
      })}
    </>
  )
}

/** Why there are no numbers, or why the ones shown are old. Null when all is well. */
function stateText(t: TFunction, tool: ToolLimits): string | null {
  const name = TOOL_NAME[tool.provider]
  const kept = tool.windows.length > 0
  switch (tool.state) {
    case 'ok':
      return kept ? null : t('usage.limits.state.noWindows', { tool: name })
    case 'not-installed':
      return t('usage.limits.state.notInstalled', { tool: name })
    case 'signed-out':
      return tool.provider === 'claude' ? t('usage.limits.state.claudeSignedOut') : t('usage.limits.state.signedOut', { tool: name })
    case 'unclear':
      return t('usage.limits.state.unclear')
    case 'rate-limited':
      return kept ? t('usage.status.rateLimitedStale') : t('usage.status.rateLimited')
    case 'failed':
      return kept ? t('usage.limits.state.failedKept') : t('usage.limits.state.failed')
  }
}

/** A Claude login that only a WSL distro has is known by its key ("wsl:…"): no sign-in here. */
const canSignIn = (tool: ToolLimits): boolean =>
  (tool.state === 'signed-out' || tool.state === 'unclear') && !(tool.provider === 'claude' && tool.accountId.includes(':'))

function SignIn({ tool }: { tool: ToolLimits }) {
  const t = useT()
  const [command, setCommand] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const signIn = async () => {
    setFailed(false)
    try {
      const res =
        tool.provider === 'claude'
          ? await window.electronAPI.accountsLogin(tool.accountId)
          : await window.electronAPI.providerAccountsLogin(tool.provider, tool.accountId)
      setCommand(res.command)
    } catch {
      setFailed(true)
    }
  }
  return (
    <div className="ul-signin">
      <button className="btn-secondary small" onClick={signIn}>{t('usage.limits.signIn')}</button>
      {failed && <p className="ul-note us-err">{t('usage.limits.signInFailed')}</p>}
      {command && (
        <>
          <p className="ul-note">{t('accounts.login.hint')}</p>
          <code className="ul-command">{command}</code>
          <button className="btn-ghost small" onClick={() => void navigator.clipboard.writeText(command).catch(() => {})}>
            {t('common.copy')}
          </button>
        </>
      )}
    </div>
  )
}

function ToolCard({ provider, accounts, now, onRefresh }: { provider: ProviderId; accounts: ToolLimits[] | undefined; now: number; onRefresh: (only: ProviderId) => Promise<void> }) {
  const t = useT()
  const { locale } = useLanguage()
  const [picked, setPicked] = useState<string | null>(null)
  const [retrying, setRetrying] = useState(false)
  const retry = async () => {
    setRetrying(true)
    try {
      await onRefresh(provider)
    } finally {
      setRetrying(false)
    }
  }
  const name = TOOL_NAME[provider]
  // The account picked here, while it exists; the default one otherwise.
  const tool = accounts && (accounts.find((a) => a.accountId === picked) ?? accounts.find((a) => a.isDefault) ?? accounts[0])
  const levels = tool ? tool.windows.map((w) => levelOf(w, now, tool.readAt)) : []
  const level: Level = levels.includes('err') ? 'err' : levels.includes('warn') ? 'warn' : 'ok'
  const note = tool ? stateText(t, tool) : null
  const plan = tool?.plan ? tool.plan.charAt(0).toUpperCase() + tool.plan.slice(1) : ''
  return (
    <section className={`ul-card ${level}`} aria-busy={!tool || retrying}>
      <div className="ul-card-head">
        <ProviderIcon provider={provider} size={18} />
        <h2>{name}</h2>
        {plan && <span className="chip">{plan}</span>}
      </div>
      {tool && accounts.length > 1 && (
        <div className="seg-control ul-accounts" role="group" aria-label={t('usage.limits.accounts', { tool: name })}>
          {accounts.map((a) => (
            <button key={a.accountId} className={a === tool ? 'on' : ''} aria-pressed={a === tool} onClick={() => setPicked(a.accountId)}>
              {a.accountName}
            </button>
          ))}
        </div>
      )}
      {!tool ? (
        <p className="ul-note">{t('usage.limits.loading')}</p>
      ) : (
        <>
          <Windows tool={tool} now={now} />
          {note && <p className="ul-note">{note}</p>}
          {canSignIn(tool) && <SignIn key={tool.accountId} tool={tool} />}
          {tool.state === 'failed' && tool.windows.length === 0 && (
            <button className="btn-secondary small ul-retry" onClick={retry} disabled={retrying}>
              {t(retrying ? 'usage.limits.loading' : 'usage.refresh')}
            </button>
          )}
          {tool.readAt !== null && tool.windows.length > 0 && (
            <p className="ul-source">
              {tool.state === 'ok'
                ? t(`usage.limits.source.${provider}`, { when: relTime(t, locale, tool.readAt) })
                : t('usage.limits.kept', { when: relTime(t, locale, tool.readAt) })}
            </p>
          )}
        </>
      )}
    </section>
  )
}

function SummaryLine({ summary, tools, now }: { summary: Summary; tools: ToolLimits[]; now: number }) {
  const t = useT()
  const { locale } = useLanguage()
  if (summary.kind === 'unknown') return <p className="ul-quiet" role="status">{t('usage.limits.unknown')}</p>
  if (summary.kind === 'calm') return <p className="ul-quiet" role="status">{t(summary.partial ? 'usage.limits.calmPartial' : 'usage.limits.calm')}</p>
  const { tool, window: w, endsAt, level } = summary
  const who = (x: ToolLimits): string => {
    const account = accountToName(x, tools)
    return account ? `${TOOL_NAME[x.provider]} (${account})` : TOOL_NAME[x.provider]
  }
  const params = { tool: who(tool), window: inlineName(t, w) }
  const end = endsAt !== null ? clockOf(locale, endsAt, now) : null
  const title =
    w.utilization >= 100
      ? t('usage.limits.alert.usedUp', params)
      : end
        ? endsAt !== null && endsAt <= now
          ? t('usage.limits.alert.mayBeOver', params)
          : end.day
            ? t('usage.limits.alert.runsOutDay', { ...params, day: end.day, time: end.time })
            : t('usage.limits.alert.runsOut', { ...params, time: end.time })
        : t('usage.limits.alert.high', { ...params, pct: pctText(w.utilization) })
  const reset = w.resetsAt ? clockOf(locale, Date.parse(w.resetsAt), now) : null
  const room = new Intl.ListFormat(dateLocale(locale), { type: 'conjunction' }).format(
    // Room is the default account's.
    tools.filter((x) => x.isDefault && summary.room.includes(x.provider)).map(who)
  )
  const detail = [
    reset && (reset.day ? t('usage.limits.alert.resetsDay', { day: reset.day, time: reset.time }) : t('usage.limits.alert.resets', { time: reset.time })),
    room && t(summary.room.length === 1 ? 'usage.limits.room.one' : 'usage.limits.room.other', { tools: room })
  ].filter(Boolean)
  return (
    <div className={`block ${level} ul-alert`} role="status">
      <ProviderIcon provider={tool.provider} size={24} />
      <div>
        <p className="ul-alert-title">{title}</p>
        {detail.length > 0 && <p className="ul-alert-detail">{detail.join(' ')}</p>}
      </div>
    </div>
  )
}

/** What can stop you: one line on the limit that needs attention, then a card per CLI. */
export default function LimitCards({ tools, onRefresh }: { tools: Partial<Record<ProviderId, ToolLimits[]>>; onRefresh: (only: ProviderId) => Promise<void> }) {
  const t = useT()
  const providers = useVisibleCliProviders()
  // The clock moves on between readings: marks, paces and ages are redrawn every minute.
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 60_000)
    return () => clearInterval(timer)
  }, [])
  const now = Date.now()
  if (providers.length === 0) return null
  const all = providers.flatMap((p) => tools[p.id] ?? [])
  const summary = summarize(all, now)
  // "Nothing is close" waits for every reading; a warning does not.
  const ready = providers.every((p) => tools[p.id])
  return (
    <div className="ul">
      {(ready || summary.kind === 'alert') && <SummaryLine summary={summary} tools={all} now={now} />}
      <div className="ul-cards">
        {providers.map((p) => (
          <ToolCard key={p.id} provider={p.id} accounts={tools[p.id]} now={now} onRefresh={onRefresh} />
        ))}
      </div>
      {all.some((x) => x.windows.length > 0) && (
        <div className="ul-legend" aria-hidden="true">
          <span><i className="ul-legend-used" />{t('usage.limits.legend.used')}</span>
          <span><i className="ul-legend-mark" />{t('usage.limits.legend.mark')}</span>
        </div>
      )}
    </div>
  )
}
