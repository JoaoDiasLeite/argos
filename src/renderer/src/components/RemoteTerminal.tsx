import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import '@xterm/xterm/css/xterm.css'
import { TERMINAL_THEME } from './terminal-theme'
import TerminalContextMenu, { terminalMenuItems } from './TerminalContextMenu'
import { registerOsc52Copy } from '../lib/osc52'
import { registerCwdReports } from '../lib/terminal-cwd'
import { registerTerminalLinks } from '../lib/terminal-links'
import { useT } from '../i18n'
import { useLabs } from '../hooks/useLabs'
import { useScreenReaderMode } from '../hooks/useScreenReader'
import { prefillToType } from '../lib/terminal-prefill-pure'
import type { ContainerLogsOptions, RemoteCli, RemoteContainerTarget, RemoteShellSecretHintEvent, SshHostPublic } from '../types'
import './ChatTerminal.css'

/** Only flags: the renderer never holds a host's secrets. */
type SecretFlags = Pick<SshHostPublic, 'hasPassword' | 'hasPassphrase' | 'hasElevation' | 'elevateCommand'>

interface Props {
  /** Stable id for this shell channel (e.g. `remoteterm_<hostId>`). */
  terminalId: string
  /** The SSH host id to connect to — the interactive shell rides the SAME ssh2 connection
   *  SFTP already has open for this host (see remote-shell.ts / sftp.ts getRemoteClient).
   *  Null for a container on this computer, which runs on a local pty (needs `container`). */
  hostId: string | null
  /** True while this terminal's pane is the one visible. The session (and this component)
   *  stays mounted in the background regardless — a `display: none` pane has zero size, so
   *  a re-fit is needed when it becomes visible again or xterm renders stale/blank. */
  active?: boolean
  /** Hidden when the host owns this pane outright (a remote session's terminal column):
   *  the session's tab is what closes it, so a close here would only mislead. */
  closable?: boolean
  onClose?: () => void
  /** The shell's working directory, as its prompt reports it (lib/terminal-cwd.ts) — the
   *  path may still start with `~`. Lets the file pane beside it follow a `cd`. */
  onCwdChange?: (path: string) => void
  /** A container tab: the channel runs that container's shell instead of the login shell. */
  container?: RemoteContainerTarget
  /** With `container`: a logs tab, which runs `<runtime> logs` with these options instead of
   *  a shell. Changing them restarts the stream. Fixed as logs-or-not for the tab's life. */
  logs?: ContainerLogsOptions
  /** A CLI tab (experimental features): main starts that CLI in the login shell, from the
   *  path saved on the host. Fixed for the tab's life; a Restart starts it again. */
  cli?: RemoteCli
  /** Bumped by the owner to re-run the channel (a logs tab's Restart in its header). */
  restartSignal?: number
  /** The host's saved-secret flags, for the "Send password" and "Elevate" actions. Main
   *  picks and types the secret itself; these only decide which buttons show. */
  secrets?: SecretFlags | null
  /** A command to put on the shell's line once the shell first paints (a login banner may
   *  come before the prompt; the shell then reads it as typeahead), never followed by
   *  Enter: the operator reviews it and sends it. Typed once per mount, never again on a
   *  Restart or Reconnect, and not at all when the shell sits at a password prompt or the
   *  text holds a control character. The caller has checked it already; this is the
   *  second look. */
  prefill?: string
}

/**
 * The Remote Session ("Connect") view's SSH terminal — an ssh2 interactive shell channel,
 * not a node-pty process. Copied down from ChatTerminal.tsx (xterm setup, copy-on-select,
 * Ctrl/Cmd-C, right-click copy/paste + menu, font-size controls, resize/fit,
 * reveal-on-content gate) — keep the clipboard/theme bits in step with it — but with all
 * provider/resume/CLI-launch logic stripped: the remote login shell IS the whole point —
 * nothing is ever sent to it on our behalf. The one thing it may type is `prefill`, an
 * intervention's command put on the line for the operator to send.
 */

// The palette (and the reason it's fixed rather than themed) lives in terminal-theme.ts,
// shared with ChatTerminal so the two can't drift.

const FONT_SIZE_KEY = 'chatterm-font-size'
const MIN_FONT_SIZE = 10
const MAX_FONT_SIZE = 22

