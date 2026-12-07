import { describe, expect, it } from 'vitest'
import { OutputCoalescer } from './terminal-coalesce-pure'

function make(maxChars = 100) {
  const sent: string[] = []
  const timers = new Map<number, () => void>()
  let next = 1
  const c = new OutputCoalescer((d) => sent.push(d), {
    delayMs: 10,
    maxChars,
    setTimer: (fn) => {
      timers.set(next, fn)
      return next++
    },
    clearTimer: (h) => {
      timers.delete(h as number)
    }
  })
  const fire = (): void => {
    const fns = [...timers.values()]
    timers.clear()
    fns.forEach((f) => f())
  }
  return { c, sent, timers, fire }
}

describe('OutputCoalescer', () => {
  it('joins chunks arriving within the delay into one message, in order', () => {
    const { c, sent, fire } = make()
    c.push('a')
    c.push('b')
    c.push('c')
    expect(sent).toEqual([])
    fire()
    expect(sent).toEqual(['abc'])
  })

  it('starts one timer per batch, not per chunk', () => {
    const { c, timers, fire } = make()
    c.push('a')
    c.push('b')
    expect(timers.size).toBe(1)
    fire()
    c.push('c')
    expect(timers.size).toBe(1)
  })

  it('sends at once when the pending text reaches the limit, and cancels the timer', () => {
    const { c, sent, timers } = make(5)
    c.push('ab')
    c.push('cde')
    expect(sent).toEqual(['abcde'])
    expect(timers.size).toBe(0)
  })

  it('flush delivers the pending text immediately and nothing twice', () => {
    const { c, sent, fire } = make()
    c.push('x')
    c.flush()
    c.flush()
    fire()
    expect(sent).toEqual(['x'])
  })

  it('discard returns the pending text without delivering it', () => {
    const { c, sent, timers, fire } = make()
    c.push('x')
    c.push('y')
    expect(c.discard()).toBe('xy')
    fire()
    expect(sent).toEqual([])
    expect(timers.size).toBe(0)
  })

  it('keeps multi-byte and escape sequences intact across batches', () => {
    const { c, sent, fire } = make()
    c.push('\x1b]52;c;')
    c.push('aGk=\x07é')
    fire()
    expect(sent.join('')).toBe('\x1b]52;c;aGk=\x07é')
  })

  it('ignores empty chunks', () => {
    const { c, timers } = make()
    c.push('')
    expect(timers.size).toBe(0)
  })
})
