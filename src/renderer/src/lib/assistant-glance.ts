import { useEffect, useState } from 'react'
import type { AssistantGlance } from '../types'

/** The day's counts from main (null while there are none, or while the assistant is off).
 *  Read again whenever `refreshKey` changes (a question was answered: askedToday moved). */
export function useAssistantGlance(refreshKey: unknown): AssistantGlance | null {
  const [glance, setGlance] = useState<AssistantGlance | null>(null)
  useEffect(() => {
    let live = true
    window.electronAPI
      .assistantGlance()
      .then((g) => {
        if (live) setGlance(g)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [refreshKey])
  return glance
}
