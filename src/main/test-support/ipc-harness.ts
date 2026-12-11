/**
 * A stand-in for Electron's IPC, for tests that register a real `*-ipc.ts` module and call
 * its handlers the way a window would, without Electron.
 *
 * One harness per test file (vitest loads each file in its own module registry), shared by
 * the test and the mocks it installs:
 *
 *   vi.mock('electron', async () => (await import('./test-support/ipc-harness')).fakeElectron({ userData: dir }))
 *   vi.mock('./main-window', async () => (await import('./test-support/ipc-harness')).fakeMainWindow())
 *
 * The registrar gets the app's own trust guard (window-trust-pure.ts) before anything
 * registers, as index.ts installs it, so a test that calls from the toast or another window
 * goes through the real guard. Which window a sender is comes from this harness: the
 * mapping from a live BrowserWindow to its kind (main-window.ts) is not exercised here.
 *
 * Arguments, answers and pushes are copied with structuredClone, as Electron serialises
 * them: an answer that cannot cross the bridge fails here too, and a test that reads a value
 * back reads a copy, never the object main keeps.
 */
import { guardRegistrar, type IpcRegistrar, type WindowKind } from '../window-trust-pure'

type Listener = (event: { sender: unknown }, ...args: unknown[]) => unknown

/** A window's webContents as far as main's pushes go: what was sent to it, in order. */
export interface FakeSender {
  readonly kind: WindowKind
  readonly sent: { channel: string; args: unknown[] }[]
  send(channel: string, ...args: unknown[]): void
  /** The payloads pushed to this window on `channel`, oldest first. */
  received(channel: string): unknown[]
}

export interface FakeWindow {
  readonly webContents: FakeSender
  destroyed: boolean
  isDestroyed(): boolean
}

function makeSender(kind: WindowKind): FakeSender {
  const sent: { channel: string; args: unknown[] }[] = []
  return {
    kind,
    sent,
    send(channel, ...args) {
      sent.push({ channel, args: structuredClone(args) })
    },
    received(channel) {
      return sent.filter((s) => s.channel === channel).map((s) => s.args[0])
    }
  }
}

function makeWindow(kind: WindowKind): FakeWindow {
  return {
    webContents: makeSender(kind),
    destroyed: false,
    isDestroyed() {
      return this.destroyed
    }
  }
}

/** The windows a test can call from: the main one, the approvals toast, and any other (pill, pet, pop-out). */
export const windows = {
  main: makeWindow('main'),
  toast: makeWindow('toast'),
  other: makeWindow('other')
}

/** Windows opened by a test besides the three above, e.g. one already closed. */
const extraWindows: FakeWindow[] = []

export function openWindow(kind: WindowKind = 'other'): FakeWindow {
  const w = makeWindow(kind)
  extraWindows.push(w)
  return w
}

function allWindows(): FakeWindow[] {
  return [windows.main, windows.toast, windows.other, ...extraWindows]
}

/** Which window a sender is; what the guard and the handlers both ask. */
export function windowKindOf(sender: unknown): WindowKind {
  return allWindows().find((w) => w.webContents === sender)?.webContents.kind ?? 'other'
}

// ─── The registrar ───────────────────────────────────────────────────────────

const handlers = new Map<string, Listener>()
const listeners = new Map<string, Listener[]>()

const registrar: IpcRegistrar & {
  removeHandler(channel: string): void
  removeListener(channel: string, listener: Listener): unknown
  removeAllListeners(channel?: string): unknown
} = {
  handle(channel, listener) {
    // Electron throws on a second handler for a channel; so does this.
    if (handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`)
    handlers.set(channel, listener)
  },
  on(channel, listener) {
    listeners.set(channel, [...(listeners.get(channel) ?? []), listener])
    return registrar
  },
  removeHandler(channel) {
    handlers.delete(channel)
  },
  removeListener(channel, listener) {
    listeners.set(channel, (listeners.get(channel) ?? []).filter((l) => l !== listener))
    return registrar
  },
  removeAllListeners(channel) {
    if (channel) listeners.delete(channel)
    else listeners.clear()
    return registrar
  }
}

// The app installs the guard once, before any module registers (index.ts, registerAllIpc).
guardRegistrar(registrar, windowKindOf)

/** The channels registered with `handle`, for a test that checks what a module serves. */
export function handledChannels(): string[] {
  return [...handlers.keys()]
}

/** A window's side of the bridge: invoke a handler, or send to the `on` listeners. */
export interface IpcCaller {
  /** As ipcRenderer.invoke: the handler's answer, or a rejection when it throws or none is registered. */
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  /** As ipcRenderer.send: every listener on the channel runs; nothing comes back. */
  send(channel: string, ...args: unknown[]): void
}

export function from(window: FakeWindow): IpcCaller {
  const event = (): { sender: unknown } => ({ sender: window.webContents })
  return {
    // async, so a handler that throws rejects (as in Electron) while still running in call order.
    async invoke(channel, ...args) {
      const handler = handlers.get(channel)
      if (!handler) throw new Error(`No handler registered for '${channel}'`)
      return structuredClone(await handler(event(), ...structuredClone(args)))
    },
    send(channel, ...args) {
      for (const l of listeners.get(channel) ?? []) l(event(), ...structuredClone(args))
    }
  }
}

/** Calls from the main window, the usual caller. */
export const invoke = (channel: string, ...args: unknown[]): Promise<unknown> => from(windows.main).invoke(channel, ...args)

// ─── Module fakes ────────────────────────────────────────────────────────────

/** What Electron hands main: this registrar as ipcMain, these windows as BrowserWindow's. */
export function fakeElectron(opts: { userData: string }): Record<string, unknown> {
  return {
    ipcMain: registrar,
    BrowserWindow: { getAllWindows: () => allWindows() },
    app: {
      getPath: () => opts.userData,
      getVersion: () => '0.0.0',
      getAppPath: () => opts.userData,
      isPackaged: false,
      accessibilitySupportEnabled: false,
      on: () => undefined
    },
    nativeTheme: { shouldUseDarkColors: true, on: () => undefined }
  }
}

/** What a test sets about the windows: whether the main one is away (the toast then shows approvals). */
export const windowState = { mainWindowInactive: false, toastShown: false }

/** main-window.ts's pushes and window kinds, against the fake windows (it loads half of main). */
export function fakeMainWindow(): Record<string, unknown> {
  return {
    senderWindowKind: windowKindOf,
    sendToMainWindow: (channel: string, payload?: unknown) => {
      if (!windows.main.isDestroyed()) windows.main.webContents.send(channel, payload)
    },
    send: (channel: string, payload: unknown) => windows.main.webContents.send(channel, payload),
    mainWindowInactive: () => windowState.mainWindowInactive,
    flagAttention: () => undefined,
    installApplicationMenu: () => undefined
  }
}

/** toast.ts's pushes, against the fake toast window. */
export function fakeToast(): Record<string, unknown> {
  return {
    sendToToast: (channel: string, payload?: unknown) => windows.toast.webContents.send(channel, payload),
    showToast: () => {
      windowState.toastShown = true
    },
    hideToast: () => {
      windowState.toastShown = false
    },
    isToastContents: (sender: unknown) => sender === windows.toast.webContents
  }
}
