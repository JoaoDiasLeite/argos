import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { RemoteStatus, RemoteStatusResult, SshHostPublic, StatusService, StatusServiceState } from '../types'
import { formatKb, formatUptime, loadTone, usageTone, LOAD_WARN_PER_CPU, USAGE_WARN_PERCENT, type StatusTone } from '../lib/status-format-pure'
import {
  fullestDisk,
  otherFailedUnits,
  memoryUse,
  parseSheetOpen,
  serializeSheetOpen,
  servicesCount,
  sheetWarnings,
  SHEET_OPEN_KEY,
  toggleSheetSection,
  type SheetOpen,
  type SheetSection,
  type SheetWarning
} from '../lib/server-sheet-pure'
import { useLanguage, useT } from '../i18n'
import { plural } from '../../../shared/i18n'
import { FbIcon } from './SftpBrowser'
import './ContainersPanel.css'
import './StatusPanel.css'
import './ServerSheet.css'

/** What the sheet shows of the saved server without reading anything. */
export type SheetHost = Pick<SshHostPublic, 'id' | 'name' | 'host' | 'port' | 'username' | 'authType' | 'jumpHostName' | 'vpnName'>

interface Props {
  host: SheetHost
  /** The reading can run: the server's SSH connection is up. */
  ready: boolean
  /** Renders from this and never calls IPC, so the sheet can be looked at without a server. */
  fixture?: { result: RemoteStatusResult; readAt: number }
}

const SERVICE_TONE: Record<StatusServiceState, string> = {
  active: 'ok',
  activating: 'warn',
  failed: 'bad',
  inactive: 'mute',
  'not-found': 'mute',
  unknown: 'mute'
}

const AUTH_KEY = { password: 'remote.auth.password', key: 'remote.auth.key', agent: 'remote.auth.agent' } as const

function readOpen(): SheetOpen {
  try {
    return parseSheetOpen(localStorage.getItem(SHEET_OPEN_KEY))
  } catch {
    return parseSheetOpen(null)
  }
}

const Chevron = ({ open }: { open: boolean }) => (
  <svg className={`ctr-chevron${open ? ' open' : ''}`} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 6l6 6-6 6" />
  </svg>
)

const WarnIcon = () => (
  <svg className="svs-warn-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 4l9 16H3z" />
    <path d="M12 10v4M12 17.5v.5" />
  </svg>
)

function Meter({ percent, tone, label }: { percent: number; tone: string; label: string }) {
  const value = Math.round(percent)
  return (
    <div className="st-meter svs-meter" role="meter" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <div className={`st-meter-fill${tone ? ` ${tone}` : ''}`} style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
    </div>
  )
}

/** One of the large figures over the sections. Its tone is carried by the figure's colour
 *  and by the warning line under the tiles, never by colour alone. */
function Tile({ label, mono, value, sub, tone, meter }: { label: string; mono?: boolean; value: string; sub: string; tone?: StatusTone; meter?: ReactNode }) {
  return (
    <div className={`svs-tile${tone ? ` ${tone}` : ''}`}>
      <span className={`svs-tile-label${mono ? ' st-mono' : ''}`} title={label}>{label}</span>
      <span className="svs-tile-value">{value}</span>
      <span className="svs-tile-sub" title={sub}>{sub}</span>
      {meter}
    </div>
  )
}

/**
 * The server sheet (experimental): what the machine is and how it is doing, before you work
 * on it. This first cut is fed by the reading the Status pane takes (one exec, on opening
 * and on Refresh) plus what the saved server already says about how it is reached. Large
 * figures on top, then sections that open and close; which are open is remembered.
 * A figure the server could not give is said to be unavailable, never drawn as zero.
 */
