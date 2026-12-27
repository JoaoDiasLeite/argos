/**
 * The main window: the one BrowserWindow, the quit and tray flags its close handler reads,
 * the two ways to send it an event, its out-of-window cues (taskbar progress, flash, badge),
 * and the handlers of its own chrome (overlay, toast, pop-outs, title bar). Every other
 * module reaches the window through the functions here; nothing here imports index.ts.
 * What the close and focus handlers need from the quit guard and the approvals toast comes
 * in through registerMainWindowIpc.
 */
import { app, BrowserWindow, ipcMain, Menu, MenuItemConstructorOptions, nativeImage, Notification, screen } from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import { isDevInstance } from './dev-instance'
import { appIconPath } from './app-icon'
import { hardenWebContents } from './window-security'
import { getConfig } from './config'
import { t } from './i18n'
import { busyTerminals, waitingTerminals } from './terminal'
import { hideOverlay, overlayShortcut } from './overlay'
import {
  chatPopoutForTerminal,
  chatPopoutInView,
  chatPopoutSpec,
  refreshPopoutBar,
  chatPopoutWindows,
  closeChatPopout,
  focusChatPopout,
  openChatPopout,
  openChatPopouts,
  updateChatPopout,
  type ChatPopoutSpec
} from './chat-popout'
import { successBadge, errorBadge, approvalBadge } from './badges'
import { isOutside } from './chat-popout-pure'
import { crashReload, mainWindowCloseAction, popoutTerminalTarget, shouldStartHidden, trafficLightPosition } from './main-window-pure'
import { isToastContents } from './toast'
import { serverWindowHost } from './server-window'
import { appLog } from './app-log'
import type { WindowKind } from './window-trust-pure'

let mainWindow: BrowserWindow | null = null
// True once the user (or OS) actually intends to exit — lets the close handler
// distinguish "hide to tray" from a real quit.
let isQuitting = false
// Close-to-tray only engages when a tray icon actually exists, so the app can
// never be stranded running invisibly.
let hasTray = false
let trayHintShown = false

// The first main window decides startup visibility (--hidden, login item, start
// minimized); one re-created later (a Dock click after it was destroyed) always shows.
let firstWindow = true

// When the main window's renderer was last reloaded after a crash (crashReload).
let crashReloads: number[] = []

/** What the window needs from index.ts: the quit guard, and the approvals toast on focus. */
export interface MainWindowDeps {
  /** The main window took focus: the approvals the toast shows are withdrawn from it. */
  onFocus: () => void
  quitNeedsGuard: () => boolean
  guardedQuit: (doQuit: () => void) => Promise<boolean>
  noteSystemShutdown: () => void
  drainTerminalOps: (reason: string) => Promise<void>
}
// Set by registerMainWindowIpc, which index.ts calls while it loads: before whenReady, so
// before any window exists to use it.
let deps: MainWindowDeps

export function getMainWindow(): BrowserWindow | null {
  return mainWindow
}

/** Which window an IPC call came from, for window-trust-pure.ts: the main one, the approvals
 *  toast, a server's own window, or any other (the pill, the pet, the assistant, a
 *  popped-out chat). */
export function senderWindowKind(sender: unknown): WindowKind {
  if (mainWindow && !mainWindow.isDestroyed() && sender === mainWindow.webContents) return 'main'
  if (isToastContents(sender)) return 'toast'
  return serverWindowHost(sender) ? 'server' : 'other'
}

/** The only writer of isQuitting outside the window's own handlers. */
export function setQuitting(on: boolean): void {
  isQuitting = on
}

export function setHasTray(on: boolean): void {
  hasTray = on
}

export function getHasTray(): boolean {
  return hasTray
}

export function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

// True while the main window is destroyed/hidden/minimized/unfocused. When a run
// needs attention (approval, completion) in this state we surface it out-of-window
// via the toast and taskbar so it never stalls invisibly in the tray.
export function mainWindowInactive(): boolean {
  return (
    !mainWindow ||
    mainWindow.isDestroyed() ||
    !mainWindow.isVisible() ||
    mainWindow.isMinimized() ||
    !mainWindow.isFocused()
  )
}

/** You are looking at this chat: the main window is active, or the chat's own pop-out is. */
export function chatInView(terminalId: string): boolean {
  return !mainWindowInactive() || chatPopoutInView(terminalId)
}

