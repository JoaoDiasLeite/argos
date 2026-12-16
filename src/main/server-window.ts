import { app, BrowserWindow, screen, type Rectangle } from 'electron'
import * as fs from 'fs'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import { hardenWebContents } from './window-security'
import { readJsonFile, writeJsonFileAtomic } from './json-file'

// A server opened in a window of its own (experimental features), so it can sit on another
// monitor: the same session view the main window shows, with a shell of its own on the
// server's connection. One window per server. The window is bound to that server here, when
// main opens it: window-trust-pure.ts refuses it any other server's files, shell or readings,
// and everything that approves, stores a secret or starts an intervention stays in the main
// window. Bounds are remembered per server, across launches.

const windows = new Map<string, BrowserWindow>()

function boundsPath(): string {
  return join(app.getPath('userData'), 'server-window-bounds.json')
}

function loadBounds(): Record<string, Rectangle> {
  try {
    const p = boundsPath()
    if (!fs.existsSync(p)) return {}
    const raw = readJsonFile<Record<string, Rectangle>>(p)
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

function saveBounds(hostId: string, bounds: Rectangle): void {
  try {
    const all = loadBounds()
    all[hostId] = bounds
    writeJsonFileAtomic(boundsPath(), all)
  } catch {
    // A position we can't remember just opens at the default size next time.
  }
}

/** Saved bounds, only when they still land on a connected display. */
function restoredBounds(hostId: string): Rectangle | undefined {
  const b = loadBounds()[hostId]
  if (!b || ![b.x, b.y, b.width, b.height].every((n) => typeof n === 'number' && Number.isFinite(n))) return undefined
  const onScreen = screen.getAllDisplays().some((d) => {
    const a = d.workArea
    return b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y
  })
  return onScreen ? b : undefined
}

/**
 * Opens the server's window, or brings its existing one forward. `title` is the server's
 * name as main has it saved. `onClosed` runs once the window is gone, with its web contents
 * (to end the shells it opened) and the server it was on.
 */
export function openServerWindow(
  hostId: string,
  title: string,
  backgroundColor: string,
  onClosed: (hostId: string, contents: Electron.WebContents) => void
): void {
  const open = windows.get(hostId)
  if (open && !open.isDestroyed()) {
    if (open.isMinimized()) open.restore()
    open.focus()
    return
  }
  const bounds = restoredBounds(hostId)
  const win = new BrowserWindow({
    ...(bounds ?? { width: 1180, height: 760 }),
    minWidth: 720,
    minHeight: 420,
    title,
    autoHideMenuBar: true,
    backgroundColor,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true
    }
  })
  const contents = win.webContents
  windows.set(hostId, win)
  hardenWebContents(win)
  win.once('ready-to-show', () => win.show())
  // The page title would otherwise replace the server's name with the HTML one.
  win.on('page-title-updated', (e) => e.preventDefault())
  win.on('close', () => {
    if (!win.isMinimized() && !win.isMaximized()) saveBounds(hostId, win.getBounds())
  })
  win.on('closed', () => {
    if (windows.get(hostId) === win) windows.delete(hostId)
    onClosed(hostId, contents)
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/server.html`)
  } else {
    win.loadFile(join(__dirname, '../renderer/server.html'))
  }
}

/** The server a window is bound to, or null when the sender is not a server window. */
export function serverWindowHost(sender: unknown): string | null {
  for (const [hostId, win] of windows) if (!win.isDestroyed() && win.webContents === sender) return hostId
  return null
}

/** Whether that server has a window open: its connection is in use even with no tab left. */
export function hasServerWindow(hostId: string): boolean {
  const win = windows.get(hostId)
  return !!win && !win.isDestroyed()
}

/** The servers with a window open, for a main window that reloads. */
export function openServerWindows(): string[] {
  return [...windows.keys()].filter(hasServerWindow)
}

/** Closes a server's window: the server was deleted, or the experimental features went off. */
export function closeServerWindow(hostId: string): boolean {
  const win = windows.get(hostId)
  if (!win || win.isDestroyed()) return false
  win.close()
  return true
}

/** Every live server window, for the events they all follow (theme, language). */
export function serverWindows(): BrowserWindow[] {
  return [...windows.values()].filter((w) => !w.isDestroyed())
}
