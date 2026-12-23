import { useCallback, useEffect, useRef, useState, type JSX, type ReactNode } from 'react'
import { RemoteTarget, type ContainerTabMode, type HostSecretFlags, type RemoteCli, type SshHostPublic, type RemoteContainerTarget, type VpnDownInfo } from '../types'
import ChatTerminal from '../components/ChatTerminal'
import RemoteTerminal from '../components/RemoteTerminal'
import SftpBrowser from '../components/SftpBrowser'
import ContainersPanel from '../components/ContainersPanel'
import StatusPanel from '../components/StatusPanel'
import ServerSheet from '../components/ServerSheet'
import LocalBrowser from '../components/LocalBrowser'
import FileEditor from '../components/FileEditor'
import PortForwardsButton from '../components/PortForwardsButton'
import { VpnDot } from '../components/GatewayVpns'
import { useVpnStates, vpnKey } from '../hooks/useVpnStates'
import { useLabs } from '../hooks/useLabs'
import { readLocalFile, writeLocalFile } from '../lib/local-file-io'
import { expandHome } from '../lib/terminal-cwd'
import { useT } from '../i18n'
import type { MessageKey } from '../../../shared/i18n'
import './views.css'
import './RemoteSessionView.css'

interface Props {
  target: RemoteTarget
  /** This session's 1-based number within its target's group. A target can have several
   *  sessions open at once, and each needs its OWN shell — so it has to reach the terminal
   *  id, or two sessions on one host would share (and fight over) a single channel. */
  seq: number
  /** True while this session's tab is the one currently shown (view is 'remote-session' AND
   *  it's the active tab). The session itself stays mounted regardless — this only drives
   *  the terminal refit-on-show (see RemoteTerminal/ChatTerminal `active` prop). */
  active?: boolean
  onBack: () => void
  /** Reports this session's connection state upward. App.tsx keeps it per session so the
   *  Remote & WSL list's status dots reflect what actually happened — an open tab is not
   *  evidence a host is reachable, since the connection may have been refused. */
  onStatusChange?: (status: 'connecting' | 'connected' | 'error') => void
  /** The Containers pane's Shell or Logs: a tab of its own on that container (App.tsx). */
  onOpenContainer?: (container: RemoteContainerTarget, name: string, mode: ContainerTabMode) => void
  /** Moves this server to a window of its own (experimental features, SSH servers). */
  onPopOut?: () => void
  /** This session's terminal starts that CLI on the server instead of staying a bare shell. */
  cli?: RemoteCli
  /** A header CLI button (experimental features): a new tab on this server running it. */
  onOpenCli?: (cli: RemoteCli) => void
  /**
   * Set in a server's own window (server-window/ServerWindow.tsx), with the id main gave its
   * shell. What only the main window may do is left out there: tunnels, bringing a VPN up,
   * sending a saved password or elevating, and a container's own tab.
   */
  windowed?: { terminalId: string }
}

interface RunLogEntry {
  cmd: string
  ts: number
}

const RUNLOG_CAP = 200

const STATUS_LABEL: Record<'connecting' | 'connected' | 'error', MessageKey> = {
  connecting: 'remote.session.status.connecting',
  connected: 'remote.session.status.connected',
  error: 'remote.session.status.error'
}

function runLogKey(targetId: string): string {
  return `remote-runlog-${targetId}`
}

