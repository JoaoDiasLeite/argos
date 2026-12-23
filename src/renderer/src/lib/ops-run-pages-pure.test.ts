import { describe, expect, it } from 'vitest'
import { appendRunPage } from './ops-run-pages-pure'
import type { OpsRunListItem } from '../types'

const run = (runId: string): OpsRunListItem => ({
  runId,
  appSessionId: 's1',
  startedAt: '2026-03-01T10:00:00.000Z',
  runbook: 'rb',
  runbookPath: '/rb',
  hostNames: ['web-01'],
  calls: 0
})

describe('appendRunPage', () => {
  it('adds the older page after what is shown, keeping a repeated run once', () => {
    const merged = appendRunPage(
      { ok: true, runs: [run('c'), run('b')], next: { day: '2026-03-01', skip: 1 } },
      { runs: [run('b'), run('a')], next: { day: '2026-02-01', skip: 0 } }
    )
    expect(merged.runs.map((r) => r.runId)).toEqual(['c', 'b', 'a'])
    expect(merged.next).toEqual({ day: '2026-02-01', skip: 0 })
  })

  it('has no next once the last page came back without one', () => {
    const merged = appendRunPage({ ok: true, runs: [run('b')], next: { day: '2026-03-01', skip: 0 } }, { runs: [run('a')] })
    expect(merged).toEqual({ ok: true, runs: [run('b'), run('a')] })
    expect(merged).not.toHaveProperty('next')
  })
})
