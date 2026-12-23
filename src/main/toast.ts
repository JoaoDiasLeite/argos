import { BrowserWindow, screen } from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import { hardenWebContents } from './window-security'
import { NO_TOAST, toastCreated, toastLoaded, toastSend, type ToastMessage } from './toast-outbox-pure'

// Approval toast: a small, always-on-top acrylic flyout shown in the bottom-right
// corner when an agent run needs tool approval while the main window is hidden or
// unfocused (the app lives in the tray). Unlike the quick-launcher overlay it is
// NON-focusable — it must never steal keyboard focus from whatever the user is
// doing — and it does NOT dismiss on blur: it persists until the request is
// answered. Mouse clicks still work on a non-focusable window.

const TOAST_WIDTH = 420
const TOAST_HEIGHT = 160
const MARGIN = 12
const isMac = process.platform === 'darwin'

let toastWindow: BrowserWindow | null = null
// What the page has not been able to take yet: see toast-outbox-pure.ts.
let outbox = NO_TOAST

function deliver(win: BrowserWindow, messages: ToastMessage[]): void {
  for (const m of messages) win.webContents.send(m.channel, ...m.args)
}

function createToastWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: TOAST_WIDTH,
    height: TOAST_HEIGHT,
    show: false,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    // Never grab focus: the user may be typing elsewhere when a run stalls on approval.
    focusable: false,
    alwaysOnTop: true,
    // Acrylic is Windows-only. On macOS a transparent window lets the CSS shell's
    // rounded corners show, and a non-activating panel never activates the app,
    // not even when clicked; acceptFirstMouse makes that first click hit the button
    // instead of only focusing the window. No shadow: it would be computed from
    // whatever was painted when shown (the empty state is fully transparent).
    ...(isMac
      ? { type: 'panel', transparent: true, hasShadow: false, acceptFirstMouse: true }
      : { backgroundMaterial: 'acrylic' as const }),
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true
    }
  })
  toastWindow = win
  outbox = toastCreated()
  if (isMac) {
    // On every Space and over full-screen apps, keeping the Dock icon. Set before the
    // level, which this call can reset.
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    win.setAlwaysOnTop(true, 'pop-up-menu')
  } else {
    // Float above fullscreen apps like a native notification, not just normal windows.
    win.setAlwaysOnTop(true, 'screen-saver')
  }

  // Until the page has loaded it has no listener, so what was sent meanwhile goes out now.
  // (The page also reads back the approvals still on the toast when it mounts.)
  win.webContents.on('did-finish-load', () => {
    if (toastWindow !== win) return
    const r = toastLoaded(outbox)
    outbox = r.box
    deliver(win, r.deliver)
  })
  win.on('closed', () => {
    if (toastWindow !== win) return
    toastWindow = null
    outbox = NO_TOAST
  })

  hardenWebContents(win)

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/toast.html`)
  } else {
    win.loadFile(join(__dirname, '../renderer/toast.html'))
  }
  return win
}

/** Whether `contents` is the toast's page (the window that may answer the approvals it shows). */
export function isToastContents(contents: unknown): boolean {
  return !!toastWindow && !toastWindow.isDestroyed() && contents === toastWindow.webContents
}

/**
 * Create the window ahead of its first use, so the first approval does not wait for a page
 * to load. Called a little after the main window is ready rather than with it, so the two
 * pages do not start together. A no-op if the window already exists.
 */
export function warmToastWindow(): void {
  if (!toastWindow || toastWindow.isDestroyed()) createToastWindow()
}

/** Deliver an event to the toast renderer: held while its page loads, and a request to show
 *  something creates the window if it does not exist yet. A withdrawal never does. */
export function sendToToast(channel: string, payload?: unknown): void {
  if (!toastWindow || toastWindow.isDestroyed()) outbox = NO_TOAST
  const r = toastSend(outbox, { channel, args: [payload] }, channel !== 'approval:resolved')
  if (r.create) createToastWindow()
  outbox = r.box
  if (toastWindow && r.deliver.length > 0) deliver(toastWindow, r.deliver)
}

/** Position bottom-right of the primary display's work area and show WITHOUT stealing focus. */
export function showToast(): void {
  if (!toastWindow || toastWindow.isDestroyed()) createToastWindow()
  const win = toastWindow!
  const { x, y, width, height } = screen.getPrimaryDisplay().workArea
  win.setPosition(
    Math.round(x + width - TOAST_WIDTH - MARGIN),
    Math.round(y + height - TOAST_HEIGHT - MARGIN)
  )
  // showInactive keeps focus on whatever window the user was using.
  win.showInactive()
}

export function hideToast(): void {
  if (toastWindow && !toastWindow.isDestroyed() && toastWindow.isVisible()) {
    toastWindow.hide()
  }
}
