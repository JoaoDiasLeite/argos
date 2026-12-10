import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { Session } from '../types'
import type { useT } from '../i18n'
import { hasHistory } from '../lib/account-scope'
import { patchById } from '../lib/session-patch-pure'

/**
 * The chat list: every session, a ref mirroring it for listeners registered once (assigned
 * during render, here), the periodic autosave, the prompts parked for a terminal, and the
 * edits that save themselves. `tRef` is App's, for the autosave's error text; `activeId`
 * is the focused chat, which setSessionProject edits.
 */
export function useChatSessions(tRef: MutableRefObject<ReturnType<typeof useT>>, activeId: string) {
  const [sessions, setSessions] = useState<Session[]>([])
  const sessionsRef = useRef(sessions)
  sessionsRef.current = sessions
  // Prompts waiting to be typed into a chat's terminal, by session id. "Start this" has no
  // transcript to post into, so the text is parked here and ChatTerminal types it into the
  // CLI once that CLI is up. Cleared as soon as it is sent: a restart must not re-run the
  // task.
  const [terminalPrompts, setTerminalPrompts] = useState<Record<string, string>>({})
  const clearTerminalPrompt = useCallback((sid: string) => {
    setTerminalPrompts((prev) => {
      if (!(sid in prev)) return prev
      const next = { ...prev }
      delete next[sid]
      return next
    })
  }, [])

  // Persist changed sessions periodically (unread flags, names, links picked up by the
  // terminal sync). The explicit saves elsewhere cover what must not wait for a tick.
  const savedSessionsRef = useRef(new Map<string, Session>())
  const [saveError, setSaveError] = useState('')
  useEffect(() => {
    const timer = setInterval(() => {
      for (const session of sessionsRef.current) {
        if (!hasHistory(session)) continue
        if (savedSessionsRef.current.get(session.id) === session) continue
        savedSessionsRef.current.set(session.id, session)
        window.electronAPI.saveSession(session).then((result) => {
          if (!result.success) throw new Error(tRef.current('app.saveFailed'))
          setSaveError('')
        }).catch((error) => {
          savedSessionsRef.current.delete(session.id)
          setSaveError(String(error))
        })
      }
    }, 1500)
    return () => clearInterval(timer)
  }, [])

  const setSessionProject = (path: string) => {
    setSessions((prev) => prev.map((s) => (s.id === activeId ? { ...s, projectPath: path } : s)))
  }

  // Patch a session from the setup pane's config bar (folder, environment) or from the
  // terminal's own activity.
  const patchSession = useCallback((sid: string, patch: Partial<Session>) => {
    // What is saved below is built from the ref, not from inside the updater, which React
    // may run after the save line. The ref is moved on at once so a second patch before the
    // next render builds on this one; the render then sets it to the same state.
    const { list, patched } = patchById(sessionsRef.current, sid, (s) => ({ ...s, ...patch }))
    sessionsRef.current = list
    setSessions((prev) => prev.map((s) => (s.id === sid ? { ...s, ...patch } : s)))
    // Saved at once rather than on the next autosave tick: without this a chat could vanish
    // on a restart right after hasTerminalActivity made it visible in the sidebar. The
    // terminal's session id has to survive the same way and for a sharper reason: it is
    // the only record of which Claude Code conversation that terminal started, and losing
    // it means the chat can never be matched back to its own transcript.
    if ((patch.hasTerminalActivity || patch.terminalSessionId || patch.terminalStartedAt) && patched) {
      window.electronAPI.saveSession(patched)
    }
  }, [])

  /**
   * Bind a chat to the Claude Code session its terminal turned out to be running.
   *
   * Written straight to disk as well as to state: this is the only record of which
   * conversation that terminal holds, and a repair that lasts until the next restart is
   * not a repair. Only ever `terminalSessionId` — see the adoption effect for why a chat
   * with a `claudeSessionId` is left alone.
   */
  const adoptSessionId = useCallback((id: string, ccId: string) => {
    // The save is built from the ref, not from inside the updater: this runs from a
    // promise callback, where React may defer the updater past the save line.
    const current = sessionsRef.current.find((s) => s.id === id)
    if (!current) return
    setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, terminalSessionId: ccId } : s)))
    window.electronAPI.saveSession({ ...current, terminalSessionId: ccId })
  }, [])

  return {
    sessions,
    setSessions,
    sessionsRef,
    saveError,
    terminalPrompts,
    setTerminalPrompts,
    clearTerminalPrompt,
    setSessionProject,
    patchSession,
    adoptSessionId
  }
}
