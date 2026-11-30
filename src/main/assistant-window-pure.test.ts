import { describe, expect, it } from 'vitest'
import {
  ORB_SIZE,
  SUMMON_HEIGHT,
  SUMMON_WIDTH,
  clampOrb,
  defaultOrbPosition,
  orbDisplay,
  orbIsClick,
  orbPosition,
  parseOrbPlaces,
  shortcutStep,
  summonBounds,
  withOrbPlace
} from './assistant-window-pure'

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

describe('the mini orb', () => {
  const area = { x: 0, y: 0, width: 1920, height: 1040 }

  it('sits in the bottom-right corner by default, inside the work area', () => {
    const p = defaultOrbPosition(area)
    expect(p.x + ORB_SIZE).toBeLessThanOrEqual(1920)
    expect(p.y + ORB_SIZE).toBeLessThanOrEqual(1040)
    expect(p.x).toBeGreaterThan(1920 - 2 * ORB_SIZE)
    expect(p.y).toBeGreaterThan(1040 - 2 * ORB_SIZE)
  })

  it('clamps a place off the work area back onto it, on a display left of the primary', () => {
    const left = { x: -1280, y: -200, width: 1280, height: 984 }
    expect(clampOrb({ x: 50, y: -900 }, left)).toEqual({ x: -ORB_SIZE, y: -200 })
    expect(clampOrb({ x: -5000, y: 5000 }, left)).toEqual({ x: -1280, y: -200 + 984 - ORB_SIZE })
    expect(clampOrb({ x: -700.6, y: 100.4 }, left)).toEqual({ x: -701, y: 100 })
  })

  it('keeps the top-left corner when the work area is smaller than the orb', () => {
    expect(clampOrb({ x: 30, y: 30 }, { x: 10, y: 20, width: 40, height: 40 })).toEqual({ x: 10, y: 20 })
  })

  it('restores a saved place, clamped, else the default', () => {
    expect(orbPosition({ x: 100, y: 200 }, area)).toEqual({ x: 100, y: 200 })
    expect(orbPosition({ x: 1900, y: 1030 }, area)).toEqual({ x: 1920 - ORB_SIZE, y: 1040 - ORB_SIZE })
    expect(orbPosition(undefined, area)).toEqual(defaultOrbPosition(area))
    expect(orbPosition({ x: NaN, y: 3 }, area)).toEqual(defaultOrbPosition(area))
  })

  it('tells a click from a drag by how far the cursor went', () => {
    expect(orbIsClick({ x: 10, y: 10 }, { x: 10, y: 10 })).toBe(true)
    expect(orbIsClick({ x: 10, y: 10 }, { x: 13, y: 12 })).toBe(true)
    expect(orbIsClick({ x: 10, y: 10 }, { x: 20, y: 10 })).toBe(false)
  })

  it('reads the places file field by field', () => {
    expect(parseOrbPlaces(null)).toEqual({ positions: {} })
    expect(parseOrbPlaces({ orb: [] })).toEqual({ positions: {} })
    expect(
      parseOrbPlaces({
        orb: { display: 7, positions: { '7': { x: 1.4, y: 2 }, '-3': { x: -10, y: 5 }, bad: { x: 1, y: 1 }, '9': { x: 'a', y: 1 }, '8': null } }
      })
    ).toEqual({ display: 7, positions: { '7': { x: 1, y: 2 }, '-3': { x: -10, y: 5 } } })
    expect(parseOrbPlaces({ orb: { display: 'x', positions: 3 } })).toEqual({ positions: {} })
  })

  it('remembers a drop per display and the display it was left on', () => {
    const a = withOrbPlace({ positions: {} }, 1, { x: 10, y: 20 })
    const b = withOrbPlace(a, 2, { x: 30.6, y: 40 })
    expect(b).toEqual({ display: 2, positions: { '1': { x: 10, y: 20 }, '2': { x: 31, y: 40 } } })
    expect(withOrbPlace(b, 1, { x: 0, y: 0 }).positions['2']).toEqual({ x: 31, y: 40 })
  })

  it('keeps a bounded number of displays, always the one just dropped on', () => {
    let p = { positions: {} } as ReturnType<typeof parseOrbPlaces>
    for (let i = 0; i < 40; i++) p = withOrbPlace(p, i, { x: i, y: i })
    expect(Object.keys(p.positions).length).toBeLessThanOrEqual(16)
    expect(p.positions['39']).toEqual({ x: 39, y: 39 })
  })

  it('shows on the display it was left on while it is plugged in, else the primary', () => {
    const one = { id: 1 }
    const two = { id: 2 }
    expect(orbDisplay({ display: 2, positions: {} }, [one, two], one)).toBe(two)
    expect(orbDisplay({ display: 3, positions: {} }, [one, two], one)).toBe(one)
    expect(orbDisplay({ positions: {} }, [one, two], one)).toBe(one)
  })
})
