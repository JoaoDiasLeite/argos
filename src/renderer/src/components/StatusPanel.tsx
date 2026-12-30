import { useCallback, useEffect, useRef, useState } from 'react'
import type { RemoteStatus, RemoteStatusResult, StatusService, StatusServiceState } from '../types'
import { formatKb, formatUptime, loadTone, percentOf, usageTone } from '../lib/status-format-pure'
import { useT } from '../i18n'
import { plural } from '../../../shared/i18n'
import { FbIcon } from './SftpBrowser'
import './ContainersPanel.css'
import './StatusPanel.css'

interface Props {
  hostId: string
  /** The reading can run: the host's SSH connection is up. */
  ready: boolean
  /** Renders from this and never calls IPC, so the pane can be screenshotted without a server. */
  fixture?: RemoteStatusResult
}

const SERVICE_TONE: Record<StatusServiceState, string> = {
  active: 'ok',
  activating: 'warn',
  failed: 'bad',
  inactive: 'mute',
  'not-found': 'mute',
  unknown: 'mute'
}

/** A thin bar for a share of a whole. The percentage or the figures always sit beside it, so
 *  colour is never the only carrier. */
function Meter({ percent, tone, label }: { percent: number; tone: string; label: string }) {
  const value = Math.round(percent)
  return (
    <div className="st-meter" role="meter" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <div className={`st-meter-fill${tone ? ` ${tone}` : ''}`} style={{ width: `${percent}%` }} />
    </div>
  )
}

/**
 * The Status pane of a remote session: load and uptime, memory and swap, disks, failed units
 * and the host's watched services, read in one exec when shown and on Refresh (no polling).
 * A section the server could not answer says so; it is never drawn as zero or as healthy.
 */
