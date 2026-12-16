import { describe, it, expect } from 'vitest'
import { WindowShells, connectBringsVpnUp, serverWindowShellId } from './server-window-pure'

describe('the shell of a server window', () => {
  const WEB01 = { window: 'web01' }
  const DB02 = { window: 'db02' }
  const MAIN = { window: 'main' }
  const own = serverWindowShellId('web01')

  it('is the login shell of its own server, under the id main gives it', () => {
    const shells = new WindowShells<object>()
    expect(shells.claim(WEB01, 'web01', own, undefined, undefined)).toBe(true)
    expect(shells.ownerOf(own)).toBe(WEB01)
    // Another id: a shell of the main window, another server's, or one made up.
    for (const id of ['remoteterm_web01_1', serverWindowShellId('db02'), 'anything', '', 7, null, undefined]) {
      expect(shells.claim(WEB01, 'web01', id, undefined, undefined), String(id)).toBe(false)
    }
    // Never a container's shell or its logs.
    expect(shells.claim(WEB01, 'web01', own, { runtime: 'docker', sudo: false, id: 'c1' }, undefined)).toBe(false)
    expect(shells.claim(WEB01, 'web01', own, undefined, { tail: 100 })).toBe(false)
    expect(shells.claim(WEB01, 'web01', own, null, undefined)).toBe(false)
  })

  it('is written to, resized and ended by its own window only', () => {
    const shells = new WindowShells<object>()
    shells.claim(WEB01, 'web01', own, undefined, undefined)
    shells.claim(DB02, 'db02', serverWindowShellId('db02'), undefined, undefined)
    expect(shells.mayUse(WEB01, true, own)).toBe(true)
    expect(shells.mayUse(DB02, true, own)).toBe(false)
    // Not a shell of the main window either, whatever its id.
    expect(shells.mayUse(WEB01, true, 'remoteterm_web01_1')).toBe(false)
    expect(shells.mayUse(WEB01, true, undefined)).toBe(false)
    // The main window acts on any shell, as before.
    expect(shells.mayUse(MAIN, false, own)).toBe(true)
    expect(shells.mayUse(MAIN, false, 'remoteterm_web01_1')).toBe(true)
  })

  it('sends its events to that window, and a main-window shell has no owner', () => {
    const shells = new WindowShells<object>()
    shells.claim(WEB01, 'web01', own, undefined, undefined)
    expect(shells.claim(MAIN, null, 'remoteterm_web01_1', undefined, undefined)).toBe(true)
    expect(shells.claim(MAIN, null, 'ctr_1', { runtime: 'docker', sudo: false, id: 'c1' }, { tail: 100 })).toBe(true)
    expect(shells.ownerOf(own)).toBe(WEB01)
    expect(shells.ownerOf('remoteterm_web01_1')).toBeUndefined()
    expect(shells.ownerOf('ctr_1')).toBeUndefined()
  })

  it('ends with its window, and only its own', () => {
    const shells = new WindowShells<object>()
    const other = serverWindowShellId('db02')
    shells.claim(WEB01, 'web01', own, undefined, undefined)
    shells.claim(DB02, 'db02', other, undefined, undefined)
    expect(shells.releaseOwnedBy(WEB01)).toEqual([own])
    expect(shells.ownerOf(own)).toBeUndefined()
    expect(shells.mayUse(WEB01, true, own)).toBe(false)
    expect(shells.ownerOf(other)).toBe(DB02)
    expect(shells.releaseOwnedBy(WEB01)).toEqual([])
  })

  it('is forgotten when the window ends it, and when the main window takes the id', () => {
    const shells = new WindowShells<object>()
    shells.claim(WEB01, 'web01', own, undefined, undefined)
    shells.release(own)
    expect(shells.ownerOf(own)).toBeUndefined()
    shells.claim(WEB01, 'web01', own, undefined, undefined)
    shells.claim(MAIN, null, own, undefined, undefined)
    expect(shells.ownerOf(own)).toBeUndefined()
    expect(shells.mayUse(WEB01, true, own)).toBe(false)
  })

  it('has an id that fits a terminal id and differs per server', () => {
    expect(own).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(own.startsWith('remoteterm_')).toBe(false)
    expect(own.startsWith('wslterm_')).toBe(false)
    expect(serverWindowShellId('db02')).not.toBe(own)
  })
})

describe('connectBringsVpnUp', () => {
  it('only from the main window, when asked outright', () => {
    expect(connectBringsVpnUp(true, { vpnUp: true })).toBe(true)
    // A server's own window, or any other: a plain connect.
    expect(connectBringsVpnUp(false, { vpnUp: true })).toBe(false)
    for (const opts of [undefined, null, {}, { vpnUp: 'true' }, { vpnUp: 1 }, 'vpnUp', true]) {
      expect(connectBringsVpnUp(true, opts), JSON.stringify(opts)).toBe(false)
    }
  })
})
