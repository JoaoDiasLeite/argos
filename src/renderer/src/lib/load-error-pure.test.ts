import { describe, it, expect } from 'vitest'
import { loadErrorCause } from './load-error-pure'

describe('loadErrorCause', () => {
  it("strips Electron's remote-method wrapper", () => {
    const e = new Error("Error invoking remote method 'planner:get': Error: The plan for the week of 2026-12-07 is damaged and could not be read")
    expect(loadErrorCause(e)).toBe('The plan for the week of 2026-12-07 is damaged and could not be read')
  })

  it('keeps a plain message and folds it to one line', () => {
    expect(loadErrorCause(new Error('EBUSY:\n  resource busy'))).toBe('EBUSY: resource busy')
  })

  it('cuts a long cause with an ellipsis', () => {
    const out = loadErrorCause(new Error('x'.repeat(500)), 20)
    expect(out).toHaveLength(20)
    expect(out.endsWith('…')).toBe(true)
  })

  it('has nothing to say for a value that is not an error', () => {
    expect(loadErrorCause(undefined)).toBe('')
    expect(loadErrorCause({})).toBe('')
  })
})
