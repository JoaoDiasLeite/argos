import { useCallback, useEffect, useRef, useState } from 'react'
import { nextProbe, shouldProbe, takeProbes, type ProbeEntry, type ProbeReason } from './ops-probe-pure'

/**
 * The connection dot of each server on the Interventions start screen, probed on demand
 * (docs: every probe is a full SSH login on a client server, so none runs by itself).
 * `request` asks for a probe; ops-probe-pure decides whether one runs and how many at once.
 *
 * A Check press is `explicit` for the main process (a changed host key refused earlier is
 * asked about again); choosing a server is not: the operator did not ask about the key, and
 * starting the intervention asks anyway.
 */
export function useHostProbes(): {
  entries: Record<string, ProbeEntry>
  request: (id: string, reason: ProbeReason) => void
} {
  const [entries, setEntries] = useState<Record<string, ProbeEntry>>({})
  const entriesRef = useRef(entries)
  const queue = useRef<string[]>([])
  const running = useRef(new Set<string>())
  const explicitIds = useRef(new Set<string>())
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const apply = useCallback((id: string, ev: Parameters<typeof nextProbe>[1]) => {
    entriesRef.current = { ...entriesRef.current, [id]: nextProbe(entriesRef.current[id], ev) }
    if (alive.current) setEntries(entriesRef.current)
  }, [])

  const pump = useCallback(() => {
    const { start, rest } = takeProbes(queue.current, running.current)
    queue.current = rest
    for (const id of start) {
      running.current.add(id)
      const explicit = explicitIds.current.delete(id)
      window.electronAPI
        .sshTest(id, explicit)
        .then((r) => r.ok)
        .catch(() => false)
        .then((ok) => {
          running.current.delete(id)
          apply(id, { type: 'done', ok, now: Date.now() })
          pump()
        })
    }
  }, [apply])
  const request = useCallback(
    (id: string, reason: ProbeReason) => {
      if (!shouldProbe(Date.now(), entriesRef.current[id], reason)) return
      if (reason === 'check') explicitIds.current.add(id)
      apply(id, { type: 'start' })
      queue.current.push(id)
      pump()
    },
    [apply, pump]
  )

  return { entries, request }
}
