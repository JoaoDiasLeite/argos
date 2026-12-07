import { describe, it, expect } from 'vitest'
import { ConnectionHolds, opsRunHold, REMOTE_SESSION_HOLD } from './ssh-holds-pure'

/** A pool stand-in: which hosts have a live connection, which were ended, who rides whom. */
function pool(live: string[] = ['web']) {
  const open = new Set(live)
  const ended: string[] = []
  const riders = new Map<string, number>()
  const holds = new ConnectionHolds({
    end: (h) => {
      ended.push(h)
      open.delete(h)
    },
    riders: (h) => riders.get(h) ?? 0
  })
  return { holds, open, ended, riders }
}

const RUN = opsRunHold('run-1')

describe('ConnectionHolds', () => {
  it('closing the last tab while an ops run holds the host keeps the connection, and the run end ends it', () => {
    const { holds, open, ended } = pool()
    holds.acquire('web', REMOTE_SESSION_HOLD)
    holds.acquire('web', RUN)

    expect(holds.closeTabs('web')).toBe(false)
    expect(open.has('web')).toBe(true)
    expect(holds.holders('web')).toEqual([RUN])

    expect(holds.releaseOwner(RUN)).toBe(1)
    expect(ended).toEqual(['web'])
    expect(holds.isHeld('web')).toBe(false)
  })

  it('closing the last tab with nothing else holding ends the connection at once, as before', () => {
    const { holds, ended } = pool()
    holds.acquire('web', REMOTE_SESSION_HOLD)
    expect(holds.closeTabs('web')).toBe(true)
    expect(ended).toEqual(['web'])
  })

  it('closing tabs on a host that never took the hold still ends an unused connection', () => {
    const { holds, ended } = pool()
    expect(holds.closeTabs('web')).toBe(true)
    expect(ended).toEqual(['web'])
  })

  it('an ops run that ends while a tab is open leaves the connection to the tab', () => {
    const { holds, ended } = pool()
    holds.acquire('web', RUN)
    holds.acquire('web', REMOTE_SESSION_HOLD)
    holds.releaseOwner(RUN)
    expect(ended).toEqual([])
    holds.closeTabs('web')
    expect(ended).toEqual(['web'])
  })

  it('an ops run with no tab ever open ends its connection when it ends', () => {
    const { holds, ended } = pool()
    holds.acquire('web', RUN)
    holds.releaseOwner(RUN)
    expect(ended).toEqual(['web'])
  })

  it('a run handing over to another on the same host keeps the connection for the new one', () => {
    const { holds, ended } = pool()
    holds.acquire('web', RUN)
    holds.acquire('web', opsRunHold('run-2'))
    holds.releaseOwner(RUN)
    expect(ended).toEqual([])
    holds.releaseOwner(opsRunHold('run-2'))
    expect(ended).toEqual(['web'])
  })

  it('a second release of the same hold is a no-op and ends nothing', () => {
    const { holds, ended } = pool()
    holds.acquire('web', 'exec:1')
    expect(holds.release('web', 'exec:1')).toBe(true)
    expect(ended).toEqual(['web'])
    expect(holds.release('web', 'exec:1')).toBe(false)
    expect(holds.releaseOwner(RUN)).toBe(0)
    expect(ended).toEqual(['web'])
  })

  it('releasing an unknown owner touches nothing, even on a host nothing holds', () => {
    const { holds, open, ended } = pool(['web', 'db'])
    holds.acquire('web', REMOTE_SESSION_HOLD)
    expect(holds.release('web', 'exec:9')).toBe(false)
    expect(holds.release('db', 'exec:9')).toBe(false)
    expect(ended).toEqual([])
    expect(open).toEqual(new Set(['web', 'db']))
    expect(holds.holders('web')).toEqual([REMOTE_SESSION_HOLD])
  })

  it('two tabs on one host share one hold: a second connect does not need a second disconnect', () => {
    const { holds, ended } = pool()
    holds.acquire('web', REMOTE_SESSION_HOLD)
    holds.acquire('web', REMOTE_SESSION_HOLD)
    expect(holds.holders('web')).toEqual([REMOTE_SESSION_HOLD])
    // The renderer reports only the last tab's close.
    holds.closeTabs('web')
    expect(ended).toEqual(['web'])
  })

  it('per-tab owners: the connection outlives one tab and ends with the last', () => {
    const { holds, ended } = pool()
    holds.acquire('web', 'remote-session:tab-1')
    holds.acquire('web', 'remote-session:tab-2')
    holds.release('web', 'remote-session:tab-1')
    expect(ended).toEqual([])
    holds.release('web', 'remote-session:tab-2')
    expect(ended).toEqual(['web'])
  })

  it('release by prefix lets go of every matching owner on every host, then ends the unused ones', () => {
    const { holds, ended } = pool(['web', 'db'])
    holds.acquire('web', 'exec:1')
    holds.acquire('web', 'exec:2')
    holds.acquire('db', 'exec:3')
    holds.acquire('db', RUN)
    expect(holds.releaseByPrefix('exec:')).toBe(3)
    expect(ended).toEqual(['web'])
    expect(holds.holders('db')).toEqual([RUN])
  })

  it('a command finishing after the last tab closed ends the connection then', () => {
    const { holds, ended } = pool()
    holds.acquire('web', REMOTE_SESSION_HOLD)
    holds.acquire('web', 'exec:1')
    holds.closeTabs('web')
    expect(ended).toEqual([])
    holds.release('web', 'exec:1')
    expect(ended).toEqual(['web'])
  })

  it('a gateway others ride is not ended when its last holder lets go', () => {
    const { holds, riders, ended } = pool(['gw'])
    riders.set('gw', 1)
    holds.acquire('gw', REMOTE_SESSION_HOLD)
    holds.closeTabs('gw')
    expect(ended).toEqual([])
    // The last rider gone: sftp.ts asks again.
    riders.set('gw', 0)
    expect(holds.endIfUnused('gw')).toBe(true)
    expect(ended).toEqual(['gw'])
  })

  it('a held gateway outlives its last rider', () => {
    const { holds, ended } = pool(['gw'])
    holds.acquire('gw', RUN)
    expect(holds.endIfUnused('gw')).toBe(false)
    expect(ended).toEqual([])
  })

  it('a host edit or delete ends the connection whatever holds it, and the holds stay for the next one', () => {
    const { holds, ended, open } = pool()
    holds.acquire('web', REMOTE_SESSION_HOLD)
    holds.acquire('web', RUN)
    holds.forceEnd('web')
    expect(ended).toEqual(['web'])
    expect(holds.holders('web')).toEqual([REMOTE_SESSION_HOLD, RUN])
    // The run reconnects with the new settings; the tab closing does not end it under the run.
    open.add('web')
    holds.closeTabs('web')
    expect(ended).toEqual(['web'])
    holds.releaseOwner(RUN)
    expect(ended).toEqual(['web', 'web'])
  })

  it('app quit forgets every hold, and a run ending after it ends nothing', () => {
    const { holds, ended } = pool(['web', 'db'])
    holds.acquire('web', REMOTE_SESSION_HOLD)
    holds.acquire('db', RUN)
    holds.clear()
    expect(holds.isHeld('web')).toBe(false)
    expect(holds.isHeld('db')).toBe(false)
    expect(ended).toEqual([])
    // endAllTerminalOps is not awaited on quit: its release lands after the clear.
    expect(holds.releaseOwner(RUN)).toBe(0)
    expect(ended).toEqual([])
  })

  it('a hold left on a host whose connection dropped keeps nothing open, and its release cleans up', () => {
    const { holds, open, ended } = pool()
    holds.acquire('web', RUN)
    // The connection drops on its own: the pool evicts it, the hold stays with its owner.
    open.delete('web')
    expect(holds.holders('web')).toEqual([RUN])
    holds.releaseOwner(RUN)
    // end() on a host with no connection is a no-op for the pool; the entry is gone.
    expect(ended).toEqual(['web'])
    expect(holds.isHeld('web')).toBe(false)
    expect(holds.holders('web')).toEqual([])
  })
})
