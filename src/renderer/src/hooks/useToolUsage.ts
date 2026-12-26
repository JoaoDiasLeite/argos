import { useCallback, useEffect, useRef, useState } from 'react'
import type { ProviderId, ToolUsageReport } from '../types'

/**
 * The history of the tool on screen. Claude's comes from the usage report, so nothing is
 * read for it; the others are read when first shown, and what was read stays while it renews.
 */
export function useToolUsage(tool: ProviderId): {
  report: ToolUsageReport | null
  /** The last read threw, and there is no report to show. */
  failed: boolean
  refresh: () => Promise<void>
} {
  const [reports, setReports] = useState<Partial<Record<ProviderId, ToolUsageReport>>>({})
  const [failed, setFailed] = useState<ProviderId | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const load = useCallback(
    async (force: boolean): Promise<void> => {
      if (tool === 'claude') return
      try {
        const report = await window.electronAPI.toolUsage(tool, force)
        if (!alive.current) return
        setReports((prev) => ({ ...prev, [tool]: report }))
        setFailed((prev) => (prev === tool ? null : prev))
      } catch {
        if (alive.current) setFailed(tool)
      }
    },
    [tool]
  )
  useEffect(() => void load(false), [load])

  const report = reports[tool] ?? null
  return { report, failed: failed === tool && !report, refresh: useCallback(() => load(true), [load]) }
}
