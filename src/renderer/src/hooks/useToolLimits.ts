import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useEnabledProviders } from '../lib/cli-providers'
import { claudeLimits, toRenew } from '../lib/limits-pure'
import type { LimitState, PlanUsageReport, ProviderId, ToolLimits } from '../types'

const blank = (provider: ProviderId, state: LimitState): ToolLimits => ({
  provider,
  accountId: 'default',
  accountName: '',
  isDefault: true,
  state,
  readAt: null,
  windows: []
})

type Read = Partial<Record<ProviderId, ToolLimits[]>>

/** Main answers from its cache for 5 minutes, so most of these start nothing. */
const RENEW_MS = 60_000

/**
 * The limits of every CLI that is switched on, each read on its own so a slow one holds
 * up no other. A provider missing from `tools` is still being read. Claude's report also
 * comes pushed by main's watcher; `claudeReport` is that report as it arrived.
 */
export function useToolLimits(): {
  tools: Read
  claudeReport: PlanUsageReport | null
  /** Reads one CLI again, or every one that is on. */
  refresh: (only?: ProviderId) => Promise<void>
} {
  const enabled = useEnabledProviders()
  const [read, setRead] = useState<Read>({})
  const [claudeReport, setClaudeReport] = useState<PlanUsageReport | null>(null)

  const store = useCallback((provider: ProviderId, limits: ToolLimits[]) => {
    setRead((prev) => ({ ...prev, [provider]: limits }))
  }, [])

  const takeClaude = useCallback(
    (report: PlanUsageReport) => {
      setClaudeReport(report)
      const limits = claudeLimits(report)
      store('claude', limits.length > 0 ? limits : [blank('claude', 'signed-out')])
    },
    [store]
  )

  const load = useCallback(
    async (provider: ProviderId, force: boolean): Promise<void> => {
      try {
        if (provider === 'claude') {
          takeClaude(await window.electronAPI.ccPlanUsage(force))
          return
        }
        const limits = await window.electronAPI.toolLimits(provider, force)
        store(provider, limits.length > 0 ? limits : [blank(provider, 'failed')])
      } catch {
        // Keep what is on screen; with nothing there, say it failed instead of loading for ever.
        setRead((prev) => (prev[provider] ? prev : { ...prev, [provider]: [blank(provider, 'failed')] }))
      }
    },
    [store, takeClaude]
  )

  // Nothing is asked of Codex or Antigravity while switched off; each is read when it comes
  // back on. Claude's report is read either way: main polls it all the time, and the cost
  // section needs its accounts.
  useEffect(() => {
    void load('claude', false)
  }, [enabled.claude, load])
  useEffect(() => {
    if (enabled.codex) void load('codex', false)
  }, [enabled.codex, load])
  useEffect(() => {
    if (enabled.gemini) void load('gemini', false)
  }, [enabled.gemini, load])
  useEffect(() => window.electronAPI.onPlanUsage(takeClaude), [takeClaude])

  const refresh = useCallback(async (only?: ProviderId) => {
    const on = (['claude', 'codex', 'gemini'] as const).filter((p) => enabled[p] && (!only || p === only))
    await Promise.all(on.map((p) => load(p, true)))
  }, [enabled, load])

  // An answer that arrives after its CLI was switched off is not shown.
  const tools = useMemo(() => {
    const out: Read = {}
    for (const p of ['claude', 'codex', 'gemini'] as const) if (enabled[p] && read[p]) out[p] = read[p]
    return out
  }, [enabled, read])

  // Codex and Antigravity push nothing, so the open view asks again: for newer numbers, and
  // to follow a change of default account.
  const shown = useRef(tools)
  shown.current = tools
  useEffect(() => {
    const timer = setInterval(() => {
      for (const p of toRenew(shown.current)) void load(p, false)
    }, RENEW_MS)
    return () => clearInterval(timer)
  }, [load])

  return { tools, claudeReport, refresh }
}