export default function ServerSheet({ host, ready, fixture }: Props) {
  const t = useT()
  const { locale } = useLanguage()
  const [result, setResult] = useState<RemoteStatusResult | null>(null)
  const [readAt, setReadAt] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState<SheetOpen>(readOpen)
  const reqRef = useRef(0)
  const hostId = host.id

  const load = useCallback((): void => {
    const req = ++reqRef.current
    setLoading(true)
    const done = (res: RemoteStatusResult) => {
      if (req !== reqRef.current) return
      setResult(res)
      setReadAt(Date.now())
      setLoading(false)
    }
    window.electronAPI.remoteStatus(hostId).then(done, (e: unknown) => done({ ok: false, error: e instanceof Error ? e.message : String(e) }))
  }, [hostId])

  useEffect(() => {
    if (fixture) return
    if (ready) load()
    return () => {
      // A reply for a server we left, or after unmount, is dropped.
      reqRef.current++
    }
  }, [ready, load, fixture])

  const toggle = (id: SheetSection) => {
    const next = toggleSheetSection(open, id)
    setOpen(next)
    try {
      localStorage.setItem(SHEET_OPEN_KEY, serializeSheetOpen(next))
    } catch {
      // storage unavailable: the choice just isn't remembered.
    }
  }

  const shown = fixture?.result ?? result
  const at = fixture?.readAt ?? readAt
  const canLoad = ready && !loading && !fixture
  const status = shown?.ok ? shown.status : undefined
  const time = (ms: number, withDate = false) =>
    new Date(ms).toLocaleString(locale, withDate ? { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit' })
  const pct = (n: number) => `${Math.round(n)}%`
  const unavailable = t('remote.status.unavailable')
  const notRead = t('remote.sheet.notRead')

  const section = (id: SheetSection, title: string, summary: string, tone: '' | 'warn' | 'alert', body: ReactNode) => (
    <section className="svs-section">
      <button type="button" className="svs-section-head" aria-expanded={open[id]} onClick={() => toggle(id)}>
        <Chevron open={open[id]} />
        <span className="svs-section-title">{title}</span>
        <span className={`svs-section-summary${tone ? ` ${tone}` : ''}`}>{summary}</span>
      </button>
      {open[id] && <div className="svs-section-body">{body}</div>}
    </section>
  )

  const row = (key: string, name: ReactNode, rest: ReactNode, cls = '') => (
    <div key={key} className={`svs-row${cls ? ` ${cls}` : ''}`}>
      <span className="svs-row-name">{name}</span>
      {rest}
    </div>
  )

  const warningText = (w: SheetWarning): string => {
    switch (w.kind) {
      case 'disk':
        return t('remote.sheet.warn.disk', { mount: w.mount, percent: pct(w.percent), limit: pct(USAGE_WARN_PERCENT) })
      case 'memory':
        return t('remote.sheet.warn.memory', { percent: pct(w.percent), limit: pct(USAGE_WARN_PERCENT) })
      case 'load':
        return t('remote.sheet.warn.load', { load: w.perCpu.toFixed(2), limit: LOAD_WARN_PER_CPU.toFixed(2) })
      case 'failedUnits':
        return plural(t, 'remote.sheet.warn.failedUnits', w.units.length, { names: w.units.slice(0, 3).join(', ') })
      case 'service':
        return t('remote.sheet.warn.service', { name: w.name })
    }
  }

  const tiles = (s: RemoteStatus) => {
    const mem = s.memory ? memoryUse(s.memory) : null
    const disk = fullestDisk(s.disks)
    const perCpu = s.load && s.load.cpus ? s.load.one / s.load.cpus : null
    return (
      <div className="svs-tiles">
        <Tile
          label={t('remote.status.load')}
          value={s.load ? s.load.one.toFixed(2) : '-'}
          tone={s.load ? loadTone(s.load.one, s.load.cpus) : ''}
          sub={
            !s.load
              ? notRead
              : perCpu !== null && s.load.cpus
                ? t('remote.sheet.loadPerCpu', { load: perCpu.toFixed(2), cpus: plural(t, 'remote.status.cpus', s.load.cpus) })
                : t('remote.sheet.loadOneMinute')
          }
        />
        <Tile
          label={t('remote.status.memory')}
          value={mem ? pct(mem.percent) : '-'}
          tone={mem ? usageTone(mem.percent) : ''}
          sub={mem && s.memory ? t('remote.status.diskUsedOf', { used: formatKb(mem.usedKb), size: formatKb(s.memory.totalKb) }) : notRead}
          meter={mem && <Meter percent={mem.percent} tone={usageTone(mem.percent)} label={t('remote.status.memoryAria')} />}
        />
        <Tile
          label={disk ? disk.mount : t('remote.status.disks')}
          mono={!!disk}
          value={disk ? pct(disk.usedPercent) : '-'}
          tone={disk && disk.level !== 'ok' ? disk.level : ''}
          sub={disk ? t('remote.status.diskUsedOf', { used: formatKb(disk.usedKb), size: formatKb(disk.sizeKb) }) : notRead}
          meter={disk && <Meter percent={disk.usedPercent} tone={disk.level === 'ok' ? '' : disk.level} label={t('remote.status.diskAria', { mount: disk.mount })} />}
        />
        <Tile
          label={t('remote.sheet.uptime')}
          value={s.uptimeSeconds !== null ? formatUptime(s.uptimeSeconds) : '-'}
          sub={s.uptimeSeconds !== null && at !== null ? t('remote.sheet.upSince', { when: time(at - s.uptimeSeconds * 1000, true) }) : notRead}
        />
      </div>
    )
  }

  const resources = (s: RemoteStatus) => {
    const mem = s.memory ? memoryUse(s.memory) : null
    const figures = (percent: number, tone: string, used: number, size: number) => (
      <>
        <span className={`svs-row-pct${tone ? ` ${tone}` : ''}`}>{pct(percent)}</span>
        <span className="svs-row-size">{t('remote.status.diskUsedOf', { used: formatKb(used), size: formatKb(size) })}</span>
      </>
    )
    return (
      <div className="svs-rows">
        {row(
          'load',
          t('remote.status.load'),
          s.load ? (
            <span className="svs-row-text st-mono" title={t('remote.status.loadAvg')}>
              {s.load.one.toFixed(2)} · {s.load.five.toFixed(2)} · {s.load.fifteen.toFixed(2)}
            </span>
          ) : (
            <span className="svs-row-text mute">{unavailable}</span>
          )
        )}
        {mem && s.memory ? (
          <>
            {row(
              'ram',
              t('remote.status.ram'),
              <>
                <Meter percent={mem.percent} tone={usageTone(mem.percent)} label={t('remote.status.memoryAria')} />
                {figures(mem.percent, usageTone(mem.percent), mem.usedKb, s.memory.totalKb)}
              </>
            )}
            {row(
              'swap',
              t('remote.status.swap'),
              s.memory.swapTotalKb > 0 ? (
                <>
                  <Meter percent={mem.swapPercent} tone={usageTone(mem.swapPercent)} label={t('remote.status.swapAria')} />
                  {figures(mem.swapPercent, usageTone(mem.swapPercent), mem.swapUsedKb, s.memory.swapTotalKb)}
                </>
              ) : (
                <span className="svs-row-text mute">{t('remote.status.noSwap')}</span>
              )
            )}
          </>
        ) : (
          row('ram', t('remote.status.memory'), <span className="svs-row-text mute">{unavailable}</span>, 'text')
        )}
        {s.disks === null
          ? row('disks', t('remote.status.disks'), <span className="svs-row-text mute">{unavailable}</span>, 'text')
          : s.disks.map((d) =>
              row(
                `${d.filesystem}\n${d.mount}`,
                <span className="st-mono svs-mono" title={`${d.mount}\n${d.filesystem}`}>{d.mount}</span>,
                <>
                  <Meter percent={d.usedPercent} tone={d.level === 'ok' ? '' : d.level} label={t('remote.status.diskAria', { mount: d.mount })} />
                  {figures(d.usedPercent, d.level === 'ok' ? '' : d.level, d.usedKb, d.sizeKb)}
                </>
              )
            )}
      </div>
    )
  }

  const serviceRow = (svc: StatusService) =>
    row(
      svc.name,
      <span className="svs-row-svc">
        <span className={`st-dot ${SERVICE_TONE[svc.state]}`} aria-hidden="true" />
        <span className="st-mono svs-mono" title={svc.name}>{svc.name}</span>
      </span>,
      <span className="svs-row-text right">
        {t(`remote.status.state.${svc.state}`)}
        {svc.sub && svc.sub !== svc.state ? ` · ${svc.sub}` : ''}
      </span>,
      'wide'
    )

  const services = (s: RemoteStatus, defaults: boolean) => (
    <>
      <div className="svs-rows">
        {s.services === null
          ? row('none', t('remote.status.services'), <span className="svs-row-text mute">{unavailable}</span>, 'text')
          : s.services.length === 0
            ? row('none', t('remote.status.services'), <span className="svs-row-text mute">{defaults ? t('remote.status.noneOfDefaults') : unavailable}</span>, 'text')
            : s.services.map(serviceRow)}
        {s.failedUnits === null
          ? row('failed', t('remote.status.failedUnits'), <span className="svs-row-text mute">{unavailable}</span>, 'text')
          : s.failedUnits.length === 0
            ? row('failed', t('remote.status.failedUnits'), <span className="svs-row-text right">{t('remote.status.noFailed')}</span>, 'wide')
            : (otherFailedUnits(s) ?? []).map((u) =>
                row(
                  `failed:${u}`,
                  <span className="svs-row-svc">
                    <span className="st-dot bad" aria-hidden="true" />
                    <span className="st-mono svs-mono" title={u}>{u}</span>
                  </span>,
                  <span className="svs-row-text right">{t('remote.status.state.failed')}</span>,
                  'wide'
                )
              )}
      </div>
      {defaults && s.services !== null && <p className="st-hint svs-hint">{t('remote.status.defaultsHint')}</p>}
    </>
  )

  const servicesSummary = (s: RemoteStatus): { text: string; tone: '' | 'alert' } => {
    const count = servicesCount(s)
    const failed = s.failedUnits?.length ?? 0
    const parts: string[] = []
    if (count) parts.push(count.total > 0 ? t('remote.sheet.servicesActive', { active: count.active, total: count.total }) : t('remote.sheet.servicesNone'))
    if (failed > 0) parts.push(plural(t, 'remote.sheet.failedCount', failed))
    return { text: parts.join(' · ') || unavailable, tone: failed > 0 || s.services?.some((x) => x.state === 'failed') ? 'alert' : '' }
  }

  const access = (
    <div className="svs-rows">
      {row('addr', t('remote.sheet.address'), <span className="svs-row-text st-mono right">{host.port === 22 ? host.host : `${host.host}:${host.port}`}</span>, 'wide')}
      {row('user', t('remote.sheet.account'), <span className="svs-row-text st-mono right">{host.username}</span>, 'wide')}
      {row('auth', t('remote.sheet.signIn'), <span className="svs-row-text right">{t(AUTH_KEY[host.authType])}</span>, 'wide')}
      {host.jumpHostName && row('jump', t('remote.sheet.through'), <span className="svs-row-text right">{host.jumpHostName}</span>, 'wide')}
      {host.jumpHostName && host.vpnName && row('vpn', t('remote.sheet.vpn'), <span className="svs-row-text right">{host.vpnName}</span>, 'wide')}
    </div>
  )
  const accessSummary = `${host.username}@${host.host}${host.jumpHostName ? ` · ${t('remote.via', { name: host.jumpHostName })}` : ''}`

  const warnings = status ? sheetWarnings(status) : []
  const disksCount = status?.disks?.length ?? 0

  return (
    <>
      <div className="remote-session-pane-bar">
        <span className="ctr-summary">{at !== null && shown ? t('remote.sheet.readAt', { time: time(at) }) : t('remote.status.barTitle')}</span>
        <span className="containers-bar-spacer" />
        <button type="button" className="fb-icon-btn" onClick={load} disabled={!canLoad} title={t('remote.sheet.readNow')} aria-label={t('remote.sheet.readNow')}>
          <FbIcon.refresh />
        </button>
      </div>
      <div className="containers-panel server-sheet">
        {!ready && !shown && <p className="containers-note">{t('remote.containers.notConnected')}</p>}
        {(ready || fixture) && loading && !shown && <p className="containers-note">{t('remote.status.loading')}</p>}
        {shown && !shown.ok && (
          <div className="block err containers-error" role="alert">
            {shown.error}
          </div>
        )}
        {status && (
          <>
            {!status.complete && <p className="containers-note st-partial">{t('remote.status.partial')}</p>}
            {tiles(status)}
            {warnings.length > 0 && (
              <ul className="svs-warnings" aria-label={t('remote.sheet.warnings')}>
                {warnings.map((w, i) => (
                  <li key={i} className={`svs-warning ${w.tone}`}>
                    <WarnIcon />
                    <span>{warningText(w)}</span>
                  </li>
                ))}
              </ul>
            )}
            {section(
              'resources',
              t('remote.sheet.resources'),
              status.disks === null ? t('remote.sheet.resourcesNoDisks') : plural(t, 'remote.sheet.filesystems', disksCount),
              '',
              resources(status)
            )}
            {(() => {
              const sum = servicesSummary(status)
              return section('services', t('remote.status.services'), sum.text, sum.tone, services(status, shown?.defaults === true))
            })()}
          </>
        )}
        {section('access', t('remote.sheet.access'), accessSummary, '', access)}
        <p className="svs-foot">{t('remote.sheet.remembered')}</p>
      </div>
    </>
  )
}
