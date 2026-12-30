/**
 * The embedded terminals: their handlers, which terminals' CLIs are working right now (the
 * taskbar progress and the folders a project move refuses), and the Claude session each
 * chat terminal runs, so a Claude Code hook about it lands on its key. What a terminal
 * needs from its ops session, the companion and the chat records comes in through
 * registerTerminalIpc; the secret-hint sink is set there too.
 */
import { app, ipcMain } from 'electron'
import * as path from 'path'
import {
  busyTerminals,
  waitingReasons,
  createTerminal,
  writeTerminal,
  resizeTerminal,
  killTerminal,
  listTerminals,
  startCliInTerminal,
  agyModeForTerminal,
  setTerminalSecretHintSink,
  terminalSendSecret
} from './terminal'
import { refreshPopoutTitle } from './chat-popout'
import { noteTerminalBusy } from './run-indicators-pure'
import { terminalKey } from './companion-terminal-pure'
import type { WaitReason } from '../shared/wait-reason'
import type { CompanionTerminalAlert } from './companion-types'
import { readJsonFile } from './json-file'
import { isLabsOn } from './labs'
import { labsActionAllowed } from './labs-pure'
import type { endTerminalOps, liveOpsFor } from './ops-ipc'
import { opsLaunchFromWindow } from './terminal-ops-pure'
import { t } from './i18n'
import { flagAttention, getMainWindow, send, updateRunIndicators } from './main-window'

export interface TerminalIpcDeps {
  /** A terminal's ops session ends with its pty (ops-ipc.ts). */
  endTerminalOps: typeof endTerminalOps
  /** A terminal's ops session, for terminal:create's resume fallback and base folder. */
  liveOpsFor: typeof liveOpsFor
  /** The chat got busy again: what the pet said about its last turn is stale. */
  forgetTerminalAlert: (key: string) => void
  /** A chat finished its turn or asked for you: the pet may say so. */
  companionTerminalIdle: (terminalId: string, kind: CompanionTerminalAlert['kind'], reason?: WaitReason) => void
  /** The folder of the chats' session files (sessions-ipc.ts), for a chat's project folder. */
  sessionsDir: () => string
}
// Set by registerTerminalIpc, which index.ts calls while it loads: before any pty exists.
let deps: TerminalIpcDeps

// Terminals whose CLI is working right now, fed from terminal:create's onBusy (plan H5).
// They drive the out-of-window indicators: taskbar progress and the attention
// badge. (Not `busyTerminals`: that is terminal.ts's own list, which the renderer
// seeds itself from.)
const busyTerminalSet = new Set<string>()

/** What the taskbar progress bar counts. */
function runsInFlight(): number {
  return busyTerminalSet.size
}

/** Per embedded terminal, the Claude session it runs, so a hook about it lands on its key. */
const terminalClaudeSessions = new Map<string, string>()

/** The Claude session each chat terminal runs, for the companion's hook key; read-only. */
export function claudeSessionsByTerminal(): ReadonlyMap<string, string> {
  return terminalClaudeSessions
}

/**
 * Folders a run is working in right now.
 *
 * Renaming a folder out from under a running chat breaks it, so the move refuses
 * while one is in flight. This is a courtesy check, not the guarantee: a session
 * started but never saved has no file to read a path from, and an open terminal
 * holding the directory is invisible here entirely. The real backstop is the
 * operating system refusing the rename, which the move reports as it comes.
 */
export function busyProjectPaths(): string[] {
  const out = new Set<string>()
  const infos = new Map(listTerminals().map((t) => [t.id, t]))
  for (const id of busyTerminalSet) {
    // The pty's own working folder, whatever opened it (a chat, an ops terminal).
    const cwd = infos.get(id)?.cwd
    if (cwd) out.add(cwd)
    // A chat's terminal is `chatterm_<sessionId>` (renderer lib/terminal-id.ts): its
    // session's project folder, in case the CLI was started below or beside it.
    const m = /^chatterm_([A-Za-z0-9_-]{1,128})$/.exec(id)
    if (!m) continue
    try {
      const s = readJsonFile<{ projectPath?: string }>(path.join(deps.sessionsDir(), `${m[1]}.json`))
      if (s.projectPath) out.add(s.projectPath)
    } catch {
      // Unsaved session — nothing to read a path from.
    }
  }
  return [...out]
}

