import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { RemoteStatus, RemoteStatusResult, ServerSpecs, ServerSpecsResult, SshHostPublic, StatusService, StatusServiceState } from '../types'
import { formatKb, formatUptime, loadTone, usageTone, LOAD_WARN_PER_CPU, USAGE_WARN_PERCENT, type StatusTone } from '../lib/status-format-pure'
import {
  blocksTotalBytes,
  filterPackages,
  formatBytes,
  formatRate,
  sampleIsFresh,
  totalRate,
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
import ServerActivity from './ServerActivity'
import type { ServerActivityResult } from '../types'
import './ServerSheet.css'

/** What the sheet shows of the saved server without reading anything. */
export type SheetHost = Pick<SshHostPublic, 'id' | 'name' | 'host' | 'port' | 'username' | 'authType' | 'jumpHostName' | 'vpnName'> & Partial<Pick<SshHostPublic, 'production'>>

interface Props {
  host: SheetHost
  /** The reading can run: the server's SSH connection is up. */
  ready: boolean
  /**
   * The wide shape, for the whole body of a session: a summary of the server stays on the
   * left (who it is, how it is reached, the figures and the warnings) and the sections flow
   * in columns beside it. The same sheet and the same readings as the one-column shape.
   */
  wide?: boolean
  /** Renders from this and never calls IPC, so the sheet can be looked at without a server. */
  fixture?: { result: RemoteStatusResult; readAt: number; specs?: ServerSpecsResult; activity?: ServerActivityResult }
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
 *
 * The specifications (system, storage, network, listening ports, software) come from a slower
 * reading, taken only when its button is pressed: never on opening, since the sections stay
 * open from one server to the next. Main keeps the last one of each server with its time, and
 * the sheet shows it under that time. Its CPU and network sample goes on top only when it was
 * taken close to the quick reading; otherwise the load and the uptime stay there.
 *
 * Activity is the other view, behind the switch in the bar: what the server recorded over
 * the last two days (ServerActivity.tsx). It reads the server when it opens, so the sheet
 * always opens on "Now" and the choice is not remembered.
 */
export default function ServerSheet({ host, ready, wide = false, fixture }: Props) {
  const t = useT()
  const { locale } = useLanguage()
  const [result, setResult] = useState<RemoteStatusResult | null>(null)
  const [readAt, setReadAt] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState<SheetOpen>(readOpen)
  const [specsResult, setSpecsResult] = useState<ServerSpecsResult | null>(null)
  const [specsLoading, setSpecsLoading] = useState(false)
  const [query, setQuery] = useState('')
  const [view, setView] = useState<'now' | 'activity'>(fixture?.activity ? 'activity' : 'now')
  const reqRef = useRef(0)
  const specsReqRef = useRef(0)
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

  const loadSpecs = useCallback(
    (mode: 'cached' | 'read'): void => {
      const req = ++specsReqRef.current
      if (mode === 'read') setSpecsLoading(true)
      const done = (res: ServerSpecsResult) => {
        if (req !== specsReqRef.current) return
        // A failed new reading keeps the one already on screen, with its own time.
        setSpecsResult((prev) => (res.ok || !prev?.specs ? res : { ...prev, ok: false, error: res.error }))
        setSpecsLoading(false)
        // The quick reading again, so the figures on top and the new sample are of one moment.
        if (mode === 'read' && res.ok && res.specs) load()
      }
      window.electronAPI.remoteSpecs(hostId, mode).then(done, (e: unknown) => done({ ok: false, error: e instanceof Error ? e.message : String(e) }))
    },
    [hostId, load]
  )

  // What main kept for this server: no command runs on the server for it.
  useEffect(() => {
    if (fixture) return
    setSpecsResult(null)
    setQuery('')
    // Another server: back to the view that reads nothing slow.
    setView('now')
    loadSpecs('cached')
    return () => {
      specsReqRef.current++
    }
  }, [loadSpecs, fixture])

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
  const specsShown = fixture ? (fixture.specs ?? null) : specsResult
  const specs: ServerSpecs | undefined = specsShown?.specs
  const specsAt = specsShown?.readAt ?? null
  const canReadSpecs = ready && !specsLoading && !fixture
  const sample = specs && sampleIsFresh(specsAt, at) ? specs : undefined
  const time = (ms: number, withDate = false) =>
    new Date(ms).toLocaleString(locale, withDate ? { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit' })
  // The specifications may be from another day: then the day goes with the hour, without the year.
  const specsTime = (ms: number) =>
    new Date(ms).toDateString() === new Date(at ?? Date.now()).toDateString()
      ? time(ms)
      : new Date(ms).toLocaleString(locale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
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
    const rate = sample ? totalRate(sample.net) : null
    return (
      <div className="svs-tiles">
        {sample && sample.cpuPercent !== null && specsAt !== null ? (
          <Tile
            label={t('remote.sheet.cpu')}
            value={pct(sample.cpuPercent)}
            tone={usageTone(sample.cpuPercent)}
            sub={t('remote.sheet.cpuSub', { load: s.load ? s.load.one.toFixed(2) : '-', time: time(specsAt) })}
            meter={<Meter percent={sample.cpuPercent} tone={usageTone(sample.cpuPercent)} label={t('remote.sheet.cpuUse')} />}
          />
        ) : (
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
        )}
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
        {rate ? (
          <Tile
            label={t('remote.sheet.network')}
            value={formatRate(rate.rxBps + rate.txBps)}
            sub={t('remote.sheet.netSub', { rx: formatRate(rate.rxBps), tx: formatRate(rate.txBps) })}
          />
        ) : (
          <Tile
            label={t('remote.sheet.uptime')}
            value={s.uptimeSeconds !== null ? formatUptime(s.uptimeSeconds) : '-'}
            sub={s.uptimeSeconds !== null && at !== null ? t('remote.sheet.upSince', { when: time(at - s.uptimeSeconds * 1000, true) }) : notRead}
          />
        )}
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
        {s.uptimeSeconds !== null &&
          row('uptime', t('remote.sheet.uptime'), <span className="svs-row-text">{formatUptime(s.uptimeSeconds)}</span>)}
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

  const textRow = (key: string, name: string, value: string | null, mono = false) =>
    row(key, name, <span className={`svs-row-text right${value === null ? ' mute' : mono ? ' st-mono' : ''}`} title={value ?? undefined}>{value ?? notRead}</span>, 'wide')
  const subhead = (text: string) => <p className="svs-subhead">{text}</p>

  const system = (sp: ServerSpecs) => (
    <div className="svs-rows">
      {textRow('os', t('remote.sheet.os'), sp.system.os)}
      {textRow('kernel', t('remote.sheet.kernel'), sp.system.kernel, true)}
      {textRow('arch', t('remote.sheet.arch'), sp.system.arch, true)}
      {textRow('name', t('remote.sheet.machineName'), sp.system.hostname, true)}
      {textRow('virt', t('remote.sheet.virtualization'), sp.system.virtualization === 'none' ? t('remote.sheet.bareMetal') : sp.system.virtualization)}
      {textRow('cpu', t('remote.sheet.processor'), sp.system.cpuModel === null && sp.system.cpus === null ? null : [sp.system.cpuModel, sp.system.cpus === null ? null : plural(t, 'remote.status.cpus', sp.system.cpus)].filter(Boolean).join(' · '))}
      {textRow('use', t('remote.sheet.cpuUse'), sp.cpuPercent === null ? null : pct(sp.cpuPercent))}
      {textRow('tz', t('remote.sheet.timezone'), sp.system.timezone)}
    </div>
  )

  const storage = (sp: ServerSpecs) => (
    <>
      {subhead(t('remote.sheet.disksTitle'))}
      <div className="svs-rows">
        {sp.blocks === null
          ? row('none', t('remote.sheet.disksTitle'), <span className="svs-row-text mute">{notRead}</span>, 'text')
          : sp.blocks.map((b) =>
              row(
                b.name,
                <span className="st-mono svs-mono" title={b.model ?? b.name}>{b.name}</span>,
                <span className="svs-row-text right" title={b.model ?? undefined}>
                  {[formatBytes(b.sizeBytes), b.rotational === null ? null : b.rotational ? t('remote.sheet.diskHdd') : t('remote.sheet.diskSsd'), b.model].filter(Boolean).join(' · ')}
                </span>,
                'wide'
              )
            )}
      </div>
      {subhead(t('remote.sheet.filesystemsTitle'))}
      <div className="svs-rows">
        {sp.mounts === null
          ? row('none', t('remote.sheet.filesystemsTitle'), <span className="svs-row-text mute">{notRead}</span>, 'text')
          : sp.mounts.map((m) =>
              row(
                `${m.filesystem}\n${m.mount}`,
                <span className="st-mono svs-mono" title={`${m.mount}\n${m.filesystem}`}>{m.mount}</span>,
                <span className="svs-row-text right">
                  {m.type}
                  {m.inodesPercent !== null ? ` · ${t('remote.sheet.inodes', { percent: pct(m.inodesPercent) })}` : ''}
                </span>,
                'wide'
              )
            )}
      </div>
    </>
  )

  const network = (sp: ServerSpecs) => (
    <div className="svs-rows">
      {sp.addresses === null
        ? row('addr', t('remote.sheet.addresses'), <span className="svs-row-text mute">{notRead}</span>, 'text')
        : sp.addresses.map((a) =>
            row(`${a.iface} ${a.address}`, <span className="st-mono svs-mono">{a.iface}</span>, <span className="svs-row-text st-mono right" title={a.address}>{a.address}</span>, 'wide')
          )}
      {textRow('route', t('remote.sheet.defaultRoute'), sp.gateway, true)}
      {textRow('dns', t('remote.sheet.nameServers'), sp.dns ? sp.dns.join(', ') : null, true)}
      {sp.net === null
        ? textRow('traffic', t('remote.sheet.traffic'), null)
        : sp.net.map((r) =>
            row(
              `rate ${r.iface}`,
              <span className="svs-row-svc">
                <span>{t('remote.sheet.traffic')}</span>
                <span className="st-mono svs-mono">{r.iface}</span>
              </span>,
              <span className="svs-row-text right">{t('remote.sheet.netSub', { rx: formatRate(r.rxBps), tx: formatRate(r.txBps) })}</span>,
              'wide'
            )
          )}
    </div>
  )

  const ports = (sp: ServerSpecs) => (
    <>
      <div className="svs-rows">
        {sp.ports === null
          ? row('none', t('remote.sheet.ports'), <span className="svs-row-text mute">{notRead}</span>, 'text')
          : sp.ports.length === 0
            ? row('none', t('remote.sheet.ports'), <span className="svs-row-text mute">{t('remote.sheet.portsNone')}</span>, 'text')
            : sp.ports.map((p) =>
                row(
                  `${p.proto} ${p.address} ${p.port}`,
                  <span className="st-mono svs-mono">
                    {p.port}/{p.proto}
                  </span>,
                  <span className="svs-row-text st-mono right" title={p.address}>{p.address}</span>,
                  'wide'
                )
              )}
      </div>
      {sp.ports !== null && sp.ports.length > 0 && <p className="st-hint svs-hint">{t('remote.sheet.portsOwner')}</p>}
    </>
  )

  const software = (sp: ServerSpecs) => {
    if (!sp.packages) return <div className="svs-rows">{row('none', t('remote.sheet.software'), <span className="svs-row-text mute">{notRead}</span>, 'text')}</div>
    const found = filterPackages(sp.packages, query)
    return (
      <>
        <div className="svs-search">
          <input
            className="text-input"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('remote.sheet.softwareSearch')}
            aria-label={t('remote.sheet.softwareSearch')}
            spellCheck={false}
          />
        </div>
        <div className="svs-rows">
          {found.rows.length === 0
            ? row('none', t('remote.sheet.software'), <span className="svs-row-text mute">{t('remote.sheet.softwareNone')}</span>, 'text')
            : found.rows.map((p) =>
                row(p.name, <span className="st-mono svs-mono" title={p.name}>{p.name}</span>, <span className="svs-row-text st-mono right" title={p.version}>{p.version}</span>, 'wide')
              )}
        </div>
        {found.matches > found.rows.length && <p className="st-hint svs-hint">{t('remote.sheet.softwareShowing', { shown: found.rows.length, matches: found.matches })}</p>}
        {sp.packages.truncated && <p className="st-hint svs-hint">{t('remote.sheet.softwareTruncated', { listed: sp.packages.list.length, count: sp.packages.count })}</p>}
      </>
    )
  }

  // The specification sections exist once there is a reading; before that one line says so.
  const specSection = (id: SheetSection, title: string, summary: (sp: ServerSpecs) => string | null, body: (sp: ServerSpecs) => ReactNode) =>
    specs ? section(id, title, summary(specs) ?? notRead, '', body(specs)) : null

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

  const switcher = (
    <span className="sva-switch" role="group" aria-label={t('remote.sheet.viewLabel')}>
      <button type="button" aria-pressed={view === 'now'} onClick={() => setView('now')}>
        {t('remote.sheet.viewNow')}
      </button>
      <button type="button" aria-pressed={view === 'activity'} onClick={() => setView('activity')}>
        {t('remote.sheet.viewActivity')}
      </button>
    </span>
  )

  // The figures and this reading's warnings: on top of the column, or in the wide summary.
  const figures = status && (
    <>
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
    </>
  )

  // Wide: the summary beside whichever view is showing.
  const frame = (main: ReactNode) =>
    wide ? (
      <div className="svs-wide">
        <aside className="svs-aside" aria-label={t('remote.sheet.summary')}>
          <div className="svs-aside-head">
            <span className="svs-aside-name" title={host.name}>
              {host.name}
            </span>
            {host.production && (
              <span className="prod-pill" title={t('remote.prod.title')}>
                {t('remote.prod.pill')}
              </span>
            )}
          </div>
          <div className={`svs-aside-state${ready ? ' on' : ''}`}>
            <span className={`st-dot ${ready ? 'ok' : 'mute'}`} aria-hidden="true" />
            {t(ready ? 'remote.sheet.connected' : 'remote.containers.notConnected')}
          </div>
          <section className="svs-section">{access}</section>
          {figures}
        </aside>
        <div className="svs-wide-main">{main}</div>
      </div>
    ) : (
      main
    )

  if (view === 'activity') {
    return frame(
      <ServerActivity hostId={hostId} ready={ready} wide={wide} switcher={switcher} fixture={fixture?.activity ? { result: fixture.activity } : undefined} />
    )
  }

  return frame(
    <>
      <div className="remote-session-pane-bar">
        {switcher}
        <span className="ctr-summary">{at !== null && shown ? t('remote.sheet.readAt', { time: time(at) }) : t('remote.status.barTitle')}</span>
        <span className="containers-bar-spacer" />
        <button type="button" className={`fb-icon-btn${loading ? ' refreshing' : ''}`} aria-busy={loading} onClick={load} disabled={!canLoad} title={t('remote.sheet.readNow')} aria-label={t('remote.sheet.readNow')}>
          <FbIcon.refresh busy={loading} />
        </button>
      </div>
      <div className={`containers-panel server-sheet${wide ? ' wide' : ''}${loading && shown ? ' refreshing' : ''}`}>
        <div className="svs-cols">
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
            {!wide && figures}
            <div className="svs-group">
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
            </div>
          </>
        )}
        <div className="svs-specs-bar">
          <span className="svs-specs-title">{t('remote.sheet.specs')}</span>
          <span className="svs-specs-when">{specsAt !== null && specs ? t('remote.sheet.specsReadAt', { time: specsTime(specsAt) }) : ''}</span>
          <button type="button" className="btn-ghost small" onClick={() => loadSpecs('read')} disabled={!canReadSpecs}>
            {specsLoading ? t('remote.sheet.specsReading') : t('remote.sheet.specsRead')}
          </button>
        </div>
        {specsShown && !specsShown.ok && specsShown.error && (
          <div className="block err containers-error" role="alert">
            {specsShown.error}
          </div>
        )}
        {!specs && !specsLoading && <p className="svs-foot">{t('remote.sheet.specsNever')}</p>}
        {specs && !specs.complete && <p className="containers-note st-partial">{t('remote.sheet.specsPartial')}</p>}
        <div className="svs-group">
        {specSection('system', t('remote.sheet.system'), (sp) => [sp.system.os, sp.system.arch].filter(Boolean).join(' · ') || null, system)}
        {specSection(
          'storage',
          t('remote.sheet.storage'),
          (sp) => (sp.blocks ? plural(t, 'remote.sheet.storageSummary', sp.blocks.length, { size: formatBytes(blocksTotalBytes(sp.blocks)) }) : null),
          storage
        )}
        {specSection('network', t('remote.sheet.network'), (sp) => (sp.addresses ? plural(t, 'remote.sheet.networkSummary', sp.addresses.length) : null), network)}
        {specSection('ports', t('remote.sheet.ports'), (sp) => (sp.ports ? plural(t, 'remote.sheet.portsSummary', sp.ports.length) : null), ports)}
        {specSection(
          'software',
          t('remote.sheet.software'),
          (sp) => (sp.packages ? t('remote.sheet.softwareSummary', { count: sp.packages.count, manager: sp.packages.manager }) : null),
          software
        )}
        </div>
        {!wide && section('access', t('remote.sheet.access'), accessSummary, '', access)}
        <p className="svs-foot">{t('remote.sheet.remembered')}</p>
        </div>
      </div>
    </>
  )
}
