import { describe, it, expect } from 'vitest'
import { registersIpc } from './ipc-registration-pure'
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