/**
 * A terminal's CLI started or stopped working (plan H5): the taskbar bar and, on
 * busy→idle with the window out of view, the success badge. Decorative: never let it
 * disturb the terminal.
 */
function onTerminalBusy(id: string, busy: boolean): void {
  try {
    const change = noteTerminalBusy(busyTerminalSet, id, busy)
    if (change.kind === 'none') return
    updateRunIndicators(runsInFlight())
    if (change.kind === 'started') {
      deps.forgetTerminalAlert(terminalKey(id))
      return
    }
    // flagAttention is a no-op while the window has focus.
    flagAttention('success')
    deps.companionTerminalIdle(id, 'finished')
  } catch {
    /* indicators are decorative */
  }
}

/** A pty that went away without an idle transition: drop it from the count, quietly. */
function dropBusyTerminal(id: string): void {
  if (!busyTerminalSet.delete(id)) return
  updateRunIndicators(runsInFlight())
}

// killTerminal drops the pty without its onExit, so a closed ops terminal ends its run here.
// A run still open at that point was cut short (Restart kills the pty without an ops:stop
// first, aborting any exec in flight), so it ends as aborted. A run already ended (a Stop,
// the pty's own exit) is no longer in terminalOps and finishOpsRun logs run.end only once,
// so its outcome is never rewritten.
const TERMINAL_CLOSED = { ok: false, aborted: true, error: 'the terminal was closed' } as const

