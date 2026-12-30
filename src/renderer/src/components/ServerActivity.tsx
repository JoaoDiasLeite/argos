import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import type { ActivityPoint, ServerActivity as Activity, ServerActivityResult } from '../types'
import { FbIcon } from './SftpBrowser'
import { useLanguage, useT } from '../i18n'
import { plural } from '../../../shared/i18n'
import { formatBytes, formatRate } from '../lib/server-sheet-pure'
import { CHART_H, CHART_W, areaPath, facts, linePath, midnights, nearest, scaleFor, usualStep, xOf, type Scale } from '../lib/server-activity-pure'
import './ContainersPanel.css'
import './StatusPanel.css'
import './ServerSheet.css'
import './ServerActivity.css'

interface Props {
  hostId: string
  /** False until the session is connected: the reading needs the connection. */
  ready: boolean
  /** The sheet is in its wide shape: charts two a row, lists side by side. */
  wide?: boolean
  /** The switch between the sheet and this view, drawn in the bar. */
  switcher: ReactNode
  /** A reading to show without asking the bridge, for captures. */
  fixture?: { result: ServerActivityResult }
}

interface Line {
  key: string
  name: string
  points: ActivityPoint[]
}

/**
 * The server sheet's Activity view (experimental): the last two days of the figures the
 * server's own sysstat kept, and what changed on the server lately. It reads when it opens
 * and when asked again, and nothing of it is kept; so it is never the view a sheet opens on.
 * A series the server does not have is said to be missing, never drawn flat.
 */
