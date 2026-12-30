/**
 * A Remote Session once it is connected: its file browser (SFTP), the containers on the
 * host or on this computer with their actions and figures, the host's status, and its SSH
 * shell. No state of
 * its own; the shell's secret-hint sink is set in registerRemoteSessionIpc, which index.ts
 * calls as it loads.
 */
import { ipcMain, type WebContents } from 'electron'
import { isLabsOn } from './labs'
import { labsActionAllowed } from './labs-pure'
import {
  sftpConnect,
  sftpList,
  sftpRead,
  sftpWrite,
  sftpMkdir,
  sftpRename,
  sftpDelete,
  sftpDownload,
  sftpUpload,
  sftpHistory,
  sftpDisconnect
} from './sftp'
import { stopHostForwards } from './port-forwards'
import { remoteContainers } from './remote-containers'
import { remoteStatus } from './remote-status'
import { cachedSpecs, readSpecs } from './remote-specs'
import { readActivity } from './remote-activity'
import { localContainers } from './local-containers'
import { composeAction, containerAction, containerStats } from './container-actions'
import {
  remoteShellCreate,
  localContainerShellCreate,
  remoteShellWrite,
  remoteShellResize,
  remoteShellKill,
  remoteShellSendSecret,
  remoteShellElevate,
  setSecretHintSink
} from './remote-shell'
import { getConfig } from './config'
import { t } from './i18n'
import { getHost, listHosts } from './ssh'
import { getMainWindow, send, senderWindowKind, sendToMainWindow } from './main-window'
import { hasServerWindow, openServerWindow, openServerWindows, serverWindowHost } from './server-window'
import { connectBringsVpnUp, serverWindowShellId, WindowShells } from './server-window-pure'

/** The shells server windows opened, and which window each belongs to (server-window-pure.ts). */
const windowShells = new WindowShells<WebContents>()

/** A shell's output, exit or prompt hint: to the server window that opened it, and to no
 *  other; a shell of the main window travels as before. */
function shellEvent(channel: string, id: string, payload: unknown): void {
  const owner = windowShells.ownerOf(id)
  if (!owner) return send(channel, payload)
  if (!owner.isDestroyed()) owner.send(channel, payload)
}

/** Whether the caller may act on that shell: a server window on its own shells only. */
function mayUseShell(sender: WebContents, id: unknown): boolean {
  return windowShells.mayUse(sender, senderWindowKind(sender) === 'server', id)
}

/** The main window, or a server's own window (held to its server by the registration guard). */
function fromSessionWindow(sender: unknown): boolean {
  const kind = senderWindowKind(sender)
  return kind === 'main' || kind === 'server'
}

