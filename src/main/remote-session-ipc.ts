/**
 * A Remote Session once it is connected: its file browser (SFTP), the containers on the
 * host or on this computer with their actions and figures, the host's status, and its SSH
 * shell. No state of
 * its own; the shell's secret-hint sink is set in registerRemoteSessionIpc, which index.ts
 * calls as it loads.
 */
import { ipcMain } from 'electron'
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
import { getMainWindow, send } from './main-window'

/** Registers the handlers and the shell's sink; called once, from index.ts as it loads. */
export function registerRemoteSessionIpc(): void {
  // ─── SFTP (Remote Session file browser) ────────────────────────────────────

  // `vpnUp`: the "bring the VPN up and try again" button of a connect that stopped on it.
  // Only with the experimental features on: without them the button is hidden and the option
  // is dropped here, so the connect behaves as a plain retry (a VPN set to come up by itself
  // still does, as the host was saved).
  ipcMain.handle('sftp:connect', (_, hostId: string, opts?: unknown) =>
    sftpConnect(hostId, {
      vpnUp:
        labsActionAllowed(isLabsOn()) && !!opts && typeof opts === 'object' && (opts as { vpnUp?: unknown }).vpnUp === true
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
  // Read-only, so not behind labs; remoteStatus refuses a hostId that is not a string.
  ipcMain.handle('remote:status', (_, hostId: string) => remoteStatus(hostId))
  ipcMain.handle('local:containers', () => localContainers())
  // Start / stop / restart a container or a compose project, and the running ones' CPU and
  // memory. The source is a host id or null for this computer; main takes the runtime and
  // sudo from its own last listing of that source (container-actions.ts). Main window only,
  // as an action may connect.
  ipcMain.handle('containers:action', (e, source: unknown, id: unknown, action: unknown) => {
    if (e.sender !== getMainWindow()?.webContents) return { ok: false, error: 'not allowed' }
    return containerAction(source, id, action)
  })
  ipcMain.handle('containers:compose-action', (e, source: unknown, project: unknown, action: unknown) => {
    if (e.sender !== getMainWindow()?.webContents) return { ok: false, error: 'not allowed' }
    return composeAction(source, project, action)
  })
  ipcMain.handle('containers:stats', (e, source: unknown) => {
    if (e.sender !== getMainWindow()?.webContents) return { ok: false }
    return containerStats(source)
  })
  // The last session on the host closed: its tunnels go with the connection.
  ipcMain.handle('sftp:disconnect', (_, hostId: string) => {
    stopHostForwards(hostId)
    return sftpDisconnect(hostId)
  })

  // ─── Remote shell (Remote Session SSH terminal, over the SFTP connection) ──────

  ipcMain.handle(
    'remote-shell:create',
    (
      _,
      id: string,
      hostId: string | null,
      cols: number,
      rows: number,
      container?: { runtime: 'docker' | 'podman'; sudo: boolean; id: string },
      logs?: unknown
    ) =>
      // No host: a container on this computer (the Servers screen's local containers).
      hostId === null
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
            (tid, data) => send('remote-shell:data', { id: tid, data }),
            (tid, code) => send('remote-shell:exit', { id: tid, code }),
            container,
            logs
          )
  )
  ipcMain.on('remote-shell:write', (_, id: string, data: string) => remoteShellWrite(id, data))
  ipcMain.on('remote-shell:resize', (_, id: string, cols: number, rows: number) =>
    remoteShellResize(id, cols, rows)
  )
  ipcMain.handle('remote-shell:kill', (_, id: string) => remoteShellKill(id))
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
  setSecretHintSink((id, kind) => send('remote-shell:secret-hint', { id, kind }))
}
