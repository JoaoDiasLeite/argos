import { BrowserWindow, globalShortcut, screen, type Display, type WebContents } from 'electron'
import { mkdirSync } from 'fs'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import { hardenWebContents } from './window-security'
import type { AssistantWindows } from './assistant-ipc'
import type { AssistantWindowsWanted } from './assistant-presence-pure'
import { readJsonFile, writeJsonFileAtomic } from './json-file'
import {
  ORB_SIZE,
  SUMMON_HEIGHT,
  SUMMON_WIDTH,
  clampOrb,
  orbDisplay,
  orbIsClick,
  orbPosition,
  parseOrbPlaces,
  shortcutStep,
  summonBounds,
  withOrbPlace,
  type OrbPlaces,
  type Point
} from './assistant-window-pure'

// Argos's windows outside the main one (phase 4): the summon window and the mini orb.
// assistant-ipc.ts decides when, from the gate and the prefs; this file does how.
//
// The summon window is modelled on the quick launcher (overlay.ts): frameless, always on
// top, over full-screen apps, on the display the cursor is on, hidden on blur and on
// Escape (the page sends assistant:summon-hide). It loads only the app's own page,
// assistant.html#summon, with the app's preload, context isolation and no node in the
// page, and it never navigates away (window-security.ts). It asks through assistant:ask
// like the view does, so the one question at a time is shared with the main window, and the
// answer streams back to whichever window asked.
//
// The mini orb is modelled on the companion's pet window: a small transparent square,
// always on top (over full-screen apps on macOS, as a non-activating panel), off the
// taskbar, never focusable, so a click on it never takes focus from what the user is in and
// never blurs the summon window it toggles. It draws only a state colour and a count, never
// text (assistant.html#orb). It is dragged as the pet is: the page says pressed and let go,
// and main moves the window with the cursor in between, with setBounds and its size (a bare
// setPosition grows a transparent window at a fractional scale). A release that did not move
// is a click, and toggles the summon window, which works with or without a shortcut and has
// its own way to the main window. Its place is kept per display in
// userData/assistant/window.json, with the display it was last left on.
//
// Nothing touches electron until a call comes: index.ts builds this before the app is ready.

const isMac = process.platform === 'darwin'

type Hash = 'summon' | 'orb'

function loadPage(win: BrowserWindow, hash: Hash): void {
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/assistant.html#${hash}`)
  } else {
    void win.loadFile(join(__dirname, '../renderer/assistant.html'), { hash })
  }
}

const alive = (win: BrowserWindow | null): win is BrowserWindow => !!win && !win.isDestroyed()

/** How often the cursor is read while the orb is dragged. */
const DRAG_POLL_MS = 16
/** A drag whose release never came (the page went away mid-press) stops after this. */
const DRAG_MAX_MS = 60_000
/** Display changes come in bursts: one look after the last. */
const DISPLAY_SETTLE_MS = 300

export interface AssistantWindowsDeps {
  /** userData/assistant, read when first needed. */
  assistantDir: () => string
}