/** Registers the handlers and the shell's sink; called once, from index.ts as it loads. */
export function registerRemoteSessionIpc(): void {
  // ─── SFTP (Remote Session file browser) ────────────────────────────────────

  // `vpnUp`: the "bring the VPN up and try again" button of a connect that stopped on it.
  // Only with the experimental features on: without them the button is hidden and the option
  // is dropped here, so the connect behaves as a plain retry (a VPN set to come up by itself
  // still does, as the host was saved).
  // Only from the main window, where that button is: a server's own window gets a plain connect.
  ipcMain.handle('sftp:connect', (e, hostId: string, opts?: unknown) =>
    sftpConnect(hostId, {
      vpnUp: labsActionAllowed(isLabsOn()) && connectBringsVpnUp(e.sender === getMainWindow()?.webContents, opts)
    })
  )
  // The renderer's calls serve the user's Remote Session, so they may ask for a secret.
  ipcMain.handle('sftp:list', (_, hostId: string, dir: string) => sftpList(hostId, dir, { interactive: true }))
  ipcMain.handle('sftp:read', (_, hostId: string, p: string) => sftpRead(hostId, p, undefined, { interactive: true }))
  ipcMain.handle('sftp:write', (_, hostId: string, p: string, content: string) => sftpWrite(hostId, p, content))
  ipcMain.handle('sftp:mkdir', (_, hostId: string, dir: string) => sftpMkdir(hostId, dir))
  ipcMain.handle('sftp:rename', (_, hostId: string, from: string, to: string) => sftpRename(hostId, from, to))
  ipcMain.handle('sftp:delete', (_, hostId: string, p: string) => sftpDelete(hostId, p))
  ipcMain.handle('sftp:download', (_, hostId: string, p: string) => sftpDownload(hostId, p))
  ipcMain.handle('sftp:upload', (_, hostId: string, dir: string, localPaths?: string[]) =>
    sftpUpload(hostId, dir, localPaths)
  )
  ipcMain.handle('sftp:history', (_, hostId: string) => sftpHistory(hostId))
  ipcMain.handle('remote:containers', (_, hostId: string) => remoteContainers(hostId))
  // Read-only, so not behind labs; remoteStatus refuses a hostId that is not a string. Asked
  // by the main window or the server's own window only (window-trust-pure.ts).
  ipcMain.handle('remote:status', (_, hostId: string) => remoteStatus(hostId))
  // The server sheet's specifications (experimental): the last reading kept for the server,
  // or, asked outright, a new one. The same windows as the Status reading.
  ipcMain.handle('remote:specs', (_, hostId: unknown, mode: unknown) => {
    if (!labsActionAllowed(isLabsOn())) return { ok: false, error: t('main.labs.off') }
    return mode === 'read' ? readSpecs(hostId) : cachedSpecs(hostId)
  })
  // The sheet's Activity view (experimental): what the server recorded of the last two days.
  // Read each time it is asked and kept nowhere. The same windows as the Status reading.
  ipcMain.handle('remote:activity', (_, hostId: unknown) => {
    if (!labsActionAllowed(isLabsOn())) return { ok: false, error: t('main.labs.off') }
    return readActivity(hostId)
  })
  ipcMain.handle('local:containers', () => localContainers())
  // Start / stop / restart a container or a compose project, and the running ones' CPU and
  // memory. The source is a host id or null for this computer; main takes the runtime and
  // sudo from its own last listing of that source (container-actions.ts). The main window, or
  // a server's own window for that server.
  ipcMain.handle('containers:action', (e, source: unknown, id: unknown, action: unknown) => {
    if (!fromSessionWindow(e.sender)) return { ok: false, error: 'not allowed' }
    return containerAction(source, id, action)
  })
  ipcMain.handle('containers:compose-action', (e, source: unknown, project: unknown, action: unknown) => {
    if (!fromSessionWindow(e.sender)) return { ok: false, error: 'not allowed' }
    return composeAction(source, project, action)
  })
  ipcMain.handle('containers:stats', (e, source: unknown) => {
    if (!fromSessionWindow(e.sender)) return { ok: false }
    return containerStats(source)
  })
  // The last session on the host closed: its tunnels go with the connection.
  ipcMain.handle('sftp:disconnect', (_, hostId: string) => {
    // The server's own window still rides the connection: it goes when that window closes.
    if (typeof hostId === 'string' && hasServerWindow(hostId)) return { ok: true }
    stopHostForwards(hostId)
    return sftpDisconnect(hostId)
  })

  // ─── Remote shell (Remote Session SSH terminal, over the SFTP connection) ──────

  ipcMain.handle(
    'remote-shell:create',
    (
      e,
      id: string,
      hostId: string | null,
      cols: number,
      rows: number,
      container?: { runtime: 'docker' | 'podman' | 'pct'; sudo: boolean; id: string },
      logs?: unknown,
      cli?: unknown
    ) => {
      // A CLI tab: a click in the main window only, and refused with the experimental
      // features off (its button is hidden then).
      if (cli !== undefined) {
        if (e.sender !== getMainWindow()?.webContents) return { ok: false, error: 'not allowed' }
        if (!labsActionAllowed(isLabsOn())) return { ok: false, error: t('main.labs.off') }
      }
      // A server window opens the login shell of its own server, under the id main gives it:
      // never a container's, and never an id a shell of the main window could have.
      if (!windowShells.claim(e.sender, serverWindowHost(e.sender), id, container, logs)) {
        return { ok: false, error: 'not allowed' }
      }
      // No host: a container on this computer (the Servers screen's local containers).
      return hostId === null
        ? localContainerShellCreate(
            id,
            cols,
            rows,
            (tid, data) => send('remote-shell:data', { id: tid, data }),
            (tid, code) => send('remote-shell:exit', { id: tid, code }),
            container,
            logs
          )
        : remoteShellCreate(
            id,
            hostId,
            cols,
            rows,
            (tid, data) => shellEvent('remote-shell:data', tid, { id: tid, data }),
            (tid, code) => shellEvent('remote-shell:exit', tid, { id: tid, code }),
            container,
            logs,
            cli
          )
    }
  )
  ipcMain.on('remote-shell:write', (e, id: string, data: string) => {
    if (mayUseShell(e.sender, id)) remoteShellWrite(id, data)
  })
  ipcMain.on('remote-shell:resize', (e, id: string, cols: number, rows: number) => {
    if (mayUseShell(e.sender, id)) remoteShellResize(id, cols, rows)
  })
  ipcMain.handle('remote-shell:kill', (e, id: string) => {
    if (!mayUseShell(e.sender, id)) return { ok: false }
    windowShells.release(id)
    return remoteShellKill(id)
  })
  // "Send password" and "Elevate": only the main window may ask, by a click there. The host and
  // its secret are resolved in remote-shell.ts from the shell id; nothing secret comes back.
  // Both refused with the experimental features off ('labs-off'): their buttons are hidden then.
  ipcMain.handle('remote-shell:send-secret', (e, id: unknown, opts: unknown) =>
    e.sender !== getMainWindow()?.webContents
      ? { ok: false, reason: 'unknown-shell' }
      : !labsActionAllowed(isLabsOn())
        ? { ok: false, reason: 'labs-off' }
        : remoteShellSendSecret(id, opts)
  )
  ipcMain.handle('remote-shell:elevate', (e, id: unknown) =>
    e.sender !== getMainWindow()?.webContents
      ? { ok: false, reason: 'unknown-shell' }
      : !labsActionAllowed(isLabsOn())
        ? { ok: false, reason: 'labs-off' }
        : remoteShellElevate(id)
  )
  // Only whether a prompt is showing, and of which kind: never the text around it.
  setSecretHintSink((id, kind) => shellEvent('remote-shell:secret-hint', id, { id, kind }))

  // ─── A server in a window of its own (server-window.ts) ────────────────────────

  // Asked from the main window (window-trust-pure.ts), with the experimental features on,
  // for a saved server: the window's title is the name main has, not one sent here.
  ipcMain.handle('server-window:open', (_, hostId: unknown) => {
    if (!labsActionAllowed(isLabsOn()) || typeof hostId !== 'string') return false
    const host = getHost(hostId)
    if (!host) return false
    const backgroundColor = getConfig().ui.theme === 'light' ? '#f7f5f1' : '#141312'
    openServerWindow(hostId, host.name, backgroundColor, (closedHost, contents) => {
      // A closed window runs no cleanup of its own: its shells end here.
      for (const id of windowShells.releaseOwnedBy(contents)) remoteShellKill(id)
      // The main window drops the connection when it has no tab left on that server.
      sendToMainWindow('server-window:closed', closedHost)
    })
    return true
  })
  // What a server window shows: the server it was opened on, as main has it saved, and the
  // id of its shell. Null to any other window, and when the server is gone.
  ipcMain.handle('server-window:spec', (e) => {
    const hostId = serverWindowHost(e.sender)
    const host = hostId ? listHosts().find((h) => h.id === hostId) : null
    return host ? { host, terminalId: serverWindowShellId(host.id) } : null
  })
  ipcMain.handle('server-window:list', (e) => (e.sender === getMainWindow()?.webContents ? openServerWindows() : []))
}