export default function StatusPanel({ hostId, ready, fixture }: Props) {
  const t = useT()
  const [result, setResult] = useState<RemoteStatusResult | null>(null)
  const [loading, setLoading] = useState(false)
  const reqRef = useRef(0)

  const load = useCallback((): void => {
    const req = ++reqRef.current
    setLoading(true)
    window.electronAPI.remoteStatus(hostId).then(
      (res) => {
        if (req !== reqRef.current) return
        setResult(res)
        setLoading(false)
      },
      (e: unknown) => {
        if (req !== reqRef.current) return
        setResult({ ok: false, error: e instanceof Error ? e.message : String(e) })
        setLoading(false)
      }
    )
  }, [hostId])

  useEffect(() => {
    if (fixture) return
    if (ready) load()
    return () => {
      // A reply for a host we left, or after unmount, is dropped.
      reqRef.current++
    }
  }, [ready, load, fixture])

  const shown = fixture ?? result
  const canLoad = ready && !loading && !fixture

  const unavailable = <p className="st-muted">{t('remote.status.unavailable')}</p>
  const heading = (text: string) => <div className="eyebrow st-heading">{text}</div>

  const renderLoad = (s: RemoteStatus) => (
    <section className="st-section" aria-label={t('remote.status.load')}>
      {heading(t('remote.status.load'))}
      {s.load ? (
        <div className="st-load">
          <span className="st-figures mono" title={t('remote.status.loadAvg')}>
            <span className={`st-figure ${loadTone(s.load.one, s.load.cpus)}`}>{s.load.one.toFixed(2)}</span>
            <span className="st-figure">{s.load.five.toFixed(2)}</span>
            <span className="st-figure">{s.load.fifteen.toFixed(2)}</span>
          </span>
          {s.load.cpus !== null && <span className="st-sub">{plural(t, 'remote.status.cpus', s.load.cpus)}</span>}
          {s.uptimeSeconds !== null && (
            <span className="st-sub">{t('remote.status.uptime', { time: formatUptime(s.uptimeSeconds) })}</span>
          )}
        </div>
      ) : (
        <>
          {unavailable}
          {s.uptimeSeconds !== null && (
            <p className="st-sub">{t('remote.status.uptime', { time: formatUptime(s.uptimeSeconds) })}</p>
          )}
        </>
      )}
    </section>
  )

  const renderMemory = (s: RemoteStatus) => {
    const m = s.memory
    const usedKb = m ? Math.max(0, m.totalKb - m.availableKb) : 0
    const memPercent = m ? percentOf(usedKb, m.totalKb) : 0
    const swapUsedKb = m ? Math.max(0, m.swapTotalKb - m.swapFreeKb) : 0
    const swapPercent = m ? percentOf(swapUsedKb, m.swapTotalKb) : 0
    return (
      <section className="st-section" aria-label={t('remote.status.memory')}>
        {heading(t('remote.status.memory'))}
        {m ? (
          <div className="st-mem">
            <div className="st-mem-row">
              <span className="st-mem-name">{t('remote.status.ram')}</span>
              <Meter percent={memPercent} tone={usageTone(memPercent)} label={t('remote.status.memoryAria')} />
              <span className="st-mem-text">
                {t('remote.status.memoryUsed', { used: formatKb(usedKb), total: formatKb(m.totalKb) })}
              </span>
            </div>
            <div className="st-mem-row">
              <span className="st-mem-name">{t('remote.status.swap')}</span>
              {m.swapTotalKb > 0 ? (
                <>
                  <Meter percent={swapPercent} tone={usageTone(swapPercent)} label={t('remote.status.swapAria')} />
                  <span className="st-mem-text">
                    {t('remote.status.memoryUsed', { used: formatKb(swapUsedKb), total: formatKb(m.swapTotalKb) })}
                  </span>
                </>
              ) : (
                <span className="st-sub">{t('remote.status.noSwap')}</span>
              )}
            </div>
          </div>
        ) : (
          unavailable
        )}
      </section>
    )
  }

  const renderDisks = (s: RemoteStatus) => (
    <section className="st-section" aria-label={t('remote.status.disks')}>
      {heading(t('remote.status.disks'))}
      {s.disks === null ? (
        unavailable
      ) : s.disks.length === 0 ? (
        <p className="st-muted">{t('remote.status.noDisks')}</p>
      ) : (
        <div className="st-list">
          {s.disks.map((d) => (
            <div key={`${d.filesystem}\n${d.mount}`} className="st-disk">
              <span className="st-mono st-disk-mount" title={`${d.mount}\n${d.filesystem}`}>{d.mount}</span>
              <Meter percent={Math.min(100, Math.max(0, d.usedPercent))} tone={d.level === 'ok' ? '' : d.level} label={t('remote.status.diskAria', { mount: d.mount })} />
              <span className={`st-disk-pct${d.level === 'ok' ? '' : ` ${d.level}`}`}>{Math.round(d.usedPercent)}%</span>
              <span className="st-disk-size">{t('remote.status.diskUsedOf', { used: formatKb(d.usedKb), size: formatKb(d.sizeKb) })}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  )

  const renderFailed = (s: RemoteStatus) => {
    const units = s.failedUnits
    return (
      <section className="st-section" aria-label={t('remote.status.failedUnits')}>
        {heading(units && units.length > 0 ? t('remote.status.failedUnitsCount', { n: units.length }) : t('remote.status.failedUnits'))}
        {units === null ? (
          unavailable
        ) : units.length === 0 ? (
          <div className="st-row">
            <span className="st-dot ok" aria-hidden="true" />
            <span className="st-muted-inline">{t('remote.status.noFailed')}</span>
          </div>
        ) : (
          <div className="st-list">
            {units.map((u) => (
              <div key={u} className="st-row">
                <span className="st-dot bad" aria-hidden="true" />
                <span className="st-mono st-name" title={u}>{u}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    )
  }

  const serviceRow = (svc: StatusService) => {
    const stateText = t(`remote.status.state.${svc.state}`)
    return (
      <div key={svc.name} className="st-row">
        <span className={`st-dot ${SERVICE_TONE[svc.state]}`} aria-hidden="true" />
        <span className="st-mono st-name" title={svc.name}>{svc.name}</span>
        <span className="st-state">{stateText}</span>
        {svc.sub && svc.sub !== svc.state && <span className="st-sub">{svc.sub}</span>}
      </div>
    )
  }

  const renderServices = (s: RemoteStatus, defaults: boolean) => (
    <section className="st-section" aria-label={t('remote.status.services')}>
      {heading(t('remote.status.services'))}
      {s.services === null ? (
        unavailable
      ) : s.services.length === 0 ? (
        <p className="st-muted">{defaults ? t('remote.status.noneOfDefaults') : t('remote.status.unavailable')}</p>
      ) : (
        <div className="st-list">{s.services.map(serviceRow)}</div>
      )}
      {defaults && s.services !== null && <p className="st-hint">{t('remote.status.defaultsHint')}</p>}
    </section>
  )

  return (
    <>
      <div className="remote-session-pane-bar">
        <span className="ctr-summary">{t('remote.status.barTitle')}</span>
        <span className="containers-bar-spacer" />
        <button type="button" className={`fb-icon-btn${loading ? ' refreshing' : ''}`} aria-busy={loading} onClick={load} disabled={!canLoad} title={t('remote.status.refresh')} aria-label={t('remote.status.refresh')}>
          <FbIcon.refresh busy={loading} />
        </button>
      </div>
      <div className={`containers-panel status-panel${loading && shown ? ' refreshing' : ''}`}>
        {!ready && !shown && <p className="containers-note">{t('remote.containers.notConnected')}</p>}
        {(ready || fixture) && loading && !shown && <p className="containers-note">{t('remote.status.loading')}</p>}
        {shown && !shown.ok && (
          <div className="block err containers-error" role="alert">
            {shown.error}
          </div>
        )}
        {shown?.ok && shown.status && (
          <>
            {!shown.status.complete && <p className="containers-note st-partial">{t('remote.status.partial')}</p>}
            {renderLoad(shown.status)}
            {renderMemory(shown.status)}
            {renderDisks(shown.status)}
            {renderFailed(shown.status)}
            {renderServices(shown.status, shown.defaults === true)}
          </>
        )}
      </div>
    </>
  )
}
