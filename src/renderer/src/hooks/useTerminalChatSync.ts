import { useCallback, useEffect, useMemo, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { ModelInfo, Session } from '../types'
import { parseWslUnc } from '../lib/project-key'
import { sessionProvider } from '../lib/account-scope'
import { NEW_CHAT_NAME } from '../lib/chat-name'
import { transcriptGrowth } from '../lib/pending-bar-pure'
import { singleFlight } from '../lib/single-flight-pure'
import { agyLinkDirty, codexLinkDirty } from '../lib/thread-link-dirty'

/**
 * What a terminal chat learns from its CLI's own records: its transcript (name, session id,
 * last turn, unread) and, for Codex and Antigravity chats, the conversation it started. A
 * side-effect hook: it writes into the sessions and returns nothing.
 */
export function useTerminalChatSync({
  sessionsRef,
  setSessions,
  seenIdsRef,
  poppedOutRef,
  activeId,
  visibleKey,
  models,
  defaultModel,
  codexDefaultAccountId
}: {
  sessionsRef: MutableRefObject<Session[]>
  setSessions: Dispatch<SetStateAction<Session[]>>
  seenIdsRef: MutableRefObject<Set<string>>
  poppedOutRef: MutableRefObject<ReadonlySet<string>>
  activeId: string
  visibleKey: string
  // Not read by the syncs: they sit in the link callbacks' dependencies, as they did in App.
  models: ModelInfo[]
  defaultModel: string
  codexDefaultAccountId: string | undefined
}): void {
  // Read each terminal chat's transcript from disk once the CLI it launched has written
  // one, for what the chat itself shows: its name (the CLI's title, while the chat is still
  // "New chat"), the conversation id the CLI settled on, how recently it moved (the sidebar
  // sorts on it) and whether it moved while nobody was looking (unread). The messages
  // themselves are not copied: the terminal is the transcript.
  //
  // How long each transcript was last time, by chat id — what "it grew" is measured
  // against. In memory only: the first read after a launch just records the length, so a
  // conversation that moved while the app was closed is not flagged unread on startup.
  // A high-water mark of reads that reached the end of the file: a read main reports as
  // incomplete is skipped whole (see transcriptGrowth in pending-bar-pure.ts).
  const transcriptLengthRef = useRef<Map<string, number>>(new Map())
  const syncTerminalChatsPass = useCallback(async () => {
    const candidates = sessionsRef.current.filter(
      (s) => s.projectPath && (s.claudeSessionId || s.terminalSessionId) && s.hasTerminalActivity
    )
    for (const s of candidates) {
      const sessionId = (s.claudeSessionId || s.terminalSessionId) as string
      // A chat recorded before newSession read the WSL share spelling: the folder is a
      // `\\wsl.localhost\<distro>\…` path with no distro beside it, so its terminal ran
      // inside the distro while this lookup searched the Windows filesystem — and found
      // nothing, forever. Repair it here rather than only reading around it: the distro is
      // what makes its account, its environment chip and its project group right too.
      const unc = s.wslDistro ? null : s.projectPath && parseWslUnc(s.projectPath)
      if (unc) {
        setSessions((prev) =>
          prev.map((cur) =>
            cur.id === s.id
              ? {
                  ...cur,
                  projectPath: unc.posixPath,
                  wslDistro: unc.distro,
                  remoteHostName: `WSL · ${unc.distro}`
                }
              : cur
          )
        )
        // Next tick reads the repaired session — no need to duplicate the lookup here.
        continue
      }
      const prefer = s.wslDistro ? `wsl:${s.wslDistro}` : undefined
      const transcript = await window.electronAPI.ccChatTranscript(s.projectPath as string, sessionId, prefer)
      if (!transcript) continue
      // A read that stopped part-way (a `\\wsl.localhost` share dropping out for a moment)
      // is a prefix of the conversation: its length, last turn and preview are all wrong,
      // and the full read after it used to look like the chat had moved and flag it
      // unread. Nothing this tick; the next one reads it again.
      if (transcript.complete === false) continue

      // The CLI's title names a chat still on the placeholder or on its first message. A
      // conversation the CLI never titles (it does not for every session) is named from
      // its first message instead, as Projects names it, rather than staying "New chat"
      // until it is reopened from there.
      const nameFromTitle =
        transcript.title && (s.name === NEW_CHAT_NAME || s.nameFromPreview) && transcript.title !== s.name
          ? transcript.title
          : undefined
      const nameFromPreview =
        !transcript.title && s.name === NEW_CHAT_NAME && transcript.preview ? transcript.preview : undefined
      const length = transcript.messages.length
      const { grew, mark } = transcriptGrowth(transcriptLengthRef.current.get(s.id), length, true)
      if (mark !== undefined) transcriptLengthRef.current.set(s.id, mark)
      const lastAt = transcript.messages[length - 1]?.timestamp
      const movedAt = lastAt && lastAt > s.updatedAt ? lastAt : undefined
      const sessionIdChanged = s.claudeSessionId !== sessionId
      // The last turn's text, on one line, for Home's "Pick up" rows.
      const lastText = (transcript.messages[length - 1]?.text ?? '').replace(/\s+/g, ' ').trim()
      const preview = lastText.length > 120 ? `${lastText.slice(0, 119).trimEnd()}…` : lastText
      const previewChanged = preview !== (s.preview ?? '')
      const markUnread = grew && !s.unread && !seenIdsRef.current.has(s.id)
      // A tick where nothing moved would still produce a *new* session object every time
      // this runs — and this runs on a timer, which would re-save every terminal chat
      // forever for no reason.
      if (!sessionIdChanged && !nameFromTitle && !nameFromPreview && !movedAt && !markUnread && !previewChanged) continue
      // A popped-out chat's window shows its name too.
      const renamedTo = nameFromTitle ?? nameFromPreview
      if (renamedTo && poppedOutRef.current.has(s.id)) void window.electronAPI.popoutUpdate(s.id, { name: renamedTo })

      setSessions((prev) =>
        prev.map((cur) => {
          if (cur.id !== s.id) return cur
          return {
            ...cur,
            claudeSessionId: sessionId,
            ...(nameFromTitle ? { name: nameFromTitle, nameFromPreview: undefined } : {}),
            ...(nameFromPreview ? { name: nameFromPreview, nameFromPreview: true } : {}),
            ...(movedAt ? { updatedAt: movedAt } : {}),
            ...(previewChanged ? { preview } : {}),
            // The terminal wrote new turns while this chat wasn't on screen — reads
            // seenIdsRef (not seenIds) because syncTerminalChats has no deps and would
            // otherwise close over whichever panes were open when it was first created.
            ...(markUnread ? { unread: true } : {})
          }
        })
      )
    }
  }, [])
  // One pass at a time: a pass over a slow (WSL) share can outlast the 12 s tick or a pane
  // switch, and two passes in flight decide from the same stale snapshot. A request made
  // meanwhile runs once, after the current pass.
  const syncTerminalChats = useMemo(() => singleFlight(syncTerminalChatsPass), [syncTerminalChatsPass])

  /**
   * Give each Codex terminal chat the name of the conversation it started.
   *
   * The Codex half of syncTerminalChats. That one addresses a transcript by the session
   * id the chat pinned before its CLI launched, which a Codex chat has no way to do —
   * its CLI takes no `--session-id` — so there was nothing to look up and those chats
   * stayed called "New chat" for good. Here the conversation is claimed after the fact,
   * by folder and time, in main (see codex-thread-link-pure.ts for what it refuses).
   *
   * Gated on `codexLinkDirty`, which the pty busy signal fills: a chat sitting idle
   * at its prompt cannot have gained a conversation, and every attempt costs an
   * app-server spawn. So this stays silent until a terminal has actually done something.
   */
  const syncCodexThreadLinks = useCallback(async () => {
    const dirty = codexLinkDirty
    if (!dirty.size) return
    const candidates = sessionsRef.current.filter(
      (s) =>
        dirty.has(s.id) &&
        !s.codexThreadId &&
        s.projectPath &&
        s.terminalStartedAt &&
        s.hasTerminalActivity &&
        // The app-server this spawns runs on this machine, against this machine's Codex
        // home. A chat whose CLI lives inside a distro or on another box keeps its
        // conversation over there, where none of that applies.
        !s.wslDistro &&
        !s.remoteHostId &&
        sessionProvider(s) === 'codex'
    )
    // Cleared for this round up front: a chat whose turn produced no thread is flagged
    // again by its next transition, and holding the flag would retry on every tick.
    for (const s of candidates) dirty.delete(s.id)
    if (!candidates.length) return

    // A thread another chat already holds is not available, however well it matches.
    const claimed = sessionsRef.current
      .map((s) => s.codexThreadId)
      .filter((id): id is string => !!id)

    // Grouped by account because each Codex login keeps its own history under its own
    // CODEX_HOME — one listing cannot answer for two of them.
    const byAccount = new Map<string | undefined, Session[]>()
    for (const s of candidates) {
      const key = s.codexAccountId ?? codexDefaultAccountId
      const list = byAccount.get(key)
      if (list) list.push(s)
      else byAccount.set(key, [s])
    }

    for (const [accountId, group] of byAccount) {
      let linked: Record<string, { threadId: string; title: string | null }>
      try {
        linked = await window.electronAPI.codexLinkThreads(
          group.map((s) => ({
            id: s.id,
            cwd: s.projectPath as string,
            startedAt: s.terminalStartedAt as number
          })),
          claimed,
          accountId
        )
      } catch {
        // Nothing claimed this round; the next transition flags these chats again.
        continue
      }
      if (!Object.keys(linked).length) continue
      setSessions((prev) => {
        const touched: Session[] = []
        const next = prev.map((s) => {
          const hit = linked[s.id]
          // Re-checked here rather than above: this resolves a round later, and a chat
          // that has been linked in the meantime owns what it has.
          if (!hit || s.codexThreadId) return s
          const updated: Session = {
            ...s,
            codexThreadId: hit.threadId,
            // Only a chat still carrying the placeholder is renamed. A name the user
            // typed, or one an earlier round already took from this conversation, is
            // not something a later listing gets to overwrite.
            ...(hit.title && s.name === NEW_CHAT_NAME ? { name: hit.title } : {})
          }
          touched.push(updated)
          return updated
        })
        // Saved at once rather than on the next autosave tick, so the link and the name are
        // never lost on a restart and re-claimed from scratch — against a listing that by
        // then has other chats' threads in it too.
        for (const s of touched) {
          window.electronAPI.saveSession(s)
          if (poppedOutRef.current.has(s.id)) void window.electronAPI.popoutUpdate(s.id, { name: s.name })
        }
        return next
      })
    }
  }, [models, defaultModel, codexDefaultAccountId])

  /**
   * The same for Antigravity terminal chats: `agy` takes no id for a new conversation
   * either. Main reads agy's own history for it (agy-threads.ts); there is one login, so
   * no grouping by account. The link is also what the chat's terminal resumes next time.
   * Gated on its own dirty set, filled by the same busy signal.
   */
  const syncAgyThreadLinks = useCallback(async () => {
    const dirty = agyLinkDirty
    if (!dirty.size) return
    const candidates = sessionsRef.current.filter(
      (s) =>
        dirty.has(s.id) &&
        !s.agyConversationId &&
        s.projectPath &&
        s.terminalStartedAt &&
        s.hasTerminalActivity &&
        // agy's history is this machine's: a chat inside a distro or on another box
        // keeps its conversation over there.
        !s.wslDistro &&
        !s.remoteHostId &&
        sessionProvider(s) === 'gemini'
    )
    // Every flagged chat is cleared, linked or not: one that is not Antigravity's never
    // will be, and one that found nothing is flagged again by its next transition.
    dirty.clear()
    if (!candidates.length) return
    const claimed = sessionsRef.current.map((s) => s.agyConversationId).filter((id): id is string => !!id)
    let linked: Record<string, { threadId: string; title: string | null }>
    try {
      linked = await window.electronAPI.agyLinkThreads(
        candidates.map((s) => ({ id: s.id, cwd: s.projectPath as string, startedAt: s.terminalStartedAt as number })),
        claimed
      )
    } catch {
      return
    }
    if (!Object.keys(linked).length) return
    setSessions((prev) => {
      const touched: Session[] = []
      const next = prev.map((s) => {
        const hit = linked[s.id]
        if (!hit || s.agyConversationId) return s
        const updated: Session = {
          ...s,
          agyConversationId: hit.threadId,
          // As for Codex: only a chat still carrying the placeholder is renamed.
          ...(hit.title && s.name === NEW_CHAT_NAME ? { name: hit.title } : {})
        }
        touched.push(updated)
        return updated
      })
      for (const s of touched) {
        window.electronAPI.saveSession(s)
        if (poppedOutRef.current.has(s.id)) void window.electronAPI.popoutUpdate(s.id, { name: s.name })
      }
      return next
    })
  }, [models, defaultModel])

  // Runs on the same cadence, and for the same reason, as the transcript sync below: a
  // chat left working in the background has to catch up without being looked at. The
  // dirty-set gate inside makes an idle tick free.
  useEffect(() => {
    syncCodexThreadLinks()
    syncAgyThreadLinks()
  }, [activeId, visibleKey, syncCodexThreadLinks, syncAgyThreadLinks])
  useEffect(() => {
    const timer = setInterval(() => {
      syncCodexThreadLinks()
      syncAgyThreadLinks()
    }, 12000)
    return () => clearInterval(timer)
  }, [syncCodexThreadLinks, syncAgyThreadLinks])

  // Pull terminal chats' transcripts in on the cadence a terminal-driven conversation
  // actually changes on: right away and whenever the user switches to look at one (this
  // effect covers both — it runs on mount too), and otherwise every 12s so a chat left
  // running in the background still catches up. Reads sessions through sessionsRef
  // (inside syncTerminalChats itself) rather than closing over `sessions`, same as the
  // other interval effects in this file.
  // `visibleKey` as well as `activeId`: a pane that has just opened on a terminal chat has
  // to pull its transcript now, not on the next 12s tick.
  useEffect(() => {
    syncTerminalChats()
  }, [activeId, visibleKey, syncTerminalChats])
  useEffect(() => {
    const timer = setInterval(() => {
      syncTerminalChats()
    }, 12000)
    return () => clearInterval(timer)
  }, [syncTerminalChats])
}
