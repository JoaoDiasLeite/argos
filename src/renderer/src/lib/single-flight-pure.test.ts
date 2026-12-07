import { describe, it, expect } from 'vitest'
import { singleFlight } from './single-flight-pure'

function gate() {
  let open!: () => void
  const p = new Promise<void>((r) => (open = r))
  return { p, open }
}

describe('singleFlight', () => {
  it('never runs two passes at once and runs one follow-up for requests made meanwhile', async () => {
    let active = 0
    let maxActive = 0
    let runs = 0
    const gates = [gate(), gate()]
    const run = singleFlight(async () => {
      const g = gates[runs++]
      active++
      maxActive = Math.max(maxActive, active)
      await g?.p
      active--
    })
    const first = run()
    void run()
    void run()
    expect(runs).toBe(1)
    gates[0].open()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(runs).toBe(2)
    gates[1].open()
    await first
    expect(runs).toBe(2)
    expect(maxActive).toBe(1)
  })

  it('runs again for a request made after the pass ended', async () => {
    let runs = 0
    const run = singleFlight(async () => {
      runs++
    })
    await run()
    await run()
    expect(runs).toBe(2)
  })

  it('survives a failing pass', async () => {
    let runs = 0
    const run = singleFlight(async () => {
      runs++
      throw new Error('boom')
    })
    await run()
    await run()
    expect(runs).toBe(2)
  })
})
