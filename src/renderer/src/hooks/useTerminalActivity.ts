import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import type { ApprovalRequest, LiveSession, Session } from '../types'
import { chatTerminalId, sessionIdFromTerminalId } from '../lib/terminal-id'
import { seedIdSet, seedMap } from '../lib/seed-merge-pure'
import { attentionReasons as reasonsFrom } from '../lib/attention-pure'
import type { WaitReason } from '../../../shared/wait-reason'
import { sameLiveSessions } from '../lib/live-sessions-pure'
import { agyLinkDirty, codexLinkDirty } from '../lib/thread-link-dirty'

/**
 * How long before a chat that could not be matched to a live CLI is tried again. Well
 * above the registry poll: adoption is a repair, not a heartbeat.
 */
const ADOPT_RETRY_MS = 60_000

/**
 * How long after a terminal starts or stops working the registry is read again, ahead of its
 * poll. Claude Code writes what it waits for there a moment (about 0.2 s) after it stops.
 */
const REGISTRY_SETTLE_MS = 400

/**
 * Which chats are working and which wait on the user: the live-sessions registry poll,
 * the pty busy and waiting signals main pushes, and the adoption of a CLI a chat's
 * terminal started under an id the chat was never told. A busy flip also marks the chat
 * for the Codex and Antigravity thread links (lib/thread-link-dirty).
 */
