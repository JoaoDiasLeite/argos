import { describe, expect, it } from 'vitest'
import {
  CRASH_RELOAD_WINDOW_MS,
  TITLE_BAR_HEIGHT,
  crashReload,
  popoutTerminalTarget,
  mainWindowCloseAction,
  microphoneAccessFromStatus,
  microphoneSettingsUrl,
  shouldStartHidden,
  trafficLightPosition
} from './main-window-pure'

describe('trafficLightPosition', () => {
  it('centres the buttons on the title bar', () => {
    expect(trafficLightPosition(TITLE_BAR_HEIGHT)).toEqual({ x: 14, y: 11 })
    expect(trafficLightPosition(40)).toEqual({ x: 14, y: 13 })
  })
  it('never goes above the window', () => {
    expect(trafficLightPosition(8).y).toBe(0)
  })
})

describe('shouldStartHidden', () => {
  const base = { argv: ['argos'], openedAtLogin: false, startMinimized: false, isDev: false }
  it('shows by default', () => expect(shouldStartHidden(base)).toBe(false))
  it('hides on --hidden', () => expect(shouldStartHidden({ ...base, argv: ['argos', '--hidden'] })).toBe(true))
  it('hides when macOS opened it at login', () => expect(shouldStartHidden({ ...base, openedAtLogin: true })).toBe(true))
  it('honours start minimized outside dev only', () => {
    expect(shouldStartHidden({ ...base, startMinimized: true })).toBe(true)
    expect(shouldStartHidden({ ...base, startMinimized: true, isDev: true })).toBe(false)
  })
})

describe('mainWindowCloseAction', () => {
  const win = { platform: 'win32' as const, isQuitting: false, hasTray: true, isDev: false, closeToTray: true }
  it('lets a quit in progress through', () => {
    expect(mainWindowCloseAction({ ...win, isQuitting: true })).toBe('proceed')
    expect(mainWindowCloseAction({ ...win, platform: 'darwin', isQuitting: true })).toBe('proceed')
  })
  it('hides to the tray on Windows only with a tray and the preference on', () => {
    expect(mainWindowCloseAction(win)).toBe('hide')
    expect(mainWindowCloseAction({ ...win, hasTray: false })).toBe('quit')
    expect(mainWindowCloseAction({ ...win, closeToTray: false })).toBe('quit')
    expect(mainWindowCloseAction({ ...win, platform: 'linux', closeToTray: false })).toBe('quit')
  })
  it('always hides on macOS, tray or not', () => {
    const mac = { ...win, platform: 'darwin' as const }
    expect(mainWindowCloseAction(mac)).toBe('hide')
    expect(mainWindowCloseAction({ ...mac, hasTray: false, closeToTray: false })).toBe('hide')
  })
  it('quits a dev instance everywhere', () => {
    expect(mainWindowCloseAction({ ...win, isDev: true })).toBe('quit')
    expect(mainWindowCloseAction({ ...win, platform: 'darwin', isDev: true })).toBe('quit')
  })
})

describe('microphone access', () => {
  it('passes final answers through and asks on not-determined', () => {
    expect(microphoneAccessFromStatus('granted')).toBe('granted')
    expect(microphoneAccessFromStatus('denied')).toBe('denied')
    expect(microphoneAccessFromStatus('restricted')).toBe('restricted')
    expect(microphoneAccessFromStatus('not-determined')).toBeNull()
    expect(microphoneAccessFromStatus('unknown')).toBe('unsupported')
  })
  it('opens the right settings page', () => {
    expect(microphoneSettingsUrl('darwin')).toContain('Privacy_Microphone')
    expect(microphoneSettingsUrl('win32')).toBe('ms-settings:privacy-microphone')
    expect(microphoneSettingsUrl('linux')).toBeNull()
  })
})

describe('crashReload', () => {
  it('reloads a crashed page and remembers when', () => {
    expect(crashReload('crashed', [], 1000)).toEqual({ reload: true, times: [1000] })
    expect(crashReload('oom', [1000], 2000)).toEqual({ reload: true, times: [1000, 2000] })
  })

  it('does not reload a page that closed on its own', () => {
    expect(crashReload('clean-exit', [], 1000).reload).toBe(false)
  })

  it('stops after a few crashes in a short time, and reloads again once they are old', () => {
    const times = [0, 1000, 2000]
    expect(crashReload('crashed', times, 3000)).toEqual({ reload: false, times })
    expect(crashReload('crashed', times, CRASH_RELOAD_WINDOW_MS + 1500)).toEqual({ reload: true, times: [2000, CRASH_RELOAD_WINDOW_MS + 1500] })
  })
})

describe('popoutTerminalTarget', () => {
  it('sends a terminal event only to the pop-out of the terminal it names', () => {
    expect(popoutTerminalTarget('terminal:data', { id: 't1', data: 'x' })).toBe('t1')
    expect(popoutTerminalTarget('terminal:exit', { id: 't2', exitCode: 0 })).toBe('t2')
  })

  it('falls back to every pop-out when the event names no terminal', () => {
    expect(popoutTerminalTarget('terminal:data', { data: 'x' })).toBe('all')
    expect(popoutTerminalTarget('terminal:data', null)).toBe('all')
  })

  it('sends nothing else to the pop-outs', () => {
    expect(popoutTerminalTarget('agent:approval-request', { id: 't1' })).toBeNull()
  })
})
