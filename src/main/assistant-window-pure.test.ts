import { describe, expect, it } from 'vitest'
import { SUMMON_HEIGHT, SUMMON_WIDTH, shortcutStep, summonBounds } from './assistant-window-pure'

describe('summonBounds', () => {
  it('centres the window across the work area, in its upper part', () => {
    const b = summonBounds({ x: 0, y: 0, width: 1920, height: 1040 })
    expect(b).toEqual({ x: (1920 - SUMMON_WIDTH) / 2, y: Math.round(1040 * 0.18), width: SUMMON_WIDTH, height: SUMMON_HEIGHT })
  })

  it('follows a display that is not the primary one, with negative coordinates', () => {
    const b = summonBounds({ x: -1280, y: -200, width: 1280, height: 984 })
    expect(b.x).toBe(-1280 + (1280 - SUMMON_WIDTH) / 2)
    expect(b.y).toBe(Math.round(-200 + 984 * 0.18))
  })

  it('stays inside a work area smaller than the window', () => {
    const area = { x: 10, y: 20, width: 400, height: 250 }
    const b = summonBounds(area)
    expect(b.width).toBe(400)
    expect(b.height).toBe(250)
    expect(b.x).toBe(10)
    expect(b.y).toBe(20)
  })

  it('moves up rather than run under the bottom of a short work area', () => {
    const area = { x: 0, y: 0, width: 800, height: 340 }
    const b = summonBounds(area)
    expect(b.y + b.height).toBeLessThanOrEqual(340)
    expect(b.y).toBeGreaterThanOrEqual(0)
  })

  it('gives whole pixels', () => {
    const b = summonBounds({ x: 0.5, y: 0.25, width: 1366.5, height: 767.75 })
    for (const v of Object.values(b)) expect(Number.isInteger(v)).toBe(true)
  })
})

describe('shortcutStep', () => {
  it('keeps the key it already holds, in any spelling', () => {
    expect(shortcutStep('Ctrl+Alt+K', 'Ctrl+Alt+K', 'win32')).toEqual({ kind: 'keep' })
    expect(shortcutStep('Ctrl+Alt+K', 'Alt+Control+k', 'win32')).toEqual({ kind: 'keep' })
    expect(shortcutStep('CommandOrControl+K', 'Ctrl+K', 'win32')).toEqual({ kind: 'keep' })
  })

  it('does nothing when it holds none and none is wanted', () => {
    expect(shortcutStep('', '', 'win32')).toEqual({ kind: 'keep' })
    expect(shortcutStep('', '   ', 'win32')).toEqual({ kind: 'keep' })
  })

  it('lets go of the key it holds when none is wanted (the gate off, or the setting emptied)', () => {
    expect(shortcutStep('Ctrl+Alt+K', '', 'win32')).toEqual({ kind: 'change', unregister: 'Ctrl+Alt+K', register: '' })
  })

  it('swaps one key for another', () => {
    expect(shortcutStep('Ctrl+Alt+K', 'Ctrl+Alt+J', 'win32')).toEqual({ kind: 'change', unregister: 'Ctrl+Alt+K', register: 'Ctrl+Alt+J' })
  })

  it('tries again a key wanted but not held, as one that failed to register last time', () => {
    expect(shortcutStep('', ' Ctrl+Alt+K ', 'win32')).toEqual({ kind: 'change', unregister: '', register: 'Ctrl+Alt+K' })
  })

  it('tells Cmd from Ctrl on macOS', () => {
    expect(shortcutStep('CommandOrControl+K', 'Ctrl+K', 'darwin').kind).toBe('change')
    expect(shortcutStep('CommandOrControl+K', 'Cmd+K', 'darwin').kind).toBe('keep')
  })
})