// Taskbar progress: an indeterminate bar while any terminal is working, cleared to
// none at zero. setProgressBar is a no-op on unsupported platforms — safe to call.
export function updateRunIndicators(inFlight: number): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (inFlight > 0) mainWindow.setProgressBar(2, { mode: 'indeterminate' })
  else mainWindow.setProgressBar(-1)
}

// Attention cue for a state change (run finished / approval pending) that happened
// while the window wasn't focused: flash the taskbar button and stamp an overlay
// dot. Cleared on the main window's focus event. All calls are guarded/no-op-safe.
export function flagAttention(kind: 'success' | 'error' | 'approval'): void {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isFocused()) return
  mainWindow.flashFrame(true)
  // macOS has no overlay icon: the Dock badge carries the cue (flashFrame bounces it).
  if (process.platform === 'darwin') {
    app.dock?.setBadge('•')
    return
  }
  const badge =
    kind === 'success' ? successBadge() : kind === 'error' ? errorBadge() : approvalBadge()
  const desc =
    kind === 'success' ? t('main.taskbar.runFinished') : kind === 'error' ? t('main.taskbar.runFailed') : t('main.taskbar.approvalNeeded')
  mainWindow.setOverlayIcon(badge, desc)
}

/**
 * Replace Electron's default application menu with a minimal one.
 *
 * The window is frameless and draws its own title bar, so this menu is never *seen* on
 * Windows/Linux (autoHideMenuBar, and no menu bar in a frameless window anyway) — it exists
 * purely for the accelerators it binds.
 *
 * Which is exactly why the default had to go: it ships an Edit submenu whose `role: 'paste'`
 * binds CmdOrCtrl+V to webContents.paste(). In a normal app that's a nice fallback, but on top
 * of the chat/remote terminals it fired a main-process paste *in addition to* xterm's own
 * paste handling of the same keystroke — so pasted text arrived twice, once raw and once
 * bracketed (\x1b[200~…), garbling whatever the CLI was reading. So: NO Edit roles here.
 *
 * **What WAS lost by dropping them, and how it is paid for.** This comment used to claim
 * Chromium handles Ctrl+C/V/X/A/Z natively inside inputs without a menu accelerator. It
 * does not: with no Edit roles anywhere, Ctrl+V was dead in every field in the app —
 * settings, filters, the composer — and the paste event never even reached the document.
 * The bug was invisible for as long as it was because the only report it produced was
 * "I can't paste images", which sounded like an image problem and was not.
 *
 * They are not coming back, because the accelerator is exactly what fired a second paste
 * on top of xterm's. Instead the renderer handles Ctrl+V itself (see lib/clipboard-paste.ts),
 * which reads through the IPC below and leaves terminals to their own bracketed-paste path.
 */
export function installApplicationMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    // macOS puts Quit/Hide/Services in the first submenu, and dropping it there would leave
    // the app with no Cmd+Q. It carries no clipboard roles, so it's safe to keep.
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' } as MenuItemConstructorOptions] : []),
    {
      label: t('main.menu.view'),
      submenu: [
        { role: 'reload', label: t('main.menu.reload') },
        { role: 'forceReload', label: t('main.menu.forceReload') },
        { role: 'toggleDevTools', label: t('main.menu.toggleDevTools') },
        { type: 'separator' },
        { role: 'resetZoom', label: t('main.menu.resetZoom') },
        { role: 'zoomIn', label: t('main.menu.zoomIn') },
        { role: 'zoomOut', label: t('main.menu.zoomOut') }
      ]
    },
    // macOS: the system's own Window menu (Minimize, Zoom, Bring All to Front, the window
    // list) in place of ours. Still no clipboard roles.
    process.platform === 'darwin'
      ? { role: 'windowMenu' }
      : {
          label: t('main.menu.window'),
          submenu: [
            { role: 'minimize', label: t('main.menu.minimize') },
            { role: 'close', label: t('main.menu.close') }
          ]
        }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