export default function ServerActivity({ hostId, ready, wide = false, switcher, fixture }: Props) {
  const t = useT()
  const { locale } = useLanguage()
  const [result, setResult] = useState<ServerActivityResult | null>(null)
  const [loading, setLoading] = useState(false)
  /** The moment under the pointer, shared by every chart. */
  const [hover, setHover] = useState<number | null>(null)
  const reqRef = useRef(0)

  const load = useCallback((): void => {
    const req = ++reqRef.current
    setLoading(true)
    const done = (res: ServerActivityResult) => {
      if (req !== reqRef.current) return
      setResult(res)
      setLoading(false)
    }
    window.electronAPI.remoteActivity(hostId).then(done, (e: unknown) => done({ ok: false, error: e instanceof Error ? e.message : String(e) }))
  }, [hostId])

  useEffect(() => {
    if (fixture) return
    setResult(null)
    if (ready) load()
    return () => {
      // A reply for a server we left, or after the view closed, is dropped.
      reqRef.current++
    }
  }, [ready, load, fixture])

  const shown = fixture?.result ?? result
  const activity: Activity | undefined = shown?.ok ? shown.activity : undefined
  const readAt = shown?.readAt ?? null
  const canLoad = ready && !loading && !fixture

  const clock = (ms: number) => new Date(ms).toLocaleString(locale, { hour: '2-digit', minute: '2-digit' })
  const dayClock = (ms: number) => new Date(ms).toLocaleString(locale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
  const day = (ms: number) => new Date(ms).toLocaleString(locale, { day: '2-digit', month: '2-digit' })
  const fullDate = (ms: number) => new Date(ms).toLocaleString(locale, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  const percent = (n: number) => `${Math.round(n)}%`
  const notRead = t('remote.sheet.notRead')

  const span = activity ? scaleFor(Object.values(activity.series).filter((p): p is ActivityPoint[] => p !== null)) : null

  const chart = (key: string, title: string, lines: Line[], format: (n: number) => string, fixedMax?: number) => {
    const drawn = lines.filter((l) => l.points.length > 0)
    const own = scaleFor(drawn.map((l) => l.points), fixedMax)
    // Every chart covers the same span, so a moment is at the same place in all of them.
    const scale: Scale | null = own && span ? { ...own, t0: span.t0, t1: span.t1 } : own
    if (!scale || !drawn.length) {
      return (
        <section key={key} className="sva-chart">
          <header className="sva-chart-head">
            <span className="sva-chart-title">{title}</span>
            <span className="sva-chart-read mute">{t('remote.activity.noSeries')}</span>
          </header>
        </section>
      )
    }
    const single = drawn.length === 1
    // A sample counts as "under the pointer" only when it is near it, so a hole reads as a hole.
    const reach = (points: ActivityPoint[]) => (usualStep(points) ?? 600_000) * 1.5
    const at = hover !== null && hover >= scale.t0 && hover <= scale.t1 ? hover : null
    const picked = at === null ? null : drawn.map((l) => nearest(l.points, at, reach(l.points)))
    const snap = picked?.find((p) => p)?.[0] ?? at
    const onMove = (e: PointerEvent<HTMLDivElement>) => {
      const box = e.currentTarget.getBoundingClientRect()
      if (box.width <= 0) return
      const ratio = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width))
      setHover(scale.t0 + ratio * (scale.t1 - scale.t0))
    }
    const head = (line: Line, i: number): string => {
      if (picked) {
        const p = picked[i]
        return p ? format(p[1]) : '-'
      }
      const f = facts(line.points)
      return f ? format(f.last[1]) : '-'
    }
    const f0 = facts(drawn[0].points)
    const summary = drawn
      .map((l) => {
        const f = facts(l.points)
        return f ? t('remote.activity.chartSummary', { name: l.name, last: format(f.last[1]), peak: format(f.peak[1]), time: dayClock(f.peak[0]) }) : ''
      })
      .join(' ')
    return (
      <section key={key} className="sva-chart">
        <header className="sva-chart-head">
          <span className="sva-chart-title">{title}</span>
          {single ? (
            <span className="sva-chart-read">
              <b>{head(drawn[0], 0)}</b>
              <span className="mute">
                {picked && snap !== null
                  ? dayClock(snap)
                  : f0
                    ? t('remote.activity.peak', { value: format(f0.peak[1]), time: dayClock(f0.peak[0]) })
                    : ''}
              </span>
            </span>
          ) : (
            <span className="sva-chart-read">
              {drawn.map((l, i) => (
                <span key={l.key} className="sva-key">
                  <i className={`sva-key-line s${i + 1}`} aria-hidden="true" />
                  {l.name} <b>{head(l, i)}</b>
                </span>
              ))}
              {picked && snap !== null && <span className="mute">{dayClock(snap)}</span>}
            </span>
          )}
        </header>
        <div className="sva-plot" onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
          <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} preserveAspectRatio="none" role="img" aria-label={`${title}. ${summary}`}>
            <line className="sva-grid" x1="0" x2={CHART_W} y1="0.5" y2="0.5" />
            <line className="sva-grid" x1="0" x2={CHART_W} y1={CHART_H / 2} y2={CHART_H / 2} />
            {midnights(scale.t0, scale.t1).map((m) => (
              <line key={m} className="sva-grid" x1={xOf(scale, m)} x2={xOf(scale, m)} y1="0" y2={CHART_H} />
            ))}
            {single && <path className="sva-area s1" d={areaPath(drawn[0].points, scale)} />}
            {drawn.map((l, i) => (
              <path key={l.key} className={`sva-line s${i + 1}`} d={linePath(l.points, scale)} />
            ))}
            {snap !== null && <line className="sva-cross" x1={xOf(scale, snap)} x2={xOf(scale, snap)} y1="0" y2={CHART_H} />}
          </svg>
          <span className="sva-ymax">{format(scale.yMax)}</span>
        </div>
        <footer className="sva-axis">
          <span>{dayClock(scale.t0)}</span>
          {midnights(scale.t0, scale.t1)
            // Not on top of the labels at the two ends.
            .filter((m) => xOf(scale, m) > CHART_W * 0.2 && xOf(scale, m) < CHART_W * 0.85)
            .map((m) => (
            <span key={m} className="sva-axis-day" style={{ left: `${(xOf(scale, m) / CHART_W) * 100}%` }}>
              {day(m)}
            </span>
          ))}
          <span>{clock(scale.t1)}</span>
        </footer>
      </section>
    )
  }

  const list = (title: string, summary: string, rows: ReactNode[] | null, empty: string, hint?: string) => (
    <section className="svs-section">
      <div className="svs-section-head sva-list-head">
        <span className="svs-section-title">{title}</span>
        <span className="svs-section-summary">{rows === null ? notRead : summary}</span>
      </div>
      <div className="svs-section-body">
        <div className="svs-rows">
          {rows === null || rows.length === 0 ? (
            <div className="svs-row text">
              <span className="svs-row-name">{title}</span>
              <span className="svs-row-text mute">{rows === null ? notRead : empty}</span>
            </div>
          ) : (
            rows
          )}
        </div>
        {hint && <p className="st-hint svs-hint">{hint}</p>}
      </div>
    </section>
  )

  const eventRow = (key: string, when: number, name: ReactNode, what: string, tone = '') => (
    <div key={key} className="svs-row sva-event">
      <span className="sva-event-when" title={fullDate(when)}>
        {dayClock(when)}
      </span>
      <span className="sva-event-name">{name}</span>
      <span className={`svs-row-text right sva-event-what${tone ? ` ${tone}` : ' mute'}`}>{what}</span>
    </div>
  )

  const body = (a: Activity) => {
    const s = a.series
    const two = (key: string, aName: string, aPoints: ActivityPoint[] | null, bName: string, bPoints: ActivityPoint[] | null): Line[] => [
      { key: `${key}-a`, name: aName, points: aPoints ?? [] },
      { key: `${key}-b`, name: bName, points: bPoints ?? [] }
    ]
    return (
      <>
        {!a.complete && <p className="containers-note st-partial">{t('remote.activity.partial')}</p>}
        {a.sysstat === 'ok' ? (
          <>
            <p className="svs-foot">
              {t('remote.activity.source')}
              {a.daysKept !== null ? ` ${plural(t, 'remote.activity.daysKept', a.daysKept)}` : ''}
            </p>
            <div className="sva-charts">
            {chart('cpu', t('remote.sheet.cpu'), [{ key: 'cpu', name: t('remote.sheet.cpu'), points: s.cpu ?? [] }], percent, 100)}
            {chart('mem', t('remote.status.memory'), [{ key: 'mem', name: t('remote.status.memory'), points: s.memory ?? [] }], percent, 100)}
            {chart('load', t('remote.status.load'), [{ key: 'load', name: t('remote.status.load'), points: s.load ?? [] }], (n) => n.toFixed(2))}
            {chart('net', t('remote.sheet.network'), two('net', t('remote.activity.received'), s.netRx, t('remote.activity.sent'), s.netTx), formatRate)}
            {chart('disk', t('remote.activity.disk'), two('disk', t('remote.activity.read'), s.diskRead, t('remote.activity.written'), s.diskWrite), (n) => `${formatBytes(n)}/s`)}
            </div>
          </>
        ) : (
          <div className="sva-none">
            <b>{t(a.sysstat === 'empty' ? 'remote.activity.sysstatEmpty' : a.sysstat === 'unread' ? 'remote.activity.sysstatUnread' : 'remote.activity.sysstatNone')}</b>
            <span>{t(a.sysstat === 'unread' ? 'remote.activity.sysstatUnreadWhy' : 'remote.activity.sysstatWhy')}</span>
          </div>
        )}
        <div className="sva-lists">
        {list(
          t('remote.activity.boots'),
          a.boots ? plural(t, 'remote.activity.bootsSummary', a.boots.filter((b) => b.kind === 'boot').length) : '',
          a.boots &&
            a.boots.map((b, i) =>
              eventRow(
                `${b.kind}${b.at}${i}`,
                b.at,
                t(b.kind === 'boot' ? 'remote.activity.boot' : 'remote.activity.shutdown'),
                b.kernel ?? ''
              )
            ),
          t('remote.activity.bootsNone')
        )}
        {list(
          t('remote.activity.services'),
          a.services ? plural(t, 'remote.activity.servicesSummary', a.services.changes.length) : '',
          a.services &&
            a.services.changes.map((c) =>
              eventRow(
                `${c.name}${c.kind}`,
                c.at,
                <span className="st-mono svs-mono" title={c.name}>
                  {c.name}
                </span>,
                `${t(`remote.activity.service.${c.kind}`)}${c.restarts ? ` · ${plural(t, 'remote.activity.restarts', c.restarts)}` : ''}`,
                c.kind === 'failed' ? 'sva-bad' : ''
              )
            ),
          t('remote.activity.servicesNone'),
          a.services ? plural(t, 'remote.activity.withBoot', a.services.withBoot) : undefined
        )}
        {list(
          t('remote.activity.packages'),
          a.packages ? t('remote.activity.packagesSummary', { n: a.packages.changes.length }) : '',
          a.packages &&
            a.packages.changes.map((p, i) =>
              eventRow(
                `${p.name}${p.at}${i}`,
                p.at,
                <span className="st-mono svs-mono" title={p.name}>
                  {p.name}
                </span>,
                [p.action === 'installed' ? '' : t(`remote.activity.package.${p.action}`), p.version ?? ''].filter(Boolean).join(' · ')
              )
            ),
          t('remote.activity.packagesNone'),
          a.packages?.manager === 'rpm' ? t('remote.activity.packagesRpm') : undefined
        )}
        </div>
        <p className="svs-foot">{t('remote.activity.notKept')}</p>
      </>
    )
  }

  return (
    <>
      <div className="remote-session-pane-bar">
        {switcher}
        <span className="ctr-summary">{readAt !== null && activity ? t('remote.sheet.readAt', { time: clock(readAt) }) : ''}</span>
        <span className="containers-bar-spacer" />
        <button type="button" className={`fb-icon-btn${loading ? ' refreshing' : ''}`} aria-busy={loading} onClick={load} disabled={!canLoad} title={t('remote.sheet.readNow')} aria-label={t('remote.sheet.readNow')}>
          <FbIcon.refresh busy={loading} />
        </button>
      </div>
      <div className={`containers-panel server-sheet server-activity${wide ? ' wide' : ''}${loading && shown ? ' refreshing' : ''}`}>
        {!ready && !shown && <p className="containers-note">{t('remote.containers.notConnected')}</p>}
        {(ready || fixture) && loading && !shown && <p className="containers-note">{t('remote.activity.loading')}</p>}
        {shown && !shown.ok && (
          <div className="block err containers-error" role="alert">
            {shown.error}
          </div>
        )}
        {activity && body(activity)}
      </div>
    </>
  )
}