export function createAssistantWindows(deps: AssistantWindowsDeps): AssistantWindows {
  let summon: BrowserWindow | null = null
  /** The window has painted once: before that, showing it would flash an empty frame. */
  let summonReady = false
  /** A toggle came before the first paint: show it then. */
  let showWhenReady = false
  /** The accelerator this module registered, '' for none. Only ever this one is let go. */
  let registered = ''

  let orb: BrowserWindow | null = null
  let orbDragging: { cursor: Point; window: Point; timer: ReturnType<typeof setInterval>; startAt: number } | null = null
  let displayTimer: ReturnType<typeof setTimeout> | null = null
  let displaysWatched = false

  const createSummon = (): BrowserWindow => {
    const win = new BrowserWindow({
      width: SUMMON_WIDTH,
      height: SUMMON_HEIGHT,
      show: false,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      title: 'Argos',
      // As the launcher: a non-activating panel on macOS, so the app the user was in stays
      // active; acrylic behind the page's own opaque shell elsewhere.
      ...(isMac ? { type: 'panel', transparent: true, hasShadow: true } : { backgroundMaterial: 'acrylic' as const }),
      backgroundColor: '#00000000',
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    if (isMac) {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
      win.setAlwaysOnTop(true, 'pop-up-menu')
    } else {
      win.setAlwaysOnTop(true, 'screen-saver')
    }
    // Gone when focus goes elsewhere, like a flyout. Not while devtools are open: opening
    // them blurs the window.
    win.on('blur', () => {
      if (!win.isDestroyed() && !win.webContents.isDevToolsOpened()) win.hide()
    })
    win.once('ready-to-show', () => {
      summonReady = true
      if (showWhenReady) {
        showWhenReady = false
        showSummon(win)
      }
    })
    win.on('closed', () => {
      if (summon === win) {
        summon = null
        summonReady = false
        showWhenReady = false
      }
    })
    hardenWebContents(win)
    loadPage(win, 'summon')
    return win
  }

  /** On the display the cursor is on, focused: the page puts the caret on the line to ask
   *  when its window gets focus. */
  const showSummon = (win: BrowserWindow): void => {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    win.setBounds(summonBounds(display.workArea))
    if (isMac) {
      // show() activates the app even for a panel; showInactive() then focus() makes it key
      // without activating, as the launcher does.
      win.showInactive()
      win.focus()
      win.invalidateShadow()
    } else {
      win.show()
      win.focus()
    }
  }

  const hideSummon = (): void => {
    if (alive(summon) && summon.isVisible()) summon.hide()
    showWhenReady = false
  }

  const toggleSummon = (): void => {
    if (!alive(summon)) {
      summon = createSummon()
      summonReady = false
    }
    const win = summon
    if (win.isVisible()) {
      win.hide()
      return
    }
    if (!summonReady) {
      // The first press: show it once it has painted.
      showWhenReady = true
      return
    }
    showSummon(win)
  }

  const destroySummon = (): void => {
    showWhenReady = false
    if (alive(summon)) summon.destroy()
    summon = null
    summonReady = false
  }

  // ─── The mini orb ──────────────────────────────────────────────────────────

  const placesFile = (): string => join(deps.assistantDir(), 'window.json')

  const readRaw = (): Record<string, unknown> => {
    try {
      const r = readJsonFile(placesFile())
      return typeof r === 'object' && r !== null && !Array.isArray(r) ? (r as Record<string, unknown>) : {}
    } catch {
      // None yet, or unreadable: the default corner.
      return {}
    }
  }

  const readPlaces = (): OrbPlaces => parseOrbPlaces(readRaw())

  const savePlace = (display: number, pos: Point): void => {
    try {
      const raw = readRaw()
      mkdirSync(deps.assistantDir(), { recursive: true })
      writeJsonFileAtomic(placesFile(), { ...raw, orb: withOrbPlace(parseOrbPlaces(raw), display, pos) })
    } catch (err: unknown) {
      console.warn('[assistant] could not save the orb position:', err instanceof Error ? err.message : String(err))
    }
  }

  const moveOrb = (win: BrowserWindow, pos: Point): void => {
    win.setBounds({ x: Math.round(pos.x), y: Math.round(pos.y), width: ORB_SIZE, height: ORB_SIZE })
  }

  const displayOf = (win: BrowserWindow): Display => {
    const b = win.getBounds()
    return screen.getDisplayNearestPoint({ x: b.x + b.width / 2, y: b.y + b.height / 2 })
  }

  /** Where the orb goes now: the display it was last left on (else the primary), its place there. */
  const placeOrb = (win: BrowserWindow): void => {
    const places = readPlaces()
    const display = orbDisplay(places, screen.getAllDisplays(), screen.getPrimaryDisplay())
    moveOrb(win, orbPosition(places.positions[String(display.id)], display.workArea))
  }

  /** Over every other window, as the pet: again on each show, since AppKit can drop it. */
  const floatOrb = (win: BrowserWindow): void => {
    if (isMac) {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
      win.setAlwaysOnTop(true, 'pop-up-menu')
    } else {
      win.setAlwaysOnTop(true, 'screen-saver')
    }
  }

  const stopDrag = (): { cursor: Point } | null => {
    if (!orbDragging) return null
    clearInterval(orbDragging.timer)
    const { cursor } = orbDragging
    orbDragging = null
    return { cursor }
  }

  /** A monitor unplugged or rescaled: an orb left off every work area comes back onto one. */
  const settleDisplays = (): void => {
    displayTimer = null
    if (!alive(orb) || orbDragging) return
    const b = orb.getBounds()
    const pos = clampOrb({ x: b.x, y: b.y }, displayOf(orb).workArea)
    if (pos.x !== b.x || pos.y !== b.y || b.width !== ORB_SIZE || b.height !== ORB_SIZE) moveOrb(orb, pos)
  }
  const onDisplays = (): void => {
    if (displayTimer) clearTimeout(displayTimer)
    displayTimer = setTimeout(settleDisplays, DISPLAY_SETTLE_MS)
  }
  const watchDisplays = (on: boolean): void => {
    if (on === displaysWatched) return
    displaysWatched = on
    if (on) {
      screen.on('display-added', onDisplays)
      screen.on('display-removed', onDisplays)
      screen.on('display-metrics-changed', onDisplays)
    } else {
      screen.removeListener('display-added', onDisplays)
      screen.removeListener('display-removed', onDisplays)
      screen.removeListener('display-metrics-changed', onDisplays)
      if (displayTimer) clearTimeout(displayTimer)
      displayTimer = null
    }
  }

  const createOrb = (): BrowserWindow => {
    const win = new BrowserWindow({
      width: ORB_SIZE,
      height: ORB_SIZE,
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      // Never takes focus: a click must not blur the summon window it toggles, nor the app
      // the user is typing in.
      focusable: false,
      alwaysOnTop: true,
      title: 'Argos',
      backgroundColor: '#00000000',
      // A non-activating panel on macOS; the first click on an inactive Argos reaches the orb.
      ...(isMac ? { type: 'panel', acceptFirstMouse: true } : {}),
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    floatOrb(win)
    placeOrb(win)
    // The page's own <title> would rename the window; it stays "Argos".
    win.on('page-title-updated', (e) => e.preventDefault())
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return
      floatOrb(win)
      win.showInactive()
    })
    win.on('closed', () => {
      if (orb === win) {
        stopDrag()
        orb = null
        watchDisplays(false)
      }
    })
    hardenWebContents(win)
    loadPage(win, 'orb')
    watchDisplays(true)
    return win
  }

  const destroyOrb = (): void => {
    stopDrag()
    watchDisplays(false)
    if (alive(orb)) orb.destroy()
    orb = null
  }

  const dragStep = (): void => {
    if (!orbDragging) return
    if (!alive(orb) || Date.now() - orbDragging.startAt > DRAG_MAX_MS) {
      stopDrag()
      return
    }
    const c = screen.getCursorScreenPoint()
    moveOrb(orb, { x: orbDragging.window.x + c.x - orbDragging.cursor.x, y: orbDragging.window.y + c.y - orbDragging.cursor.y })
  }

  const orbDrag = (sender: WebContents, phase: 'start' | 'end' | 'cancel'): void => {
    if (!alive(orb) || sender !== orb.webContents) return
    if (phase === 'start') {
      stopDrag()
      const [x, y] = orb.getPosition()
      orbDragging = {
        cursor: screen.getCursorScreenPoint(),
        window: { x, y },
        timer: setInterval(dragStep, DRAG_POLL_MS),
        startAt: Date.now()
      }
      return
    }
    const began = stopDrag()
    if (!began) return
    if (phase === 'end' && orbIsClick(began.cursor, screen.getCursorScreenPoint())) {
      toggleSummon()
      return
    }
    // Dropped, maybe on another display: kept inside its work area, and remembered there.
    const d = displayOf(orb)
    const b = orb.getBounds()
    const pos = clampOrb({ x: b.x, y: b.y }, d.workArea)
    moveOrb(orb, pos)
    savePlace(d.id, pos)
  }

  const syncOrb = (want: boolean): void => {
    if (!want) {
      destroyOrb()
      return
    }
    // Already up: a prefs save must not rebuild it or move it.
    if (alive(orb)) return
    try {
      orb = createOrb()
    } catch (err: unknown) {
      orb = null
      watchDisplays(false)
      console.warn('[assistant] could not open the orb:', err instanceof Error ? err.message : String(err))
    }
  }

  const setShortcut = (wanted: string): string => {
    const step = shortcutStep(registered, wanted)
    if (step.kind === 'keep') return registered
    if (step.unregister) {
      try {
        globalShortcut.unregister(step.unregister)
      } catch {
        // Best effort: it is going either way.
      }
      registered = ''
    }
    if (!step.register) return ''
    try {
      // The prefs take free text: an accelerator electron cannot parse throws, one another
      // app holds returns false. Either way, no shortcut, and Settings says so.
      if (globalShortcut.register(step.register, toggleSummon)) registered = step.register
    } catch {
      registered = ''
    }
    return registered
  }

  return {
    sync(want: AssistantWindowsWanted): string {
      if (!want.gateOn) {
        setShortcut('')
        destroySummon()
        destroyOrb()
        return ''
      }
      syncOrb(want.miniOrb)
      return setShortcut(want.summonShortcut)
    },
    toggleSummon,
    hideSummon,
    presenceTargets(): readonly WebContents[] {
      return [summon, orb].flatMap((w) => (alive(w) && !w.webContents.isDestroyed() ? [w.webContents] : []))
    },
    orbDrag,
    isSummon(contents: WebContents): boolean {
      return alive(summon) && contents === summon.webContents
    }
  }
}
