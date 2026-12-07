import { describe, expect, it } from 'vitest'
import type { OpsLiveEvent } from '../types'
import { trimOpsEvents } from './ops-events-cap-pure'

let n = 0
const ev = (kind: string, extra: Record<string, unknown> = {}, runId = 'r1'): OpsLiveEvent => ({
  appSessionId: 's',
  runId,
  line: { at: String(n++), prev: 'p', event: { kind, runId, ...extra } }
})

describe('trimOpsEvents', () => {
  it('leaves a buffer under the ceiling alone (same array)', () => {
    const list = [ev('note'), ev('note')]
    expect(trimOpsEvents(list, 5, 3)).toBe(list)
  })

  it('drops the oldest events down to the target', () => {
    const list = Array.from({ length: 10 }, () => ev('note'))
    const out = trimOpsEvents(list, 8, 5)
    expect(out).toHaveLength(5)
    expect(out).toEqual(list.slice(5))
  })

  it('never drops run start/end or plan and host decisions', () => {
    const keep = [ev('run.start'), ev('plan.approved'), ev('host.approved'), ev('run.end')]
    const list = [...keep, ...Array.from({ length: 10 }, () => ev('note'))]
    const out = trimOpsEvents(list, 8, 4)
    for (const k of keep) expect(out).toContain(k)
    expect(out).toHaveLength(4)
  })

  it('never drops a call still waiting for an answer, nor its decision', () => {
    const decided = ev('call.decided', { callId: 'c1' })
    const asked = ev('call.asked', { callId: 'c1' })
    const list = [decided, asked, ...Array.from({ length: 10 }, () => ev('note'))]
    const out = trimOpsEvents(list, 8, 3)
    expect(out).toContain(decided)
    expect(out).toContain(asked)
  })

  it('drops a call that finished', () => {
    const decided = ev('call.decided', { callId: 'c1' })
    const list = [decided, ev('call.started', { callId: 'c1' }), ev('call.finished', { callId: 'c1' }), ...Array.from({ length: 10 }, () => ev('note'))]
    expect(trimOpsEvents(list, 8, 3)).not.toContain(decided)
  })

  it('never drops an operator question until it is answered', () => {
    const asked = ev('operator.asked', { askId: 'a1' })
    const list = [asked, ...Array.from({ length: 10 }, () => ev('note'))]
    expect(trimOpsEvents(list, 8, 3)).toContain(asked)
    const answered = [asked, ev('operator.answered', { askId: 'a1' }), ...Array.from({ length: 10 }, () => ev('note'))]
    expect(trimOpsEvents(answered, 8, 3)).not.toContain(asked)
  })

  it('keeps everything protected even if that exceeds the target', () => {
    const list = Array.from({ length: 10 }, () => ev('plan.approved'))
    expect(trimOpsEvents(list, 8, 3)).toHaveLength(10)
  })
})
