import { describe, expect, it } from 'vitest'
import type { ToolUsageEntry, ToolUsageReport, UsageEntry } from '../types'
import { allTools, byTool } from './all-tools-pure'

const entry = (e: Partial<ToolUsageEntry> = {}): ToolUsageEntry => ({
  day: '2026-12-01', model: 'm', project: 'p', inputTokens: 10, outputTokens: 5, cacheTokens: 100, costUsd: 1, ...e
})
const claude = (e: Partial<UsageEntry> = {}): UsageEntry => ({ ...entry(), project: 'p', source: 'local', ...e })
const codex = (entries: ToolUsageEntry[], unreadSessions = 0): ToolUsageReport => ({
  provider: 'codex', entries, unreadSessions, state: 'signed-out', days: [], lifetimeTokens: null, unread: 4, readAt: 0
})
const gemini = (entries: ToolUsageEntry[], state: 'ok' | 'failed' = 'ok', unread = 0): ToolUsageReport => ({
  provider: 'gemini', state, entries, unread, readAt: 0
})

describe('allTools', () => {
  it('puts every tool together, each entry marked with its own', () => {
    const all = allTools(['claude', 'codex', 'gemini'], { claude: [claude()], codex: codex([entry()]), gemini: gemini([entry()]) })
    expect(all.entries.map((e) => e.tool)).toEqual(['claude', 'codex', 'gemini'])
    expect(all).toMatchObject({ read: ['claude', 'codex', 'gemini'], missing: [], unread: [] })
  })

  it('leaves out what Claude used on no known day, as its own tab does', () => {
    expect(allTools(['claude'], { claude: [claude({ day: 'unknown' })] }).entries).toEqual([])
  })

  it('names the tools that could not be read', () => {
    const all = allTools(['claude', 'codex', 'gemini'], { claude: null, codex: codex([entry()]), gemini: gemini([], 'failed') })
    expect(all.missing).toEqual(['claude', 'gemini'])
    expect(all.read).toEqual(['codex'])
  })

  it("counts unread conversations, not Codex's unread accounts", () => {
    const all = allTools(['codex', 'gemini'], { codex: codex([], 2), gemini: gemini([entry()], 'ok', 3) })
    expect(all.unread).toEqual([{ tool: 'codex', n: 2 }, { tool: 'gemini', n: 3 }])
  })

  it('ignores a tool that is switched off', () => {
    expect(allTools(['claude'], { claude: [], codex: codex([entry()]) }).entries).toEqual([])
  })
})

describe('byTool', () => {
  it('sums each tool, dearest first, one with no use at 0 and one with no price unknown', () => {
    const { entries } = allTools(['claude', 'codex', 'gemini'], {
      claude: [claude()], codex: codex([entry({ costUsd: null })]), gemini: gemini([entry({ costUsd: 4 })])
    })
    expect(byTool(entries, ['claude', 'codex', 'gemini'])).toEqual([
      { tool: 'gemini', tokens: 15, costUsd: 4 }, { tool: 'claude', tokens: 15, costUsd: 1 }, { tool: 'codex', tokens: 15, costUsd: null }
    ])
    expect(byTool([], ['claude'])).toEqual([{ tool: 'claude', tokens: 0, costUsd: 0 }])
  })
})
