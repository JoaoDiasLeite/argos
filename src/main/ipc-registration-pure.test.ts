import { describe, it, expect } from 'vitest'
import { registersIpc, startupRole } from './ipc-registration-pure'
import { NOTIFY_FLAG, NOTIFY_SHOW_FLAG, encodeNotifyPayload, notifyHookMode } from './notify-hook-pure'
import { OPS_MCP_FLAG } from './ops-relay'

/** The decision as index.ts takes it, from the process's own argv. */
function registersFor(argv: string[]): boolean {
  return registersIpc(notifyHookMode(argv), argv.includes(OPS_MCP_FLAG))
}

const EXE = 'C:\Program Files\Argos\Argos.exe'

describe('registersIpc', () => {
  it('registers in the app itself, whatever else its launch carries', () => {
    expect(registersFor([EXE])).toBe(true)
    expect(registersFor([EXE, '--hidden'])).toBe(true)
    expect(registersFor([EXE, '--toggle'])).toBe(true)
    expect(registersFor([EXE, 'argos://session?sessionId=x'])).toBe(true)
  })

  it('does not register in the hook relay', () => {
    expect(registersFor([EXE, NOTIFY_FLAG])).toBe(false)
  })

  it('does not register in the detached process that shows a notification', () => {
    const payload = encodeNotifyPayload({ title: 'Claude', body: 'needs you', link: '', urgent: false })
    expect(registersFor([EXE, NOTIFY_SHOW_FLAG, payload])).toBe(false)
  })

  it('does not register in a show launch whose payload does not decode (it aborts)', () => {
    expect(registersFor([EXE, NOTIFY_SHOW_FLAG, 'not-a-payload'])).toBe(false)
  })

  it('does not register in the ops MCP relay', () => {
    expect(registersFor([EXE, OPS_MCP_FLAG])).toBe(false)
  })
})

describe('startupRole', () => {
  const roleFor = (argv: string[], gotLock: boolean): string => startupRole(notifyHookMode(argv), argv.includes(OPS_MCP_FLAG), gotLock)

  it('runs the startup only in the launch that holds the lock', () => {
    expect(roleFor([EXE], true)).toBe('app')
    expect(roleFor([EXE, '--hidden'], true)).toBe('app')
  })

  it('runs nothing of it in a second launch that lost the lock', () => {
    expect(roleFor([EXE], false)).toBe('duplicate')
    expect(roleFor([EXE, '--toggle'], false)).toBe('duplicate')
  })

  it('keeps the hook roles and the relay to their own job, lock or not', () => {
    expect(roleFor([EXE, NOTIFY_FLAG], false)).toBe('hook')
    expect(roleFor([EXE, OPS_MCP_FLAG], false)).toBe('ops-relay')
    expect(roleFor([EXE, OPS_MCP_FLAG], true)).toBe('ops-relay')
  })
})