/** Registers the handlers and the secret-hint sink; called once, from index.ts as it loads. */
export function registerTerminalIpc(d: TerminalIpcDeps): void {
  deps = d

  ipcMain.handle(
    'terminal:create',
    async (
      _,
      id: string,
      opts: {
        cwd?: string
        accountId?: string
        wslDistro?: string
        remoteHostId?: string
        provider?: 'claude' | 'codex' | 'gemini'
        resumeSessionId?: string
        pinSessionId?: string
        /** An ops terminal: what ops:terminal-session returned (env + config), forwarded as is. */
        ops?: { env: Record<string, string>; mcpConfigPath: string }
        /** The chat's first message, for a Claude launch to take on its command line. */
        initialPrompt?: string
        cols: number
        rows: number
      }
    ) => {
      // Returns { ok, shell, cliLaunched, reused, buffer }. The scrollback of a reused pty comes
      // back in this invoke result rather than over 'terminal:data' on purpose — that way the
      // renderer controls the ordering itself and can replay history before any live chunk.
      // A resumed ops intervention's create-step fallback message is main's own, from the
      // terminal's ops session, never the renderer's (see TerminalOpsSession).
      // The window only relays what ops:terminal-session answered: a config main did not
      // write for this terminal is refused, and of the env only the ops names reach the pty.
      const relayed = opts?.ops !== undefined ? opsLaunchFromWindow(opts.ops, id, path.join(app.getPath('userData'), 'ops-mcp')) : undefined
      if (relayed === null) return { ok: false, error: t('main.terminal.invalidOpsLaunch') }
      const live = opts?.ops ? deps.liveOpsFor(id) : undefined
      const fallback =
        live && !live.ctx.ended && live.resumeSessionId && live.resumeSessionId === opts.resumeSessionId ? live.resumeFallbackPrompt : undefined
      // Whether the CLI also gets the base intervention's folder is main's own too: it comes
      // from the live ops session, whatever the renderer sent.
      const ops = relayed ? { env: relayed.env, mcpConfigPath: relayed.mcpConfigPath, onBase: !!(live && !live.ctx.ended && live.onBase) } : undefined
      const r = await createTerminal(
        id,
        { ...opts, ...(ops ? { ops } : {}), resumeFallbackPrompt: fallback },
        (tid, data) => send('terminal:data', { id: tid, data }),
        (tid, exitCode) => {
          send('terminal:exit', { id: tid, exitCode })
          // terminal.ts forgets an exited pty's busy state without an idle transition.
          dropBusyTerminal(tid)
          refreshPopoutTitle(tid, { busy: false, waiting: false })
          terminalClaudeSessions.delete(tid)
          deps.forgetTerminalAlert(terminalKey(tid))
          // One ops run per CLI launch: the pty going away ends it.
          void deps.endTerminalOps(tid, exitCode === 0 ? { ok: true } : { ok: false, error: `the terminal exited with code ${exitCode}` })
        },
        // Pushed on the transition rather than polled: the renderer turns this straight into
        // a running dot, and a poll slow enough to be cheap would be too slow to be right.
        (tid, busy) => {
          send('terminal:busy', { id: tid, busy })
          refreshPopoutTitle(tid, { busy })
          onTerminalBusy(tid, busy)
        },
        // The CLI asking for the user back, read out of its own output — see
        // terminal-osc-pure.ts and terminal-status-pure.ts. A reason means "it needs you".
        (tid, reason) => {
          const waiting = reason !== null
          send('terminal:notify', { id: tid, reason })
          refreshPopoutTitle(tid, { waiting })
          try {
            deps.companionTerminalIdle(tid, waiting ? 'waiting' : 'finished', reason ?? undefined)
          } catch {
            /* the pet is decorative here too */
          }
        }
      )
      // A Claude chat's session id, so Claude Code's hook about it lands on this terminal.
      const claudeSid = opts?.resumeSessionId || opts?.pinSessionId
      if (r.ok && claudeSid && (opts.provider ?? 'claude') === 'claude') terminalClaudeSessions.set(id, claudeSid)
      // A fresh pty with another CLI (a reused one keeps whatever it already runs).
      else if (r.ok && !r.reused && (opts.provider ?? 'claude') !== 'claude') terminalClaudeSessions.delete(id)
      // A session opened for a terminal that then failed to start would otherwise stay open
      // with no pty to end it.
      if (!r.ok && deps.liveOpsFor(id)) void deps.endTerminalOps(id, { ok: false, error: r.error ?? 'the terminal did not start' })
      return r
    }
  )

  // Which ptys are mid-burst right now. The renderer hears transitions only from the moment
  // it subscribes, so it seeds itself from this — otherwise a chat already working when the
  // window opened would stay dark until it next changed state.
  ipcMain.handle('terminal:busy-list', () => busyTerminals())

  // And which ones are waiting on the user, seeded for the same reason: a chat parked on an
  // approval when the window opened would otherwise look like one that had simply finished.
  ipcMain.handle('terminal:waiting-list', () => waitingReasons())

  ipcMain.on('terminal:write', (_, id: string, data: string) => writeTerminal(id, data))

  ipcMain.on('terminal:resize', (_, id: string, cols: number, rows: number) =>
    resizeTerminal(id, cols, rows)
  )

  // "Send password" in a remote chat's ssh terminal: the main window only, by a click there, as
  // for remote-shell:send-secret. The host and its secret are resolved in terminal.ts from the
  // terminal id; nothing secret comes back.
  ipcMain.handle('terminal:send-secret', (e, id: unknown, opts: unknown) =>
    e.sender !== getMainWindow()?.webContents
      ? { ok: false, reason: 'unknown-shell' }
      : !labsActionAllowed(isLabsOn())
        ? { ok: false, reason: 'labs-off' }
        : terminalSendSecret(id, opts)
  )

  // Only whether a prompt is showing, and of which kind: never the text around it.
  setTerminalSecretHintSink((id, kind) => send('terminal:secret-hint', { id, kind }))

  ipcMain.handle('terminal:kill', (_, id: string) => {
    const r = killTerminal(id)
    dropBusyTerminal(id)
    terminalClaudeSessions.delete(id)
    deps.forgetTerminalAlert(terminalKey(id))
    void deps.endTerminalOps(id, TERMINAL_CLOSED)
    return r
  })

  // The ptys this process holds, for the terminal grid. No consumer count: unmounting
  // a terminal view never kills anything, so there is nothing to reference-count.
  ipcMain.handle('terminal:list', () => listTerminals())

  ipcMain.handle(
    'terminal:start-cli',
    async (
      _,
      id: string,
      provider: 'claude' | 'codex' | 'gemini',
      resumeSessionId?: string,
      pinSessionId?: string
    ) => {
      // Antigravity may need its installer: the user is asked first (agy-install.ts).
      const agyMode = provider === 'gemini' ? await agyModeForTerminal(id) : undefined
      const sid = resumeSessionId || pinSessionId
      if (provider === 'claude' && typeof sid === 'string' && sid) terminalClaudeSessions.set(id, sid)
      // Another CLI in a pty that ran Claude: a hook about that old session is not about it.
      else if (provider !== 'claude') terminalClaudeSessions.delete(id)
      return startCliInTerminal(id, provider, resumeSessionId, pinSessionId, agyMode)
    }
  )
}