function loadRunLog(targetId: string): RunLogEntry[] {
  try {
    const raw = localStorage.getItem(runLogKey(targetId))
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function saveRunLog(targetId: string, log: RunLogEntry[]): void {
  try {
    localStorage.setItem(runLogKey(targetId), JSON.stringify(log.slice(-RUNLOG_CAP)))
  } catch {
    // storage unavailable or over quota — the run log is a convenience, not load-bearing.
  }
}

// The side pane's width and whether it is folded away, shared by every session and kept
// across runs. Read once per session mount; a drag in one session does not move the others.
const PANE_WIDTH_KEY = 'argos.remoteSession.paneWidth'
const PANE_COLLAPSED_KEY = 'argos.remoteSession.paneCollapsed'
const SHEET_WIDE_KEY = 'argos.remoteSession.sheetWide'
const PANE_DEFAULT = 440
const PANE_MIN = 380
/** The terminal keeps at least this much of the body when the pane is dragged wide. */
const TERMINAL_MIN = 320

const TabSvg = ({ children }: { children: ReactNode }) => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
)
const TabIcon = {
  files: () => <TabSvg><path d="M3 6h6l2 2h10v11H3z" /></TabSvg>,
  history: () => <TabSvg><path d="M12 7v5l3 2" /><circle cx="12" cy="12" r="8.5" /></TabSvg>,
  containers: () => <TabSvg><path d="M12 3l8.5 4.5v9L12 21l-8.5-4.5v-9z" /><path d="M3.5 7.5L12 12l8.5-4.5M12 12v9" /></TabSvg>,
  status: () => <TabSvg><path d="M3 12h4l2.5-6 5 12 2.5-6h4" /></TabSvg>
}

function loadPaneWidth(): number {
  try {
    const n = Number(localStorage.getItem(PANE_WIDTH_KEY))
    return Number.isFinite(n) && n >= PANE_MIN ? n : PANE_DEFAULT
  } catch {
    return PANE_DEFAULT
  }
}

type SessionPanel = 'files' | 'history' | 'containers' | 'status'
const PANEL_KEY = 'argos.remoteSession.panel'

/** The tab the pane was last on. Containers and Status exist for SSH servers only, and
 *  History reads the server when it opens, so a session starts on it only when asked. */
function loadPanel(isSsh: boolean): SessionPanel {
  try {
    const v = localStorage.getItem(PANEL_KEY)
    if (isSsh && (v === 'containers' || v === 'status')) return v
  } catch {
    // storage unavailable: the pane opens on its files.
  }
  return 'files'
}

function loadPaneCollapsed(): boolean {
  try {
    return localStorage.getItem(PANE_COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

function loadSheetWide(): boolean {
  try {
    return localStorage.getItem(SHEET_WIDE_KEY) === '1'
  } catch {
    return false
  }
}

function savePane(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // storage unavailable: the layout just isn't remembered.
  }
}

/** The CLIs a session can open a terminal on, with the host field that says where each is
 *  (REMOTE_CLI_PATH_FIELD in main/ssh-host-pure.ts, which builds the line). */
const REMOTE_CLIS = [
  { cli: 'claude', field: 'claudePath' },
  { cli: 'codex', field: 'codexPath' },
  { cli: 'agy', field: 'agyPath' }
] as const

// Quote a command for a POSIX shell — same escaping ssh.ts's shQuote uses.
function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

// ─── WSL POSIX <-> UNC path mapping (for LocalBrowser, which speaks Windows paths) ──────

function wslUncRoot(distro: string): string {
  return `\\\\wsl.localhost\\${distro}`
}

function wslUncPath(distro: string, posixPath: string): string {
  const clean = posixPath.startsWith('/') ? posixPath : `/${posixPath}`
  return `${wslUncRoot(distro)}${clean.replace(/\//g, '\\')}`
}

function uncToPosixPath(distro: string, uncPath: string): string {
  const root = wslUncRoot(distro)
  if (!uncPath.toLowerCase().startsWith(root.toLowerCase())) return '/'
  const rest = uncPath.slice(root.length).replace(/\\/g, '/')
  return rest.startsWith('/') ? rest : `/${rest}`
}

export default function RemoteSessionView({ target, seq, active, onBack, onStatusChange, onOpenContainer, onPopOut, windowed, cli, onOpenCli }: Props) {
  const t = useT()
  const labs = useLabs()
  const isSsh = target.kind === 'ssh'
  // targetId is per TARGET (the run log is shared by every session on the same box, which
  // is what you want — it's that machine's command history). terminalId is per SESSION.
  const targetId = isSsh ? target.host.id : `wsl_${target.distro}`
  const terminalId = windowed ? windowed.terminalId : isSsh ? `remoteterm_${target.host.id}_${seq}` : `wslterm_${target.distro}_${seq}`

  const [status, setStatus] = useState<'connecting' | 'connected' | 'error'>(
    isSsh ? 'connecting' : 'connected'
  )
  const [statusError, setStatusError] = useState<string | null>(null)
  // The connect stopped on a VPN that is down on the gateway: offers to bring it up.
  const [vpnDown, setVpnDown] = useState<VpnDownInfo | null>(null)
  // With the experimental features off the VPN is not named and not offered: the error reads
  // as a plain failure to connect, with main's reason.
  const shownVpnDown = labs && !windowed ? vpnDown : null
  // Bumped after a retry connects, to start the terminal again (its key).
  const [termEpoch, setTermEpoch] = useState(0)
  const vpnStates = useVpnStates()
  const [cwd, setCwd] = useState(isSsh ? target.host.remotePath || '/' : '/home')
  // The login user's home on the box — what the shell starts in and what its prompt's
  // `~` stands for. A ref: read by the terminal's cwd reports, not rendered.
  const homeRef = useRef<string | null>(null)
  const [pathInput, setPathInput] = useState(cwd)
  const [panel, setPanelState] = useState<SessionPanel>(() => loadPanel(target.kind === 'ssh'))
  const setPanel = (next: SessionPanel) => {
    setPanelState(next)
    savePane(PANEL_KEY, next)
  }
  const [openFile, setOpenFile] = useState<string | null>(null)
  const [remoteHistory, setRemoteHistory] = useState<string[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [runLog, setRunLog] = useState<RunLogEntry[]>(() => loadRunLog(targetId))
  const [quickRun, setQuickRun] = useState('')
  const historyLoadedRef = useRef(false)
  const [paneWidth, setPaneWidth] = useState(loadPaneWidth)
  const [collapsed, setCollapsed] = useState(loadPaneCollapsed)
  const [wideChoice, setWideChoice] = useState(loadSheetWide)
  const toggleWide = () => {
    setWideChoice((v) => {
      savePane(SHEET_WIDE_KEY, v ? '0' : '1')
      return !v
    })
  }
  const bodyRef = useRef<HTMLDivElement>(null)
  const paneWidthRef = useRef(paneWidth)
  paneWidthRef.current = paneWidth

  const toggleCollapsed = () => {
    setCollapsed((v) => {
      savePane(PANE_COLLAPSED_KEY, v ? '0' : '1')
      return !v
    })
  }

  // The widest the pane may be: the terminal keeps TERMINAL_MIN of the body.
  const clampPane = (w: number): number => {
    const body = bodyRef.current
    const max = body ? Math.max(PANE_MIN, body.clientWidth - TERMINAL_MIN) : w
    return Math.round(Math.min(max, Math.max(PANE_MIN, w)))
  }

  // The divider between the pane and the terminal: the PaneSplitter recipe (listeners on
  // window, paneDrag set so the terminal fits once at the end, persisted on mouseup).
  const startPaneDrag = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    const body = bodyRef.current
    if (!body) return
    const left = body.getBoundingClientRect().left
    // Kept here too: a mouseup can arrive before React has re-rendered with the last move.
    let latest = paneWidthRef.current
    const onMove = (ev: MouseEvent) => {
      latest = clampPane(ev.clientX - left)
      setPaneWidth(latest)
    }
    const onUp = () => {
      delete document.body.dataset.paneDrag
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      savePane(PANE_WIDTH_KEY, String(latest))
      window.dispatchEvent(new Event('panedragend'))
    }
    document.body.dataset.paneDrag = '1'
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }, [])

  // Keyboard on the focused divider: arrows move it 16 px, Home/End go to the bounds.
  const nudgePane = (e: React.KeyboardEvent) => {
    const steps: Record<string, number> = { ArrowLeft: -16, ArrowRight: 16, Home: -Infinity, End: Infinity }
    const step = steps[e.key]
    if (step === undefined) return
    e.preventDefault()
    const next = clampPane(Number.isFinite(step) ? paneWidthRef.current + step : step > 0 ? 1e6 : 0)
    setPaneWidth(next)
    savePane(PANE_WIDTH_KEY, String(next))
  }

  // Connect on mount. SSH only — the connection is per-host, cached in main. WSL has
  // nothing to "connect": the terminal (ChatTerminal, wsl.exe) and the file browser
  // (LocalBrowser, over the distro's share) are ready as soon as the distro itself is.
  // It still asks the distro for $HOME, so the browser opens where the shell does
  // instead of on /home with a single folder in it.
  //
  // Note there's deliberately no disconnect in the cleanup: that ssh2 client is shared by
  // every session on the host, so tearing it down here would kill a sibling session's
  // terminal. App.tsx's closeServerSession drops it once the last one is gone.
  // What the terminal's Send password and Elevate can use, asked of main once connected: a
  // password typed at the connect prompt (kept in memory, or just saved) is not in the host
  // list this view was opened with. Flags only, never the secret.
  const [secretFlags, setSecretFlags] = useState<HostSecretFlags | null>(null)
  // The CLIs with a path saved on this server, one header button each. Asked of main each
  // time the tab is shown: `target.host` is the host as it was when the session opened, and
  // a path typed in the form since then should count.
  const [cliHost, setCliHost] = useState<SshHostPublic | null>(null)
  const cliButtons = labs && !windowed && !!onOpenCli && isSsh
  const cliHostId = isSsh ? target.host.id : null
  useEffect(() => {
    if (!cliButtons || !active || !cliHostId) return
    let cancelled = false
    window.electronAPI
      .sshList()
      .then((hosts) => {
        if (!cancelled) setCliHost(hosts.find((h) => h.id === cliHostId) ?? null)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [cliButtons, active, cliHostId])
  const cliSource = cliHost ?? (isSsh ? target.host : null)
  const clis: RemoteCli[] =
    cliButtons && cliSource
      ? REMOTE_CLIS.filter((c) => !!cliSource[c.field]?.trim()).map((c) => c.cli)
      : []
  const refreshSecretFlags = () => {
    if (!isSsh) return
    window.electronAPI
      .sshSecretFlags(target.host.id)
      .then(setSecretFlags)
      .catch(() => undefined)
  }

  useEffect(() => {
    let cancelled = false
    if (!isSsh) {
      setStatus('connected')
      setStatusError(null)
      setCwd('/home')
      window.electronAPI.wslHome(target.distro).then((home) => {
        if (cancelled || !home) return
        homeRef.current = home
        setCwd(home)
      })
      return () => {
        cancelled = true
      }
    }
    const hostId = target.host.id
    setStatus('connecting')
    setStatusError(null)
    setVpnDown(null)
    window.electronAPI.sftpConnect(hostId).then((res) => {
      if (cancelled) return
      setVpnDown(res.vpnDown ?? null)
      if (res.ok) {
        refreshSecretFlags()
        setStatus('connected')
        homeRef.current = res.home ?? null
        // Where the login shell starts, so the two panes agree from the first prompt.
        setCwd(res.home || target.host.remotePath || '/')
      } else {
        setStatus('error')
        setStatusError(res.error || t('remote.session.couldNotConnect'))
      }
    })
    return () => {
      cancelled = true
    }
  }, [isSsh, isSsh ? target.host.id : target.distro])

  useEffect(() => {
    onStatusChange?.(status)
  }, [status])

  useEffect(() => {
    setPathInput(cwd)
  }, [cwd])

  const loadHistory = async () => {
    setHistoryLoading(true)
    try {
      const res = isSsh
        ? await window.electronAPI.sftpHistory(target.host.id)
        : await window.electronAPI.wslHistory(target.distro)
      if (res.ok) setRemoteHistory(res.commands ?? [])
    } catch {
      // History is a convenience: an empty panel beats a spinner that never ends.
    } finally {
      setHistoryLoading(false)
    }
  }

  const openHistoryPanel = () => {
    setPanel('history')
    if (!historyLoadedRef.current) {
      historyLoadedRef.current = true
      loadHistory()
    }
  }

  const sendToTerminal = (cmd: string) => {
    if (isSsh) window.electronAPI.remoteShellWrite(terminalId, `${cmd}\n`)
    else window.electronAPI.terminalWrite(terminalId, `${cmd}\n`)
  }

  const runQuickCommand = () => {
    const cmd = quickRun.trim()
    if (!cmd) return
    const entry: RunLogEntry = { cmd, ts: Date.now() }
    setRunLog((prev) => {
      const next = [...prev, entry].slice(-RUNLOG_CAP)
      saveRunLog(targetId, next)
      return next
    })
    sendToTerminal(cmd)
    setQuickRun('')
  }

  // The shell's prompt reported where it is: the file pane follows a `cd`. One way —
  // browsing the pane never cd's the shell (that is the row's explicit terminal button).
  const followShell = (path: string) => {
    const abs = expandHome(path, homeRef.current)
    if (abs) setCwd(abs.replace(/\/+$/, '') || '/')
  }

  const navigatePath = (raw: string) => {
    const trimmed = raw.trim()
    if (!trimmed.startsWith('/')) return
    setCwd(trimmed.replace(/\/+$/, '') || '/')
  }

  // `vpnUp`: bring the VPN the connect stopped on up first (main does it within the attempt).
  const retryConnect = (vpnUp = false) => {
    if (!isSsh) return
    setStatus('connecting')
    setStatusError(null)
    setVpnDown(null)
    window.electronAPI.sftpConnect(target.host.id, vpnUp ? { vpnUp: true } : undefined).then((res) => {
      setVpnDown(res.vpnDown ?? null)
      if (res.ok) {
        refreshSecretFlags()
        setStatus('connected')
        homeRef.current = res.home ?? null
        setCwd(res.home || target.host.remotePath || '/')
        // The terminal failed with the first connect and never retries by itself: a fresh
        // one rides the connection that just opened.
        setTermEpoch((n) => n + 1)
      } else {
        setStatus('error')
        setStatusError(res.error || t('remote.session.couldNotConnect'))
      }
    })
  }

  // The pane's tabs: a line of their own over whichever panel is open, so a panel's own
  // controls never compete with them for the width.
  const tab = (id: SessionPanel, label: string, icon: JSX.Element, onClick: () => void) => (
    <button type="button" role="tab" aria-selected={panel === id} className={panel === id ? 'on' : ''} onClick={onClick} title={label}>
      {icon}
      <span>{label}</span>
    </button>
  )
  const paneTabs = (
    <div className="remote-session-tabs" role="tablist" aria-label={t('remote.session.panels')}>
      {tab('files', t('remote.session.files'), <TabIcon.files />, () => setPanel('files'))}
      {tab('history', t('remote.session.history'), <TabIcon.history />, openHistoryPanel)}
      {/* SSH only for now: the listing rides the host's ssh2 connection. */}
      {isSsh && tab('containers', t('remote.session.containers'), <TabIcon.containers />, () => setPanel('containers'))}
      {/* With the experiments on, the Status tab is the server sheet. */}
      {isSsh && tab('status', labs ? t('remote.sheet.tab') : t('remote.session.status'), <TabIcon.status />, () => setPanel('status'))}
    </div>
  )

  // The folder the browser is on, typed: in the browser's bar, between Up and Refresh.
  const pathField = (
    <input
      className="text-input mono remote-session-path"
      value={pathInput}
      aria-label={t('remote.session.folder')}
      onChange={(e) => setPathInput(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') navigatePath(pathInput)
        if (e.key === 'Escape') setPathInput(cwd)
      }}
      onBlur={() => setPathInput(cwd)}
      spellCheck={false}
    />
  )

  // The server sheet over the whole body (experimental), in the main window, once the session
  // is connected. One that is still connecting or that failed shows as usual: what it asks and
  // its error with the retry live in the pane and the shell.
  const canWide = labs && isSsh && !windowed
  const sheetWide = canWide && wideChoice && status === 'connected'

  return (
    <div className="view remote-session-view">
      <div className="remote-session-header">
        {/* A server's own window has no list to go back to: closing it is the way out. */}
        {!windowed && (
          <button type="button" className="remote-session-back" onClick={onBack} title={t('remote.session.back')} aria-label={t('remote.session.back')}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M15 6l-6 6 6 6" />
            </svg>
          </button>
        )}
        <div className="remote-session-title">
          <span className={`remote-session-dot ${status}`} title={status === 'error' ? statusError || t('remote.session.couldNotConnect') : t(STATUS_LABEL[status])} />
          <span className="remote-session-name">{isSsh ? target.host.name : target.distro}</span>
          {isSsh && target.host.production && <span className="prod-pill" title={t('remote.prod.title')}>{t('remote.prod.pill')}</span>}
          <span className="remote-session-target">
            {isSsh ? `${target.host.username}@${target.host.host}` : `wsl -d ${target.distro}`}
            {isSsh && target.host.jumpHostName && (
              <span title={t('remote.viaTitle', { name: target.host.jumpHostName })}> {t('remote.via', { name: target.host.jumpHostName })}</span>
            )}
            {labs && isSsh && target.host.jumpHostName && target.host.vpnName && target.host.jumpViaId && target.host.vpnViaId && (
              <span title={t('remote.vpn.rowTitle', { name: target.host.vpnName })}>
                {' · '}
                <VpnDot ev={vpnStates[vpnKey(target.host.jumpViaId, target.host.vpnViaId)]} />
                {t('remote.vpn.rowSuffix', { name: target.host.vpnName })}
              </span>
            )}
          </span>
        </div>
        <span className="remote-session-spacer" />
        {clis.map((c) => (
          <button
            key={c}
            type="button"
            className="btn-ghost small remote-session-cli"
            onClick={() => onOpenCli?.(c)}
            disabled={status !== 'connected'}
            title={t('remote.session.openCli', { command: c })}
            aria-label={t('remote.session.openCli', { command: c })}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 17l6-5-6-5" />
              <path d="M12 19h8" />
            </svg>
            {c}
          </button>
        ))}
        {isSsh && !windowed && <PortForwardsButton hostId={target.host.id} connected={status === 'connected'} />}
        {labs && isSsh && !windowed && onPopOut && (
          <button
            type="button"
            className="remote-session-pane-toggle"
            onClick={onPopOut}
            title={t('remote.session.openWindow')}
            aria-label={t('remote.session.openWindow')}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M14 4h6v6" />
              <path d="M20 4l-8 8" />
              <path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />
            </svg>
          </button>
        )}
        {canWide && (
          <button
            type="button"
            className={`remote-session-pane-toggle${sheetWide ? ' on' : ''}`}
            onClick={toggleWide}
            title={wideChoice ? t('remote.session.sheetNarrow') : t('remote.session.sheetWide')}
            aria-label={t('remote.session.sheetWide')}
            aria-pressed={wideChoice}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <path d="M7 9h4M7 13h4M14 9h3M14 13h3M14 16h3" />
            </svg>
          </button>
        )}
        <button
          type="button"
          className={`remote-session-pane-toggle${collapsed ? '' : ' on'}`}
          onClick={toggleCollapsed}
          title={collapsed ? t('remote.session.showPanel') : t('remote.session.hidePanel')}
          aria-label={collapsed ? t('remote.session.showPanel') : t('remote.session.hidePanel')}
          aria-pressed={!collapsed}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M9 4v16" />
          </svg>
        </button>
      </div>

      <div className={`remote-session-body${sheetWide ? ' sheet-wide' : ''}`} ref={bodyRef}>
        {/* Over the pane and the shell, which stay laid out underneath (hidden and inert, not
            removed): the shell keeps its size and goes on running. */}
        {sheetWide && isSsh && (
          <div className="remote-session-sheet">
            <ServerSheet host={target.host} ready={status === 'connected'} wide />
          </div>
        )}
        {/* Folded away by hiding, not unmounting: the listing, the containers and the
            folder the shell is on all survive a hide and show. */}
        <div className="remote-session-left" style={{ width: paneWidth, display: collapsed ? 'none' : undefined }} inert={sheetWide}>
          {paneTabs}
          {/* The connection's failure lives in the pane it is about. The terminal rides the
              same SSH connection as the file browser (sftp.ts getRemoteClient), so when this
              fails neither has anything to show. */}
          {status === 'error' && (
            <div className="block err remote-session-error" role="alert">
              <div className="remote-session-error-head">
                <span className="remote-session-error-title">
                  {shownVpnDown ? t('remote.vpn.downTitle', { name: shownVpnDown.vpnName, gateway: shownVpnDown.gatewayName }) : t('remote.session.couldNotConnect')}
                </span>
                {statusError && !shownVpnDown && <span className="remote-session-error-why">{statusError}</span>}
              </div>
              <span className="remote-session-error-text">
                {t('remote.session.noShell')}
              </span>
              <div className="remote-session-error-actions">
                {shownVpnDown && (
                  <button type="button" className="btn-primary small" onClick={() => retryConnect(true)}>
                    {t('remote.vpn.bringUpRetry')}
                  </button>
                )}
                <button type="button" className="btn-ghost small" onClick={() => retryConnect()}>
                  {t('common.retry')}
                </button>
              </div>
            </div>
          )}
          {panel === 'containers' && isSsh ? (
            <ContainersPanel
              source={{ kind: 'host', hostId: target.host.id }}
              serverName={target.host.name}
              production={target.host.production === true}
              ready={status === 'connected'}
              pane
              onOpen={onOpenContainer ? (c, name, mode) => onOpenContainer(c, name, mode) : undefined}
            />
          ) : panel === 'status' && isSsh ? (
            labs ? (
              // Wide, the sheet is over the body: not a second one reading underneath.
              sheetWide ? null : <ServerSheet host={target.host} ready={status === 'connected'} />
            ) : (
              <StatusPanel hostId={target.host.id} ready={status === 'connected'} />
            )
          ) : panel === 'files' ? (
            isSsh ? (
              <SftpBrowser
                hostId={target.host.id}
                cwd={cwd}
                pathSlot={pathField}
                onNavigate={setCwd}
                onOpenFile={(entry) => setOpenFile(entry.path)}
                onCdTerminal={(dir) => sendToTerminal(`cd ${shQuote(dir)}`)}
              />
            ) : (
              <LocalBrowser
                dir={wslUncPath(target.distro, cwd)}
                pathSlot={pathField}
                onNavigate={(dir) => setCwd(uncToPosixPath(target.distro, dir))}
                onOpenFile={(entry) => setOpenFile(entry.path)}
                onCdTerminal={(dir) => sendToTerminal(`cd ${shQuote(uncToPosixPath(target.distro, dir))}`)}
              />
            )
          ) : (
            <div className="remote-history-panel">
              <div className="remote-history-quickrun">
                <input
                  className="text-input mono"
                  placeholder={t('remote.session.runPlaceholder')}
                  aria-label={t('remote.session.runAria')}
                  value={quickRun}
                  onChange={(e) => setQuickRun(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && runQuickCommand()}
                />
                <button type="button" className="btn-primary small" onClick={runQuickCommand} disabled={!quickRun.trim()}>{t('remote.session.run')}</button>
              </div>

              <div className="eyebrow remote-history-eyebrow">
                {t('remote.session.remoteHistory')}
                {historyLoading && <span className="remote-history-loading">{t('remote.session.loading')}</span>}
              </div>
              <div className="remote-history-list">
                {remoteHistory.length === 0 && !historyLoading && (
                  <p className="remote-history-empty">{t('remote.session.noHistory')}</p>
                )}
                {[...remoteHistory].reverse().map((cmd, i) => (
                  <button type="button" key={`${i}-${cmd}`} className="remote-history-item" onClick={() => sendToTerminal(cmd)} title={t('remote.session.sendToTerminal')}>
                    {cmd}
                  </button>
                ))}
              </div>

              {/* Only what was typed in the quick-run box, kept in this browser's
                  localStorage. It is not a record of what ran on the host. */}
              <div className="eyebrow remote-history-eyebrow">{t('remote.session.typedHere')}</div>
              <div className="remote-history-list">
                {runLog.length === 0 && <p className="remote-history-empty">{t('remote.session.nothingTyped')}</p>}
                {[...runLog].reverse().map((entry) => (
                  <button type="button" key={entry.ts} className="remote-history-item" onClick={() => sendToTerminal(entry.cmd)} title={t('remote.session.sendToTerminal')}>
                    {entry.cmd}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {!collapsed && (
          <div
            className="remote-session-divider"
            role="separator"
            aria-orientation="vertical"
            aria-label={t('remote.session.resizePanel')}
            aria-valuenow={paneWidth}
            tabIndex={0}
            onMouseDown={startPaneDrag}
            onKeyDown={nudgePane}
            onDoubleClick={() => {
              setPaneWidth(PANE_DEFAULT)
              savePane(PANE_WIDTH_KEY, String(PANE_DEFAULT))
            }}
            title={t('remote.session.resizePanel')}
          />
        )}

        {/* A CLI tab gets no Send password or Elevate: they would type into the CLI. */}
        {/* No close button on the terminal: the session's tab is what closes it, and a
            "close" that only went back to the targets list read as if it had. */}
        <div className="remote-session-right" inert={sheetWide}>
          {isSsh ? (
            <RemoteTerminal key={termEpoch} terminalId={terminalId} hostId={target.host.id} cli={cli} active={active} closable={false} onCwdChange={followShell} secrets={windowed || cli ? null : secretFlags ? { ...target.host, ...secretFlags } : target.host} />
          ) : (
            <ChatTerminal
              terminalId={terminalId}
              wslDistro={target.distro}
              provider="claude"
              autoLaunchCli={false}
              active={active}
              closable={false}
              onCwdChange={followShell}
            />
          )}
        </div>
      </div>

      {openFile && isSsh && (
        <FileEditor
          filePath={openFile}
          onClose={() => setOpenFile(null)}
          read={(p) => window.electronAPI.sftpRead(target.host.id, p)}
          write={(p, content) => window.electronAPI.sftpWrite(target.host.id, p, content)}
          onDownload={() => window.electronAPI.sftpDownload(target.host.id, openFile)}
        />
      )}
      {openFile && !isSsh && (
        <FileEditor
          filePath={openFile}
          onClose={() => setOpenFile(null)}
          read={readLocalFile}
          write={writeLocalFile}
        />
      )}
    </div>
  )
}
