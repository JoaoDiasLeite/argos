import { describe, it, expect } from 'vitest'
import { operatorTerminalId, runOnServerHostId } from './run-on-server-pure'

const SAVED = new Set(['h1', 'h2'])

describe('runOnServerHostId', () => {
  it("offers the ask's own server when it is a saved one", () => {
    expect(runOnServerHostId({ hostId: 'h1' }, { labs: true, savedHostIds: SAVED })).toBe('h1')
    expect(runOnServerHostId({ hostId: 'h2' }, { labs: true, savedHostIds: SAVED })).toBe('h2')
  })

  it('offers nothing with the experimental features off', () => {
    expect(runOnServerHostId({ hostId: 'h1' }, { labs: false, savedHostIds: SAVED })).toBeNull()
  })

  it('offers nothing until the saved servers are known, or for one that is not saved', () => {
    expect(runOnServerHostId({ hostId: 'h1' }, { labs: true, savedHostIds: null })).toBeNull()
    expect(runOnServerHostId({ hostId: 'h9' }, { labs: true, savedHostIds: SAVED })).toBeNull()
  })

  it('offers nothing for an ask that names no server in an open intervention', () => {
    expect(runOnServerHostId({}, { labs: true, savedHostIds: SAVED })).toBeNull()
  })

  it("takes a locked intervention's server for an ask that names none, and refuses another", () => {
    expect(runOnServerHostId({}, { labs: true, lockedHostId: 'h2', savedHostIds: SAVED })).toBe('h2')
    expect(runOnServerHostId({ hostId: 'h1' }, { labs: true, lockedHostId: 'h2', savedHostIds: SAVED })).toBeNull()
  })
})

describe('operatorTerminalId', () => {
  it("is a shell of its own, apart from the Servers tabs' shells", () => {
    const id = operatorTerminalId('operator_6f1c2a7e-1b2c-4d5e-8f90-123456789abc')
    expect(id).toBe('opsask_operator_6f1c2a7e-1b2c-4d5e-8f90-123456789abc')
    expect(id.startsWith('remoteterm_')).toBe(false)
  })

  it('stays within the ids main accepts', () => {
    const id = operatorTerminalId(`x:y/z ${'a'.repeat(200)}`)
    expect(id).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(id.length).toBeLessThanOrEqual(128)
  })
})
