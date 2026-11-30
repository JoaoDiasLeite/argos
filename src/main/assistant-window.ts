import { BrowserWindow, globalShortcut, screen, type WebContents } from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import { hardenWebContents } from './window-security'
import type { AssistantWindows } from './assistant-ipc'
import type { AssistantWindowsWanted } from './assistant-presence-pure'
import { SUMMON_HEIGHT, SUMMON_WIDTH, shortcutStep, summonBounds } from './assistant-window-pure'

// Argos's windows outside the main one (phase 4): the summon window, and later the mini orb
// (4.6). assistant-ipc.ts decides when, from the gate and the prefs; this file does how.
//
// The summon window is modelled on the quick launcher (overlay.ts): frameless, always on
// top, over full-screen apps, on the display the cursor is on, hidden on blur and on
// Escape (the page sends assistant:summon-hide). It loads only the app's own page,
// assistant.html#summon, with the app's preload, context isolation and no node in the
// page, and it never navigates away (window-security.ts). It asks through assistant:ask
// like the view does, so the one question at a time is shared with the main window, and the
// answer streams back to whichever window asked.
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

export function createAssistantWindows(): AssistantWindows {
  let summon: BrowserWindow | null = null
  /** The window has painted once: before that, showing it would flash an empty frame. */
  let summonReady = false
  /** A toggle came before the first paint: show it then. */
  let showWhenReady = false
  /** The accelerator this module registered, '' for none. Only ever this one is let go. */
  let registered = ''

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
        // The mini orb (4.6) goes here too.
        return ''
      }
      // want.miniOrb: the mini orb comes in 4.6; until then the setting is only kept.
      return setShortcut(want.summonShortcut)
    },
    toggleSummon,
    hideSummon,
    presenceTargets(): readonly WebContents[] {
      return alive(summon) && !summon.webContents.isDestroyed() ? [summon.webContents] : []
    }
  }
}