export function createWindow(): void {
  // Mirrors global.css --bg-0 for each theme, so the native window background
  // (visible briefly before the renderer paints) doesn't flash the wrong theme.
  const backgroundColor = getConfig().ui.theme === 'light' ? '#f7f5f1' : '#141312'
  const isMac = process.platform === 'darwin'
  // A window being created is not a quit in progress: a flag left over from a quit that
  // never completed would otherwise let the next close destroy this one (macOS keeps the
  // app alive with no window, so this is where it can happen).
  if (isMac) isQuitting = false
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    show: false,
    // Frameless with a custom title bar (see TitleBar.tsx) drawn by the renderer;
    // the window itself is opaque, flat-themed chrome — no OS backdrop material.
    // macOS keeps the native traffic lights inset into that bar instead (the renderer
    // hides its own buttons there and leaves room for them); zoom on double-click and
    // full screen then work as the system preference says.
    ...(isMac
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: trafficLightPosition() }
      : { autoHideMenuBar: true, frame: false }),
    resizable: true,
    backgroundColor,
    // Packaged Windows takes the multi-size .ico embedded in Argos.exe: any PNG handed
    // to the window left the taskbar button on Windows' blank page. Dev has no such exe.
    icon:
      app.isPackaged && process.platform === 'win32'
        ? undefined
        : nativeImage.createFromPath(appIconPath()).resize({ width: 256, height: 256 }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true
    }
  })

  // Startup visibility: launched with --hidden (e.g. via the "start with Windows" login
  // item) or the user's "start minimized to tray" preference skips the initial show().
  // Guard on hasTray too, and fall back to showing after a grace period below, so the
  // app can never end up stranded with no window and no tray to bring one back.
  // Not the preference in dev: it arrives copied from prod, and a dev window that starts
  // hidden sits behind a tray icon indistinguishable from prod's.
  // macOS ignores login-item args, so there the launch itself says it came from the login
  // item; only the first window asks, so one re-created by a Dock click always shows.
  const startHidden =
    (firstWindow || !isMac) &&
    shouldStartHidden({
      argv: process.argv,
      openedAtLogin: isMac && firstWindow && app.getLoginItemSettings().wasOpenedAtLogin,
      startMinimized: getConfig().system.startMinimized,
      isDev: isDevInstance
    })
  firstWindow = false
  mainWindow.on('ready-to-show', () => {
    // macOS needs no tray to come back: the Dock icon stays and a click on it shows the window.
    if (startHidden && (hasTray || isMac)) return
    mainWindow!.show()
  })
  // Focusing the window means the user is here now: stop flashing and clear the
  // taskbar overlay badge (macOS: the Dock badge) that was cueing a background run's state change.
  mainWindow.on('focus', () => {
    mainWindow?.flashFrame(false)
    if (isMac) app.dock?.setBadge('')
    else mainWindow?.setOverlayIcon(null, '')
    deps.onFocus()
  })
  // Keep the renderer's maximize/restore icon and corner rounding in sync.
  mainWindow.on('maximize', () => mainWindow?.webContents.send('window:maximized', true))
  mainWindow.on('unmaximize', () => mainWindow?.webContents.send('window:maximized', false))
  // macOS: the title bar gives back the room it keeps for the traffic lights in full screen.
  mainWindow.on('enter-full-screen', () => mainWindow?.webContents.send('window:fullscreen', true))
  mainWindow.on('leave-full-screen', () => mainWindow?.webContents.send('window:fullscreen', false))

  // Close hides to the tray so in-flight runs keep going.
  // A real exit happens via the tray's Quit item or an OS-initiated quit.
  mainWindow.on('close', (e) => {
    // Close-to-tray only engages when a tray exists AND the user hasn't opted out via
    // settings. Otherwise treat this like a real quit so the app fully exits instead
    // of lingering invisibly with no way back in.
    // Dev always quits on close, for the same reason it never starts hidden: closing the
    // window should end the `npm run dev`, not leave it in a look-alike tray icon.
    // macOS hides on close whatever the tray says (the Dock icon is the way back) and
    // quits only through Cmd+Q / the app menu, whose before-quit sets isQuitting.
    const action = mainWindowCloseAction({
      platform: process.platform,
      isQuitting,
      hasTray,
      isDev: isDevInstance,
      closeToTray: getConfig().system.closeToTray
    })
    if (action === 'proceed') return
    if (action === 'quit') {
      // Asked here, not in before-quit: by then this window would already be gone.
      if (deps.quitNeedsGuard()) {
        e.preventDefault()
        void deps.guardedQuit(() => app.quit())
        return
      }
      isQuitting = true
      return
    }
    e.preventDefault()
    const win = mainWindow
    if (!win) return
    if (isMac) {
      // Hiding a full-screen window leaves its Space black: leave full screen first.
      if (win.isFullScreen()) {
        win.once('leave-full-screen', () => win.hide())
        win.setFullScreen(false)
      } else {
        win.hide()
      }
      return
    }
    win.hide()
    if (!trayHintShown && Notification.isSupported()) {
      trayHintShown = true
      new Notification({
        title: t('main.notify.trayHint.title'),
        body: t('main.notify.trayHint.body')
      }).show()
    }
  })
  // Windows ends the session without a before-quit: start ending the live runs (best effort,
  // the process may not outlive it) and never ask from here on.
  mainWindow.on('session-end', () => {
    deps.noteSystemShutdown()
    void deps.drainTerminalOps('app quit')
  })
  mainWindow.on('closed', () => {
    mainWindow = null
    // A closed main window means exit when there's no tray (the hidden aux windows
    // would otherwise keep the app alive and window-all-closed would never fire) or
    // when the close handler above already decided this close is a real quit
    // (close-to-tray disabled in settings). On macOS only the latter: a closed window
    // with no quit under way leaves the app in the Dock, as macOS apps do.
    if (isQuitting || (!hasTray && process.platform !== 'darwin')) {
      isQuitting = true
      app.quit()
    }
  })

  // A crashed renderer leaves the window blank, perhaps while a run waits on an approval only
  // this window shows: reload it (the pending prompts come back through ops:pending), unless it
  // keeps crashing.
  const created = mainWindow
  created.webContents.on('render-process-gone', (_e, details) => {
    appLog('error', `[main-window] renderer gone: ${details.reason} (exit code ${details.exitCode})`)
    const next = crashReload(details.reason, crashReloads, Date.now())
    crashReloads = next.times
    if (next.reload && !created.isDestroyed()) created.webContents.reload()
  })

  hardenWebContents(mainWindow)

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// Deliver an event to the main window, tolerating the (startup/reload) edge where
// the renderer hasn't finished loading yet.
export function sendToMainWindow(channel: string, payload?: unknown): void {
  const target = mainWindow
  if (!target || target.isDestroyed()) return
  if (target.webContents.isLoading()) {
    target.webContents.once('did-finish-load', () => {
      // Small grace period so the React app has mounted its IPC listeners.
      setTimeout(() => {
        if (!target.isDestroyed()) target.webContents.send(channel, payload)
      }, 400)
    })
  } else {
    target.webContents.send(channel, payload)
  }
}

