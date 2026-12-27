import { useCallback, useEffect, useRef, useState } from 'react'
import type { ToolUsageReport } from '../types'

/** The tools with a history of their own. Claude's comes from the usage report. */
export type OtherTool = 'codex' | 'gemini'

/**
 * The histories of the tools on screen, each read when first shown; what was read stays
 * while it renews.
 */
export function useToolUsage(tools: OtherTool[]): {
  reports: Partial<Record<OtherTool, ToolUsageReport>>
  /** The last read of this one threw, and there is no report to show. */
  failed: (tool: OtherTool) => boolean
  refresh: () => Promise<void>
} {
  const [reports, setReports] = useState<Partial<Record<OtherTool, ToolUsageReport>>>({})
  const [threw, setThrew] = useState<Partial<Record<OtherTool, boolean>>>({})
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  // The array is new at every render; what it holds is what matters.
  const key = tools.join()
  const load = useCallback(
    async (force: boolean): Promise<void> => {
      const read = async (tool: OtherTool): Promise<void> => {
        try {
          const report = await window.electronAPI.toolUsage(tool, force)
          if (!alive.current) return
          setReports((prev) => ({ ...prev, [tool]: report }))
          setThrew((prev) => ({ ...prev, [tool]: false }))
        } catch {
          if (alive.current) setThrew((prev) => ({ ...prev, [tool]: true }))
        }
      }
      await Promise.all((key ? key.split(',') : []).map((tool) => read(tool as OtherTool)))
    },
    [key]
  )
  useEffect(() => void load(false), [load])

  return { reports, failed: (tool) => threw[tool] === true && !reports[tool], refresh: useCallback(() => load(true), [load]) }
}