export function useTerminalActivity({
  approvalQueue,
  sessions,
  sessionsRef,
  adoptSessionId
}: {
  approvalQueue: ApprovalRequest[]
  sessions: Session[]
  sessionsRef: MutableRefObject<Session[]>
  adoptSessionId: (id: string, ccId: string) => void
}) {
  /**
   * What each terminal whose CLI is waiting on the user waits for.
   *
   * Read from the notification the CLI writes into its own pty (see
   * terminal-osc-pure.ts), which is the only thing a chat driven from the terminal can
   * say about itself: a Codex approval prompt is drawn inside that terminal and never
   * reaches Argos's own approval queue, so a chat parked on one used to be
   * indistinguishable from one that had simply finished. attentionReasons reads it;
   * it is filled beside the busy signal, below.
   */
  const [waitingTerminals, setWaitingTerminals] = useState<Map<string, WaitReason>>(new Map())

  /**
   * Claude Code session ids the live registry currently reports as busy.
   *
   * Nothing in Argos itself knows whether a terminal chat's CLI is working or sitting
   * idle. The registry does, and since each terminal chat pins its own session id, its
   * rows can be matched back to chats.
   */
  const [liveBusyIds, setLiveBusyIds] = useState<Set<string>>(new Set())
  // Raw registry rows, kept alongside liveBusyIds so Home's "running" list can show
  // CLI sessions by name/source rather than just gating a busy id — same poll, no
  // second timer.
  const [liveSessions, setLiveSessions] = useState<LiveSession[]>([])
  // The last list stored, for the comparison below (the poll closes over the first render).
  const liveSessionsRef = useRef(liveSessions)
  liveSessionsRef.current = liveSessions

  // The chats that need the user and why: the amber dot, Home's "Needs you" and the bar.
  const attentionReasons = useMemo(
    () => reasonsFrom({ approvals: approvalQueue, terminals: waitingTerminals, live: liveSessions, chats: sessions }),
    [approvalQueue, waitingTerminals, liveSessions, sessions]
  )
  const attentionIds = useMemo(() => new Set(attentionReasons.keys()), [attentionReasons])
  useEffect(() => {
    let alive = true
    const poll = async () => {
      try {
        const live = await window.electronAPI.ccLiveSessions()
        if (!alive) return
        // Nearly every read repeats the last one, and a new array each time would render the
        // whole window every few seconds for nothing. An unchanged read still gets its
        // adoption attempt, which the effect below only makes when the list changes.
        if (sameLiveSessions(liveSessionsRef.current, live)) tryAdoptRef.current(liveSessionsRef.current)
        else setLiveSessions(live)
        setLiveBusyIds((prev) => {
          const next = new Set(live.filter((l) => l.status === 'busy').map((l) => l.sessionId))
          // Same-contents check: a fresh Set every few seconds would re-render the whole
          // sidebar on a tick where nothing actually changed.
          if (next.size === prev.size && [...next].every((id) => prev.has(id))) return prev
          return next
        })
      } catch {
        // A registry that can't be read just means no extra rows light up.
      }
    }
    poll()
    // Kept running while the window is hidden: what it feeds also reaches other windows (the
    // assistant's notices of a chat that finished). Chromium already slows a hidden window's
    // timers, so coming back into view reads at once rather than on the next, late, tick.
    const timer = setInterval(poll, 6000)
    const onVisible = () => {
      if (!document.hidden) void poll()
    }
    document.addEventListener('visibilitychange', onVisible)
    // What a Claude chat waits for is only in the registry on Windows, so a terminal that
    // goes quiet (it may have asked) or starts again (it was answered) is worth a read now.
    let settle: ReturnType<typeof setTimeout> | undefined
    const offBusy = window.electronAPI.onTerminalBusy(() => {
      clearTimeout(settle)
      settle = setTimeout(poll, REGISTRY_SETTLE_MS)
    })
    return () => {
      alive = false
      clearInterval(timer)
      clearTimeout(settle)
      offBusy()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  /**
   * Terminal ids whose pty is producing output right now.
   *
   * The provider-agnostic half of "this chat is working". `liveBusyIds` above covers only
   * Claude Code, which publishes its own status and can be pinned to a session id; codex
   * and Antigravity publish nothing and codex cannot even be pinned (no `--session-id`),
   * so for those this is the only signal there is. Pushed from main on the transition, not
   * polled — see busyTerminals() there for why output is a sound proxy.
   */
  const [busyTerminalIds, setBusyTerminalIds] = useState<Set<string>>(new Set())
  useEffect(() => {
    let alive = true
    // Terminals a notification named since the subscription: the seed below is a snapshot
    // taken before it and must not overwrite what they said (see seedIdSet).
    const touched = new Set<string>()
    // Subscribe first, then seed. Seeded like the busy set, and for the same reason: the
    // notification that raised the mark was emitted once, so a window that opens after it
    // would never hear about a chat already parked on an approval.
    const off = window.electronAPI.onTerminalNotify(({ id, reason }) => {
      touched.add(id)
      setWaitingTerminals((prev) => {
        if ((prev.get(id) ?? null) === reason) return prev
        const next = new Map(prev)
        if (reason) next.set(id, reason)
        else next.delete(id)
        return next
      })
    })
    window.electronAPI.terminalWaitingList().then((list) => {
      if (alive && list.length) setWaitingTerminals((prev) => seedMap(prev, new Map(list.map((w) => [w.id, w.reason])), touched))
    }).catch(() => {
      // No seed just means the mark waits for the next notification.
    })
    return () => {
      alive = false
      off()
    }
  }, [])
  useEffect(() => {
    let alive = true
    // Terminals a transition named since the subscription; the seed must not overwrite them.
    const touched = new Set<string>()
    // Subscribed as well as seeded: transitions only start arriving once this listener is
    // registered, so without the seed a chat that was already working when the window
    // opened would stay dark until it happened to change state.
    const off = window.electronAPI.onTerminalBusy(({ id, busy }) => {
      touched.add(id)
      // Every transition is a moment a Codex chat may have gained a conversation: the
      // start of a turn creates one, and the end of a turn guarantees it is recorded.
      // Linking is gated on this so an idle terminal never spawns an app-server — see
      // syncCodexThreadLinks.
      const sid = sessionIdFromTerminalId(id)
      if (sid) {
        codexLinkDirty.add(sid)
        agyLinkDirty.add(sid)
      }
      setBusyTerminalIds((prev) => {
        if (prev.has(id) === busy) return prev
        const next = new Set(prev)
        if (busy) next.add(id)
        else next.delete(id)
        return next
      })
    })
    window.electronAPI.terminalBusyList().then((ids) => {
      if (alive && ids.length) setBusyTerminalIds((prev) => seedIdSet(prev, ids, touched))
    }).catch(() => {
      // No seed just means the first transition is what lights the chat up.
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  /**
   * Adopt the CLI a chat's terminal actually started, when the id the chat picked for it
   * did not take.
   *
   * A chat names its session before launching (see newSession), so this normally has
   * nothing to do. The launch chain can still fall through to a bare `claude` — a CLI too
   * old to know `--session-id`, or a terminal started by a build that predates the
   * pinning — and then the CLI invents an id the app was never told. The chat is left
   * holding an id that names no live process: no transcript, no title, no running dot,
   * and no way back, because nothing about that chat ever changes again.
   *
   * The link is descent: the pty is our own child, so the `claude` under it is that
   * chat's and nothing else is. Main does the matching (session-adoption.ts) and refuses
   * to guess when two live sessions share one terminal.
   *
   * Only for chats with no `claudeSessionId` of their own. A chat that has one launched
   * its terminal with `--resume` against a real conversation; rewriting its identity from
   * the process table, on the strength of a resume that appears to have failed, risks
   * pointing it at someone else's transcript to fix a missing dot.
   */
  const adoptTriedRef = useRef<Map<string, number>>(new Map())
  // Assigned during render so the poll above, registered once, always runs the latest.
  const tryAdoptRef = useRef<(liveSessions: LiveSession[]) => void>(() => {})
  tryAdoptRef.current = (liveSessions: LiveSession[]) => {
    if (!liveSessions.length) return
    const claimedBy = (ccId: string | undefined): boolean =>
      !!ccId &&
      sessionsRef.current.some((s) => s.claudeSessionId === ccId || s.terminalSessionId === ccId)
    // Nothing unclaimed is running, so nothing can be adopted — leave without paying for
    // the process-table read this would otherwise lead to.
    if (!liveSessions.some((l) => !l.foreign && !claimedBy(l.sessionId))) return

    const now = Date.now()
    const orphans = sessionsRef.current.filter(
      (s) =>
        s.hasTerminalActivity &&
        !s.claudeSessionId &&
        !s.wslDistro &&
        !s.remoteHostId &&
        !liveSessions.some((l) => l.sessionId === s.terminalSessionId) &&
        // Throttled per chat, well above the 6s poll: a chat whose terminal is closed
        // stays orphaned forever by definition, and retrying it every tick would make a
        // permanent background cost out of a one-off repair.
        now - (adoptTriedRef.current.get(s.id) ?? 0) > ADOPT_RETRY_MS
    )
    if (!orphans.length) return
    for (const s of orphans) adoptTriedRef.current.set(s.id, now)

    const chatOf = new Map(orphans.map((s) => [chatTerminalId(s.id), s.id]))
    window.electronAPI.ccAdoptSessions([...chatOf.keys()]).then((found) => {
      for (const [terminalId, ccId] of Object.entries(found)) {
        const chatId = chatOf.get(terminalId)
        // Re-checked here rather than above: this resolves a round later, and a chat
        // that claimed this id in the meantime (a transcript sync landing, say) owns it.
        if (!chatId || claimedBy(ccId)) continue
        adoptSessionId(chatId, ccId)
      }
    }).catch(() => {
      // Nothing adopted this round; the throttle above decides when to try again.
    })
  }
  useEffect(() => {
    tryAdoptRef.current(liveSessions)
  }, [liveSessions, adoptSessionId])

  /**
   * What the sidebar shows as running: any chat whose Claude Code session the registry
   * reports busy, or whose terminal is producing output.
   */
  const displayRunningIds = useMemo(() => {
    const out = new Set<string>()
    if (!liveBusyIds.size && !busyTerminalIds.size) return out
    for (const s of sessions) {
      const ccId = s.claudeSessionId || s.terminalSessionId
      if (ccId && liveBusyIds.has(ccId)) out.add(s.id)
      // Where Claude Code reports its own status that remains the more precise answer,
      // and this is here to cover the chats it says nothing about — every codex and
      // Antigravity terminal, and any Claude one whose registry entry could not be read.
      else if (busyTerminalIds.has(chatTerminalId(s.id))) out.add(s.id)
    }
    return out
  }, [liveBusyIds, busyTerminalIds, sessions])

  return { liveSessions, busyTerminalIds, displayRunningIds, attentionIds, attentionReasons }
}