// Unlike sendToMainWindow, no wait for a loading renderer: ops events and approvals go
// through here, and a reloaded renderer pulls those back itself (ops:pending).
export function send(channel: string, payload: unknown): void {
  mainWindow?.webContents.send(channel, payload)
  // A popped-out chat's terminal lives in its own window: it needs its pty's output and
  // exit too, and only its own (a chatty terminal would otherwise wake every pop-out).
  const target = popoutTerminalTarget(channel, payload)
  if (target === 'all') for (const w of chatPopoutWindows()) w.webContents.send(channel, payload)
  else if (target) chatPopoutForTerminal(target)?.webContents.send(channel, payload)
}

// ─── Notifications ────────────────────────────────────────────────────────────

// Companion reminders when the pet window could not be created (see queueCompanionAlerts).
export function notifyCompanion(title: string, body: string): void {
  if (!Notification.isSupported()) return
  const n = new Notification({ title, body, silent: false })
  n.on('click', () => showMainWindow())
  n.show()
}

/** The handlers of the window's own chrome; called once, from index.ts as it loads. */
export function registerMainWindowIpc(d: MainWindowDeps): void {
  deps = d

  ipcMain.on('overlay:hide', () => hideOverlay())
  ipcMain.handle('overlay:shortcut', () => overlayShortcut())
  ipcMain.on('overlay:open-main', () => {
    hideOverlay()
    showMainWindow()
  })
  // From the approval toast's "Open app" button. Reuses the overlay's open-main path
  // but does NOT hide the toast — the approval:resolved broadcast cleans it up once
  // the user answers in the modal.
  ipcMain.on('toast:open-main', () => {
    hideOverlay()
    showMainWindow()
  })
  // ─── A chat popped out into its own window (chat-popout.ts) ────────────────────
  const isPopoutSpec = (v: unknown): v is ChatPopoutSpec => {
    const s = v as Partial<ChatPopoutSpec> | null
    const optStr = (x: unknown) => x === undefined || typeof x === 'string'
    return (
      !!s &&
      typeof s.sessionId === 'string' &&
      s.sessionId !== '' &&
      typeof s.terminalId === 'string' &&
      s.terminalId !== '' &&
      typeof s.name === 'string' &&
      (s.provider === 'claude' || s.provider === 'codex' || s.provider === 'gemini') &&
      [s.cwd, s.accountId, s.wslDistro, s.remoteHostId, s.resumeSessionId, s.pinSessionId].every(optStr)
    )
  }
  ipcMain.handle('popout:open', (_, spec: unknown, atCursor: unknown) => {
    if (!isPopoutSpec(spec)) return false
    // Seeded with the chat's current run state, so the title is right before the next change.
    const status = {
      busy: busyTerminals().includes(spec.terminalId),
      waiting: waitingTerminals().includes(spec.terminalId)
    }
    const onClosed = (sessionId: string) => sendToMainWindow('popout:closed', sessionId)
    openChatPopout(spec, getConfig().ui.theme, onClosed, status, atCursor === true)
    return true
  })
  // A chat's drag ended with nobody taking it: was it let go outside the main window? Asked
  // here because the page's own coordinates change with its zoom and the display's scale.
  // Wayland does not tell an app where the cursor is, so there the answer is always no.
  ipcMain.handle('popout:cursor-outside', () => {
    if (!mainWindow || (process.platform === 'linux' && process.env['XDG_SESSION_TYPE'] === 'wayland')) return false
    return isOutside(screen.getCursorScreenPoint(), mainWindow.getBounds())
  })
  ipcMain.handle('popout:update', (_, sessionId: unknown, patch: unknown) => {
    if (typeof sessionId !== 'string' || !patch || typeof patch !== 'object') return false
    const name = (patch as { name?: unknown }).name
    if (typeof name !== 'string') return false
    return updateChatPopout(sessionId, { name })
  })
  ipcMain.handle('popout:spec', (_, sessionId: unknown) => (typeof sessionId === 'string' ? chatPopoutSpec(sessionId) : null))
  ipcMain.handle('popout:focus', (_, sessionId: unknown) => (typeof sessionId === 'string' ? focusChatPopout(sessionId) : false))
  ipcMain.handle('popout:close', (_, sessionId: unknown) => (typeof sessionId === 'string' ? closeChatPopout(sessionId) : false))
  ipcMain.handle('popout:list', () => openChatPopouts())

  ipcMain.on('overlay:submit', (_, payload: { prompt: string }) => {
    if (!payload || typeof payload.prompt !== 'string' || !payload.prompt.trim()) return
    hideOverlay()
    showMainWindow()
    sendToMainWindow('app:overlay-prompt', { prompt: payload.prompt })
  })
  ipcMain.on('overlay:open-session', (_, sessionId: string) => {
    if (typeof sessionId !== 'string' || !sessionId) return
    hideOverlay()
    showMainWindow()
    sendToMainWindow('app:open-session', sessionId)
  })

  // ─── Window controls (custom frameless title bar) ─────────────────────────────

  ipcMain.handle('window:minimize', () => mainWindow?.minimize())
  ipcMain.handle('window:maximize-toggle', () => {
    if (!mainWindow) return false
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
    return mainWindow.isMaximized()
  })
  ipcMain.handle('window:close', () => mainWindow?.close())
  ipcMain.handle('window:is-maximized', () => mainWindow?.isMaximized() ?? false)
  ipcMain.handle('window:is-fullscreen', () => mainWindow?.isFullScreen() ?? false)
  ipcMain.handle('window:get-bounds', () => mainWindow?.getBounds() ?? { x: 0, y: 0, width: 0, height: 0 })
  ipcMain.on('window:set-bounds', (_, bounds: { x: number; y: number; width: number; height: number }) => {
    mainWindow?.setBounds(bounds)
  })

  ipcMain.handle('app:set-zoom', (e, factor: number) => {
    const f = Math.max(0.6, Math.min(1.4, factor || 1))
    // The window that asked: the main one, or a popped-out chat following the same setting.
    e.sender.setZoomFactor(f)
    refreshPopoutBar(e.sender, getConfig().ui.theme, f)
    return f
  })
}
