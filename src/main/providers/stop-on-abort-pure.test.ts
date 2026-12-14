import { describe, expect, it } from 'vitest'
import { EventEmitter } from 'events'
import { stopTreeOnAbort } from './stop-on-abort-pure'

/** A fake child: records a direct kill, and closes when told. */
function fakeChild(pid?: number) {
  const events = new EventEmitter()
  const child = {
    pid,
    kills: 0,
    kill: () => {
      child.kills++
      return true
    },
    once: (event: 'close', listener: () => void) => events.once(event, listener),
    close: () => events.emit('close')
  }
  return child
}

describe('stopTreeOnAbort', () => {
  it('takes the whole tree on Windows when the run is stopped', () => {
    const child = fakeChild(4242)
    const abort = new AbortController()
    const calls: string[][] = []
    stopTreeOnAbort(child, abort.signal, 'win32', (args) => calls.push(args))
    expect(calls).toEqual([])
    abort.abort('cancelled')
    expect(calls).toEqual([['/pid', '4242', '/T', '/F']])
    expect(child.kills).toBe(0)
  })

  it('kills the child itself elsewhere', () => {
    const child = fakeChild(4242)
    const abort = new AbortController()
    const calls: string[][] = []
    stopTreeOnAbort(child, abort.signal, 'darwin', (args) => calls.push(args))
    abort.abort('timeout')
    expect(child.kills).toBe(1)
    expect(calls).toEqual([])
  })

  it('stops at once a child started for a run already stopped', () => {
    const child = fakeChild(7)
    const abort = new AbortController()
    abort.abort('cancelled')
    const calls: string[][] = []
    stopTreeOnAbort(child, abort.signal, 'win32', (args) => calls.push(args))
    expect(calls).toEqual([['/pid', '7', '/T', '/F']])
  })

  it('does nothing to a child that already closed', () => {
    const child = fakeChild(9)
    const abort = new AbortController()
    const calls: string[][] = []
    stopTreeOnAbort(child, abort.signal, 'win32', (args) => calls.push(args))
    child.close()
    abort.abort('cancelled')
    expect(calls).toEqual([])
    expect(child.kills).toBe(0)
  })
})
