import { describe, expect, it, vi } from 'vitest'

// sdk-exe.ts asks electron whether the app is packaged.
vi.mock('electron', () => ({ app: { isPackaged: false } }))

import { mapSdkMessage, type MapState } from './claude'
import type { EngineMessage } from './types'

const map = (messages: unknown[]): EngineMessage[] => {
  const state: MapState = { value: false }
  return messages.flatMap((m) => [...mapSdkMessage(m, state)])
}

const result = (over: Record<string, unknown>) => ({
  type: 'result',
  subtype: 'success',
  session_id: 's',
  is_error: false,
  result: 'ok',
  total_cost_usd: 0.01,
  usage: {},
  ...over
})

describe('mapSdkMessage: a failed API call', () => {
  it('keeps the error text out of the answer and reports it, with its code, on the result', () => {
    const out = map([
      { type: 'assistant', error: 'authentication_failed', message: { content: [{ type: 'text', text: 'Not logged in · Please run /login' }] } },
      result({ is_error: true, result: 'Not logged in · Please run /login', total_cost_usd: 0 })
    ])
    expect(out.filter((m) => m.type === 'text-delta')).toEqual([])
    expect(out.at(-1)).toMatchObject({
      type: 'result',
      isError: true,
      errorText: 'Not logged in · Please run /login',
      errorCode: 'authentication_failed'
    })
  })

  it('still lets an answer cut at max_output_tokens through as text', () => {
    const out = map([{ type: 'assistant', error: 'max_output_tokens', message: { content: [{ type: 'text', text: 'Half an answer' }] } }])
    expect(out).toEqual([{ type: 'text-delta', text: 'Half an answer' }])
  })

  it('reads a non-success subtype as an error, and a plain success as none', () => {
    expect(map([result({ subtype: 'error_max_turns', is_error: true, result: undefined, errors: ['too many turns'] })])[0]).toMatchObject({
      isError: true,
      errorText: 'too many turns'
    })
    const ok = map([result({})])[0]
    expect(ok).toMatchObject({ isError: false })
    expect(ok).not.toHaveProperty('errorCode')
  })
})