// Backstop so the loader can never get stuck hiding a perfectly usable terminal.
const STARTING_BACKSTOP_MS = 8000
const REVEAL_PAINT_GRACE_MS = 120

// `--tail all` (or 2000 long wrapped lines) needs far more than a shell's scrollback.
const SHELL_SCROLLBACK = 5000
const LOGS_SCROLLBACK = 50000

function hasVisibleContent(term: Terminal): boolean {
  const buf = term.buffer.active
  for (let i = 0; i < term.rows; i++) {
    const line = buf.getLine(buf.viewportY + i)
    if (line && line.translateToString(true).trim().length > 0) return true
  }
  return false
}

function loadFontSize(): number {
  const saved = Number(localStorage.getItem(FONT_SIZE_KEY))
  return saved >= MIN_FONT_SIZE && saved <= MAX_FONT_SIZE ? saved : 13
}

export default function RemoteTerminal({
  terminalId,
  hostId,
  active,
  closable = true,
  onClose,
  onCwdChange,
  container,
  logs,
  restartSignal = 0,
  secrets,
  prefill,
  cli
}: Props) {
  const t = useT()
  const labs = useLabs()
  // Read from the one-shot setup effect, which cannot close over a prop.
  const onCwdRef = useRef(onCwdChange)
  onCwdRef.current = onCwdChange
  // The shell effect writes translated notes into the terminal; it must not re-run (and
  // reconnect) when the language changes, so it reads the translator through a ref.
  const tRef = useRef(t)
  tRef.current = t
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  // xterm's screen-reader mode, which costs speed, so it follows the preference and the
  // system's signal (hooks/useScreenReader) instead of being always on.
  const screenReader = useScreenReaderMode()
  const screenReaderRef = useRef(screenReader)
  screenReaderRef.current = screenReader
  useEffect(() => {
    if (termRef.current) termRef.current.options.screenReaderMode = screenReader
  }, [screenReader])
  const fitRef = useRef<FitAddon | null>(null)
  const idRef = useRef(terminalId)
  // Fixed for the tab's life; read by the create effect without making it a dependency.
  const containerRef = useRef(container)
  const cliRef = useRef(cli)
  // A logs tab or not, fixed at mount (the scrollback and the Ctrl+F binding depend on it).
  const isLogsRef = useRef(logs !== undefined)
  const isLogs = isLogsRef.current
  // The current options, read by the create effect; logsKey is what makes it re-run.
  const logsRef = useRef(logs)
  logsRef.current = logs
  const logsKey = logs ? `${logs.follow}|${logs.tail}|${logs.timestamps}` : ''
  const searchRef = useRef<SearchAddon | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const searchOpenRef = useRef(false)
  searchOpenRef.current = searchOpen
  const [searchQuery, setSearchQuery] = useState('')
  const [searchMiss, setSearchMiss] = useState(false)
  // The key handler is set up once; it opens the search through this.
  const openSearchRef = useRef<() => void>(() => {})
  openSearchRef.current = () => {
    setSearchOpen(true)
    // Already open: just put the caret back in the box, with its text selected.
    requestAnimationFrame(() => {
      searchInputRef.current?.focus()
      searchInputRef.current?.select()
    })
  }
  const [exited, setExited] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [fontSize, setFontSize] = useState(loadFontSize)
  const [starting, setStarting] = useState(true)
  // Where the Shift+right-click menu is open, in viewport coords; null when closed.
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null)
  const awaitingRevealRef = useRef(false)
  const quietTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // Main's hint that the shell sits at a password prompt: it only lights the key button up.
  const [secretHint, setSecretHint] = useState<RemoteShellSecretHintEvent['kind']>(null)
  // The "send anyway?" confirmation after a no-prompt answer, or a short note on a refusal.
  const [secretPanel, setSecretPanel] = useState<'confirm' | { note: string } | null>(null)
  // Read by the shell effect, which must not re-run (and reconnect) for either.
  const secretHintRef = useRef(secretHint)
  secretHintRef.current = secretHint
  const prefillRef = useRef(prefill)
  prefillRef.current = prefill
  // Set once the prefill was typed, or its moment passed: a Restart never types it again.
  const prefillDoneRef = useRef(false)

  // Create the xterm instance once for this component's lifetime.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const term = new Terminal({
      cursorBlink: true,
      screenReaderMode: screenReaderRef.current,
      fontFamily: 'Menlo, Consolas, "Cascadia Code", "DejaVu Sans Mono", monospace',
      fontSize: loadFontSize(),
      scrollback: isLogsRef.current ? LOGS_SCROLLBACK : SHELL_SCROLLBACK,
      theme: TERMINAL_THEME
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    const search = new SearchAddon()
    term.loadAddon(search)
    searchRef.current = search
    term.open(host)
    term.onData((d) => window.electronAPI.remoteShellWrite(idRef.current, d))

    // A CLI with no local clipboard of its own (Claude Code in a WSL distro without
    // Windows interop, or anything over SSH) asks the terminal to copy for it. See
    // lib/osc52.ts. This shell is always on a remote host, so it never writes the clipboard.
    registerOsc52Copy(term, 'ssh')
    registerCwdReports(term, (p) => onCwdRef.current?.(p))
    registerTerminalLinks(term)

    // Copy-on-select (like most native terminals), plus explicit Ctrl/Cmd+C when there's a
    // selection — xterm only forwards raw keystrokes as shell input by default.
    //
    // Ctrl/Cmd+V IS handled below — see the long note in ChatTerminal.tsx. Short version:
    // xterm's native paste ignores this handler's return value, so reading the clipboard
    // here as well pasted twice; but the application menu omits the Edit roles, so
    // Chromium's paste event never fires and leaving it to xterm pasted nothing. The
    // branch below calls preventDefault, which makes it the single path either way.
    term.onSelectionChange(() => {
      // A search selects each match it finds: that is not the user copying.
      if (searchOpenRef.current) return
      const sel = term.getSelection()
      if (sel) navigator.clipboard.writeText(sel).catch(() => {})
    })
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key.toLowerCase() === 'c' && term.hasSelection()) {
        navigator.clipboard.writeText(term.getSelection()).catch(() => {})
        return false
      }
      // Ctrl/Cmd+V — see the long note in ChatTerminal.tsx for why this reads the
      // clipboard itself and calls preventDefault: xterm's native paste comes from
      // Chromium's paste event, which does not fire in this app, and returning false
      // alone does not stop it when it does.
      if (mod && e.key.toLowerCase() === 'v') {
        e.preventDefault()
        window.electronAPI.clipboardRead().then((res) => {
          // Text only. An image would have to be written on this machine while the
          // shell looks for it on another — refused, see clipboard:image-to-file.
          if (res.text) term.paste(res.text)
        })
        return false
      }
      // Ctrl/Cmd+F: find, in a logs tab only. A shell keeps the key (less and vim page
      // forward with it, readline moves the cursor); it has the bar's find button instead.
      if (isLogsRef.current && mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        openSearchRef.current()
        return false
      }

      return true
    })

    // Right-click behaves like a terminal, not like a browser: plain right-click is
    // copy-if-selection / paste-otherwise (the PuTTY/Windows Terminal reflex), and Shift
    // opens the explicit menu for anyone who wants the actions spelled out. Paste goes
    // through term.paste so it takes the exact same single, bracketed-paste-aware code path
    // as Ctrl+V.
    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault()
      // preventDefault above is the whole signal: the app's own right-click menu
      // (TextContextMenu) steps aside for any event already handled, so this stays
      // the only answer to the gesture.
      if (e.shiftKey) {
        setMenuPos({ x: e.clientX, y: e.clientY })
        return
      }
      if (term.hasSelection()) {
        navigator.clipboard.writeText(term.getSelection()).catch(() => {})
        return
      }
      // Read through the main process rather than navigator.clipboard: that one
      // needs a read permission this app has no way to grant, so it failed silently
      // here for exactly as long as nobody tried right-clicking to paste.
      window.electronAPI.clipboardRead().then((res) => {
        if (res.text) {
          term.paste(res.text)
          return
        }
        // Nothing to do for an image here. The file would be written on this machine
        // while the shell looks for it on another, so the main process refuses a
        // remote target outright rather than typing a path that points at nothing.
        // See clipboard:image-to-file.
      })
    }
    /**
     * Keep a right-click away from the CLI.
     *
     * The CLIs turn on mouse tracking, so xterm forwards every button press to the pty
     * as an escape sequence — visible in a trace as `\x1b[<2;x;yM`. Claude Code answers
     * a right-click by pasting the clipboard itself. Together with our own paste below,
     * that is two pastes per click, and it was invisible in every reading of our code
     * because our half is provably correct: one event, one write.
     *
     * It only showed on Windows because a WSL distro with `appendWindowsPath = false`
     * leaves the CLI unable to reach the Windows clipboard at all — its paste failed
     * silently there and only ours landed, which read as "WSL works".
     *
     * Captured on the host, so it never reaches xterm's own listeners. The `contextmenu`
     * event still fires on the way up, so the terminal's own copy/paste behaviour is
     * untouched — that one is deliberately ours to answer.
     */
    const swallowRightButton = (e: MouseEvent) => {
      if (e.button === 2) e.stopPropagation()
    }
    host.addEventListener('mousedown', swallowRightButton, true)
    host.addEventListener('mouseup', swallowRightButton, true)

    host.addEventListener('contextmenu', onContextMenu)

    termRef.current = term
    fitRef.current = fit

    const doFit = () => {
      // A hidden pane has no size, and the fit addon measures computed style rather than
      // the box, so fitting it shrank the shell to a handful of rows and grew it back on
      // return — a resize round trip that cost the scrollback (see ChatTerminal's doFit).
      // Left alone; the `active` effect refits once the pane is shown.
      if (host.clientWidth === 0 || host.clientHeight === 0) return
      try {
        fit.fit()
        if (idRef.current) window.electronAPI.remoteShellResize(idRef.current, term.cols, term.rows)
      } catch {
        // container mid-layout — ignore
      }
    }
    // Debounced, and skipped while a divider is dragged (the session's pane handle sets
    // paneDrag, as PaneSplitter does): every fit sends a window change over SSH, and a drag
    // would send one per frame. The drag gets one fit when it ends (panedragend).
    let resizeTimer: ReturnType<typeof setTimeout> | null = null
    const ro = new ResizeObserver(() => {
      if (document.body.dataset.paneDrag === '1') return
      if (resizeTimer) clearTimeout(resizeTimer)
      resizeTimer = setTimeout(doFit, 70)
    })
    ro.observe(host)
    requestAnimationFrame(() => requestAnimationFrame(doFit))
    window.addEventListener('panedragend', doFit)

    return () => {
      ro.disconnect()
      if (resizeTimer) clearTimeout(resizeTimer)
      window.removeEventListener('panedragend', doFit)
      host.removeEventListener('contextmenu', onContextMenu)
      host.removeEventListener('mousedown', swallowRightButton, true)
      host.removeEventListener('mouseup', swallowRightButton, true)
      term.dispose()
      termRef.current = null
      fitRef.current = null
      searchRef.current = null
    }
  }, [])

  // Push font-size changes onto the live terminal and re-fit/resize the shell.
  useEffect(() => {
    localStorage.setItem(FONT_SIZE_KEY, String(fontSize))
    const term = termRef.current
    const fit = fitRef.current
    if (!term || !fit) return
    term.options.fontSize = fontSize
    try {
      fit.fit()
      if (idRef.current) window.electronAPI.remoteShellResize(idRef.current, term.cols, term.rows)
    } catch {
      // ignore
    }
  }, [fontSize])

  // Re-fit when this pane goes from hidden to visible. A `display: none` pane has zero size,
  // so a background session's terminal is stale/zero-sized until it's shown again — the
  // ResizeObserver above doesn't fire for a display toggle (the element never actually
  // resizes while hidden), so this explicit refit on `active` flipping true is the trigger.
  useEffect(() => {
    if (!active) return
    const term = termRef.current
    const fit = fitRef.current
    if (!term || !fit) return
    try {
      fit.fit()
      if (idRef.current) window.electronAPI.remoteShellResize(idRef.current, term.cols, term.rows)
    } catch {
      // container mid-layout — ignore, the ResizeObserver will catch up
    }
  }, [active])

  // (Re)open the shell channel when the id/host changes or an explicit restart happens.
  useEffect(() => {
    const term = termRef.current
    const fit = fitRef.current
    if (!term || !fit) return

    idRef.current = terminalId
    setExited(false)
    setStarting(true)
    setSecretHint(null)
    setSecretPanel(null)
    term.reset()

    let cols = term.cols
    let rows = term.rows
    try {
      fit.fit()
      cols = term.cols
      rows = term.rows
    } catch {
      // ignore
    }

    const backstopTimer = setTimeout(() => {
      reveal()
      typePrefill(true)
    }, STARTING_BACKSTOP_MS)

    function reveal(): void {
      setStarting(false)
      clearTimeout(backstopTimer)
      clearTimeout(quietTimerRef.current)
      awaitingRevealRef.current = false
      term?.focus()
    }

    // The prefill goes on the line once the shell has painted something, never with Enter
    // (lib/terminal-prefill-pure.ts decides). Its one chance is this first reveal: skipped,
    // the operator copies the command from the card.
    function typePrefill(byBackstop: boolean): void {
      const text = prefillToType(prefillRef.current, {
        done: prefillDoneRef.current,
        byBackstop,
        atSecretPrompt: !!secretHintRef.current
      })
      prefillDoneRef.current = true
      if (text !== null) window.electronAPI.remoteShellWrite(terminalId, text)
    }

    const offData = window.electronAPI.onRemoteShellData((e) => {
      if (e.id !== terminalId) return
      // Checked once xterm has parsed the chunk: write() is async, so checking straight
      // after it missed a prompt that came in one piece (a container's `exec` shell) and
      // left the loader up until the backstop.
      term.write(e.data, () => {
        if (awaitingRevealRef.current && hasVisibleContent(term)) {
          awaitingRevealRef.current = false
          clearTimeout(quietTimerRef.current)
          quietTimerRef.current = setTimeout(() => {
            reveal()
            typePrefill(false)
          }, REVEAL_PAINT_GRACE_MS)
        }
      })
    })
    const offExit = window.electronAPI.onRemoteShellExit((e) => {
      if (e.id !== terminalId) return
      setSecretHint(null)
      setSecretPanel(null)
      // `logs` without -f (or of a stopped container) prints what there is and returns: the
      // end of the output, not a failure. A quiet line, and the output stays readable.
      if (isLogsRef.current && !e.code) {
        setStarting(false)
        term.write(`\r\n\x1b[2m[${tRef.current('remote.logs.end')}]\x1b[0m\r\n`)
        return
      }
      setExited(true)
      term.write(
        `\r\n\x1b[2m[${e.code ? tRef.current('remote.terminal.closedCode', { code: e.code }) : tRef.current('remote.terminal.closed')}]\x1b[0m\r\n`
      )
    })

    const offHint = window.electronAPI.onRemoteShellSecretHint((e) => {
      if (e.id !== terminalId) return
      secretHintRef.current = e.kind
      setSecretHint(e.kind)
    })

    // Set by the cleanup: a create still connecting when the effect tears down is killed in
    // main and resolves as a failure — that's not an error to paint into the terminal.
    let disposed = false
    window.electronAPI.remoteShellCreate(terminalId, hostId, cols, rows, containerRef.current, logsRef.current, cliRef.current).then((res) => {
      if (disposed) return
      if (!res.ok) {
        term.write(
          `\r\n\x1b[31m${res.error ? tRef.current('remote.terminal.startFailedWhy', { error: res.error }) : tRef.current('remote.terminal.startFailed')}\x1b[0m\r\n`
        )
        setStarting(false)
        return
      }
      // A logs stream may have nothing to print yet (an empty or quiet container): there is
      // no prompt to wait for, so the loader lifts straight away.
      if (isLogsRef.current) {
        reveal()
        return
      }
      // The PTY is up but nothing gets typed into it — just arm the reveal gate so the
      // loader lifts once the remote shell paints its own prompt.
      awaitingRevealRef.current = true
    })

    return () => {
      disposed = true
      clearTimeout(backstopTimer)
      clearTimeout(quietTimerRef.current)
      awaitingRevealRef.current = false
      offData()
      offExit()
      offHint()
      window.electronAPI.remoteShellKill(terminalId)
    }
  }, [terminalId, hostId, reloadKey, logsKey, restartSignal])

  // Find in the terminal (@xterm/addon-search). Each match is selected and scrolled into
  // view; copy-on-select stays off while the box is open.
  const find = (query: string, backwards: boolean): void => {
    const search = searchRef.current
    if (!search || !query) {
      setSearchMiss(false)
      return
    }
    const found = backwards ? search.findPrevious(query) : search.findNext(query, { incremental: false })
    setSearchMiss(!found)
  }
  const closeSearch = (): void => {
    setSearchOpen(false)
    setSearchMiss(false)
    termRef.current?.clearSelection()
    termRef.current?.focus()
  }

  // A refusal note clears itself; the confirmation waits for an answer.
  useEffect(() => {
    if (!secretPanel || secretPanel === 'confirm') return
    const timer = setTimeout(() => setSecretPanel(null), 4000)
    return () => clearTimeout(timer)
  }, [secretPanel])

  // Local container ptys have no host, so no secret to send.
  // Both are experimental features: hidden with them off (main refuses them too).
  const canSendSecret = labs && hostId !== null && !!secrets && (secrets.hasPassword || secrets.hasPassphrase || secrets.hasElevation)
  const canElevate = labs && hostId !== null && !!secrets?.hasElevation
  // Shown as main will type it (elevateCommandFor falls back to the same default).
  const elevateCommand = secrets?.elevateCommand ?? 'sudo -i'

  const secretNote = (reason: string): string =>
    reason === 'no-secret'
      ? t('remote.terminal.secretNone')
      : reason === 'rate-limited'
        ? t('remote.terminal.secretRateLimited')
        : t('remote.terminal.secretFailed')

  // Main checks the prompt and picks the secret; a no-prompt answer asks before a forced send
  // (which goes without Enter). Nothing is ever sent without this click.
  const sendSecret = async (force: boolean): Promise<void> => {
    setSecretPanel(null)
    const res = await window.electronAPI.remoteShellSendSecret(terminalId, force ? { force: true } : undefined)
    if (!res.ok && res.reason === 'no-prompt' && !force) {
      setSecretPanel('confirm')
      return
    }
    if (res.ok) setSecretHint(null)
    else setSecretPanel({ note: secretNote(res.reason) })
    termRef.current?.focus()
  }

  const elevate = async (): Promise<void> => {
    setSecretPanel(null)
    const res = await window.electronAPI.remoteShellElevate(terminalId)
    if (!res.ok) setSecretPanel({ note: secretNote(res.reason) })
    termRef.current?.focus()
  }

  return (
    <div className="chat-terminal">
      <div className="chat-terminal-bar">
        <span className="chat-terminal-label">{cli ? `${t('remote.terminal.label')} · ${cli}` : t('remote.terminal.label')}</span>
        <div className="chat-terminal-actions">
          {canElevate && (
            <button
              className="btn-ghost small"
              onClick={() => void elevate()}
              // At a password prompt the command would be typed in as a wrong password.
              disabled={exited || !!secretHint}
              title={t('remote.terminal.elevateTitle', { command: elevateCommand })}
            >
              {t('remote.terminal.elevate', { command: elevateCommand })}
            </button>
          )}
          {canSendSecret && (
            <button
              className={`chat-terminal-btn${secretHint ? ' is-prompting' : ''}`}
              onClick={() => void sendSecret(false)}
              disabled={exited}
              title={secretHint ? t('remote.terminal.sendSecretPrompt') : t('remote.terminal.sendSecret')}
              aria-label={t('remote.terminal.sendSecret')}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="7.5" cy="15.5" r="5.5" />
                <path d="m21 2-9.6 9.6" />
                <path d="m15.5 7.5 3 3L22 7l-3-3" />
              </svg>
            </button>
          )}
          <div className="chat-terminal-fontsize">
            <button
              className="chat-terminal-btn"
              onClick={() => setFontSize((s) => Math.max(MIN_FONT_SIZE, s - 1))}
              title={t('remote.terminal.smaller')}
              aria-label={t('remote.terminal.smaller')}
              disabled={fontSize <= MIN_FONT_SIZE}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </button>
            <span className="chat-terminal-fontsize-value">{fontSize}</span>
            <button
              className="chat-terminal-btn"
              onClick={() => setFontSize((s) => Math.min(MAX_FONT_SIZE, s + 1))}
              title={t('remote.terminal.larger')}
              aria-label={t('remote.terminal.larger')}
              disabled={fontSize >= MAX_FONT_SIZE}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </button>
          </div>
          <button
            className={`chat-terminal-btn${searchOpen ? ' is-on' : ''}`}
            onClick={() => (searchOpen ? closeSearch() : openSearchRef.current())}
            title={isLogs ? `${t('remote.terminal.findTitle')} (Ctrl+F)` : t('remote.terminal.findTitle')}
            aria-label={t('remote.terminal.findTitle')}
            aria-pressed={searchOpen}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
          </button>
          {/* A logs tab restarts from its header, with its options. */}
          {!isLogs && (
            <button
              className="btn-ghost small"
              onClick={() => {
                window.electronAPI.remoteShellKill(terminalId)
                setReloadKey((k) => k + 1)
              }}
              title={t('remote.terminal.restartTitle')}
            >
              {t('remote.terminal.restart')}
            </button>
          )}
          {closable && (
            <button className="chat-terminal-btn" onClick={onClose} title={t('remote.terminal.close')} aria-label={t('remote.terminal.close')}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          )}
        </div>
      </div>
      <div className="chat-terminal-host-wrap">
        <div ref={hostRef} className="chat-terminal-host" />
        {searchOpen && (
          <div className="chat-terminal-search" role="search">
            <input
              ref={searchInputRef}
              className={searchMiss ? 'miss' : ''}
              autoFocus
              value={searchQuery}
              placeholder={t('remote.terminal.findPlaceholder')}
              aria-label={t('remote.terminal.findTitle')}
              spellCheck={false}
              onChange={(e) => {
                setSearchQuery(e.target.value)
                // Typing searches from where the last match was, so the match grows in place.
                const search = searchRef.current
                if (!search || !e.target.value) {
                  setSearchMiss(false)
                  termRef.current?.clearSelection()
                  return
                }
                setSearchMiss(!search.findNext(e.target.value, { incremental: true }))
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault()
                  closeSearch()
                } else if (e.key === 'Enter') {
                  e.preventDefault()
                  find(searchQuery, e.shiftKey)
                } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
                  e.preventDefault()
                  e.currentTarget.select()
                }
              }}
            />
            {searchMiss && <span className="chat-terminal-search-miss">{t('remote.terminal.findNone')}</span>}
            <button className="chat-terminal-btn" onClick={() => find(searchQuery, true)} disabled={!searchQuery} title={t('remote.terminal.findPrev')} aria-label={t('remote.terminal.findPrev')}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M18 15l-6-6-6 6" />
              </svg>
            </button>
            <button className="chat-terminal-btn" onClick={() => find(searchQuery, false)} disabled={!searchQuery} title={t('remote.terminal.findNext')} aria-label={t('remote.terminal.findNext')}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M6 9l6 6 6-6" />
              </svg>
            </button>
            <button className="chat-terminal-btn" onClick={closeSearch} title={t('remote.terminal.findClose')} aria-label={t('remote.terminal.findClose')}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        )}
        {secretPanel === 'confirm' && (
          <div className="chat-terminal-secret-pop" role="alertdialog" aria-label={t('remote.terminal.sendSecret')}>
            <p>{t('remote.terminal.secretNoPrompt')}</p>
            <div className="chat-terminal-secret-pop-actions">
              <button
                className="btn-ghost small"
                autoFocus
                onClick={() => {
                  setSecretPanel(null)
                  termRef.current?.focus()
                }}
              >
                {t('remote.terminal.secretCancel')}
              </button>
              <button className="btn-primary small" onClick={() => void sendSecret(true)}>
                {t('remote.terminal.secretSendAnyway')}
              </button>
            </div>
          </div>
        )}
        {secretPanel && secretPanel !== 'confirm' && (
          <div className="chat-terminal-secret-pop" role="status">
            <p>{secretPanel.note}</p>
          </div>
        )}
        {starting && !exited && (
          <div className="chat-terminal-loading">
            <div className="chat-terminal-spinner" />
            <div className="chat-terminal-loading-text">{t('remote.terminal.connecting')}</div>
          </div>
        )}
        {exited && (
          <div className="block chat-terminal-exited" role="status">
            <span className="help">{t('remote.terminal.exited')}</span>
            <button className="btn-ghost" onClick={() => setReloadKey((k) => k + 1)}>
              {t('remote.terminal.reconnect')}
            </button>
          </div>
        )}
        {/* Paste goes through term.paste unconditionally here: an SSH terminal reaches a
            real pty running a real shell, which consumes bracketed-paste markers correctly
            and needs them — they are what stops a multi-line paste being executed line by
            line. Only a local Windows pty (ConPTY) mishandles them; see ChatTerminal. */}
        {menuPos && (
          <TerminalContextMenu
            x={menuPos.x}
            y={menuPos.y}
            onClose={() => setMenuPos(null)}
            items={terminalMenuItems(termRef.current, (t) => termRef.current?.paste(t))}
          />
        )}
      </div>
    </div>
  )
}
