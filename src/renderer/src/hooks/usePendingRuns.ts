import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { CCAccountStatus, ProviderAccountStatus, ProviderId, Session } from '../types'
import type { PendingRun } from '../components/PendingRuns'
import type { useT } from '../i18n'
import { acctOf, originOf, sessionProvider, type AccountDefaults } from '../lib/account-scope'
import type { WaitReason } from '../../../shared/wait-reason'
import { chatDisplayName } from '../lib/chat-name'
import { selectPending, withoutIds } from '../lib/pending-bar-pure'

/**
 * The window-wide pending bar: which chats it lists, the ones the user hid from it and the
 * ones that finished unseen during this run of the app, and the transitions that clear
 * both. A chat that stops running unseen is also flagged unread here.
 */
export function usePendingRuns({
  t,
  sessions,
  setSessions,
  seenIds,
  seenIdsRef,
  seenKey,
  displayRunningIds,
  attentionIds,
  attentionReasons,
  accounts,
  codexAccounts,
  geminiAccounts,
  defaultAccountId,
  codexDefaultAccountId,
  geminiDefaultAccountId,
  activeChatProvider,
  activeChatAccountId
}: {
  t: ReturnType<typeof useT>
  sessions: Session[]
  setSessions: Dispatch<SetStateAction<Session[]>>
  seenIds: Set<string>
  seenIdsRef: MutableRefObject<Set<string>>
  seenKey: string
  displayRunningIds: Set<string>
  attentionIds: Set<string>
  attentionReasons: ReadonlyMap<string, WaitReason>
  accounts: CCAccountStatus[]
  codexAccounts: ProviderAccountStatus[]
  geminiAccounts: ProviderAccountStatus[]
  defaultAccountId: string
  codexDefaultAccountId: string | undefined
  geminiDefaultAccountId: string | undefined
  activeChatProvider: ProviderId
  activeChatAccountId: string | undefined
}) {
  // Chats the user hid from the pending-requests bar; cleared per id when that chat next
  // starts working or is next parked on an approval (see the transition effects below).
  // Memory only, and only for live chips: hiding never touches `unread`.
  const [dismissedRunIds, setDismissedRunIds] = useState<Set<string>>(new Set())
  // Chats that finished during this run of the app, unseen: what the pending bar folds into
  // its "N finished" pill. Memory only on purpose. `unread` is persisted and keeps the
  // sidebar dot, but listing every unread chat on the bar let finished chats outlive
  // restarts and pile up there for good. See selectPending in pending-bar-pure.ts.
  const [finishedRunIds, setFinishedRunIds] = useState<Set<string>>(new Set())

  const dismissRun = useCallback((sid: string) => {
    setDismissedRunIds((prev) => new Set(prev).add(sid))
  }, [])

  // Chats on the window-wide pending bar: waiting on you, working, or finished during this
  // run of the app and not read yet (see selectPending for the rules). The chat you're
  // already looking at is left out — you can see it, so listing it is just noise.
  const pendingRuns = useMemo<PendingRun[]>(() => {
    const defaults: AccountDefaults = {
      defaultAccountId,
      codexDefaultAccountId,
      geminiDefaultAccountId
    }
    const picks = selectPending(sessions, {
      seen: seenIds,
      running: displayRunningIds,
      attention: attentionIds,
      hidden: dismissedRunIds,
      finished: finishedRunIds
    })
    const byId = new Map(sessions.map((s) => [s.id, s]))
    // Which account each run is actually billed to, resolved exactly the way the terminal
    // resolves it (acctOf mirrors its fallbacks), so an unbound chat is never labelled
    // with an account it isn't running on.
    // Keyed by provider too: 'default' means a different login on Codex than it does on
    // Claude, so two runs sharing the bare id are still two accounts.
    //
    // The sidebar is scoped to ONE provider+account — the one you're on — so a run on any
    // other account is invisible there, and this bar is the only place it shows up. So the
    // account is named exactly when it isn't the one you're on: naming yours on every pill
    // is noise, and leaving another's off makes the run look like it belongs to this list,
    // where you then won't find it. Whether the bar happens to span accounts doesn't enter
    // into it — a WSL run beside a local one used to put "Personal" on the local pill even
    // while you were on Personal.
    const scopeKey = `${activeChatProvider}:${activeChatAccountId ?? 'default'}`
    return picks.map(({ id, kind }) => {
      const s = byId.get(id) as Session
      // A chat waiting on you has not finished, whatever its terminal has stopped doing:
      // selectPending ranks attention above both working and done.
      const attention = kind === 'attention'
      const done = kind === 'done'
      const reason = attention ? attentionReasons.get(id) : undefined
      // A chat inside a WSL distro, or on a box over SSH, runs against the CLI login that
      // lives THERE, and labelling it with the account it happens to carry states something
      // false. It is always named by where it runs: "it is working" and "it is working
      // inside Ubuntu-DevOps" are different facts, and the second is the one you need to go
      // and look in the right place.
      const origin = originOf(s)
      if (origin) {
        return { id: s.id, name: chatDisplayName(s.name, t), attention, reason, done, account: origin.label }
      }
      const acctId = acctOf(s, defaults)
      const provider = sessionProvider(s)
      const list =
        provider === 'codex' ? codexAccounts : provider === 'gemini' ? geminiAccounts : accounts
      const name = list.find((a) => a.id === acctId)?.name ?? s.accountName ?? acctId
      return {
        id: s.id,
        name: chatDisplayName(s.name, t),
        attention,
        reason,
        done,
        account: `${provider}:${acctId}` === scopeKey ? undefined : name
      }
    })
  }, [
    sessions,
    displayRunningIds,
    dismissedRunIds,
    finishedRunIds,
    attentionIds,
    attentionReasons,
    seenIds,
    t,
    accounts,
    defaultAccountId,
    codexAccounts,
    codexDefaultAccountId,
    geminiAccounts,
    geminiDefaultAccountId,
    activeChatProvider,
    activeChatAccountId
  ])

  // Dismissing a chat from the pending bar only hides that burst of work. Forgetting the
  // dismissal the moment the chat starts working again (idle → busy) means its next burst
  // surfaces instead of staying hidden for the rest of the session.
  // A chat that starts again is no longer finished either: it is a working chip now, and
  // a busy signal that flickers (a registry or /proc read missing a beat) must not leave
  // it behind in the finished pill when it comes back.
  const prevBusyRef = useRef(displayRunningIds)
  useEffect(() => {
    const started = [...displayRunningIds].filter((id) => !prevBusyRef.current.has(id))
    prevBusyRef.current = displayRunningIds
    if (!started.length) return
    setDismissedRunIds((prev) => withoutIds(prev, started))
    setFinishedRunIds((prev) => withoutIds(prev, started))
  }, [displayRunningIds])
  // The same for an approval: hiding a waiting chip hides that one wait, and the next
  // approval the chat raises surfaces again.
  const prevAttentionRef = useRef(attentionIds)
  useEffect(() => {
    const raised = [...attentionIds].filter((id) => !prevAttentionRef.current.has(id))
    prevAttentionRef.current = attentionIds
    if (raised.length) setDismissedRunIds((prev) => withoutIds(prev, raised))
  }, [attentionIds])
  // A finished chat that comes on screen has been read; drop it from the set too, so the
  // set never grows past what the bar can show.
  useEffect(() => {
    const seen = seenIdsRef.current
    setFinishedRunIds((prev) => withoutIds(prev, [...seen]))
  }, [seenKey])

  // The one signal every kind of chat shares for "it finished": leaving the running set.
  // A terminal chat's transcript sync only flags unread when it happens to run, which may
  // not be until you open the chat — too late for the pending bar to tell you about it.
  const prevRunningRef = useRef(displayRunningIds)
  useEffect(() => {
    const stopped = [...prevRunningRef.current].filter(
      (id) => !displayRunningIds.has(id) && !seenIdsRef.current.has(id)
    )
    prevRunningRef.current = displayRunningIds
    if (!stopped.length) return
    setFinishedRunIds((prev) => {
      if (stopped.every((id) => prev.has(id))) return prev
      return new Set([...prev, ...stopped])
    })
    setSessions((prev) => {
      if (!prev.some((s) => stopped.includes(s.id) && !s.unread)) return prev
      return prev.map((s) => (stopped.includes(s.id) && !s.unread ? { ...s, unread: true } : s))
    })
  }, [displayRunningIds])

  // Marking finished chats read from the bar is saying you've dealt with them: clears the
  // persisted flag (the sidebar dot) as well as this run's finished set. Hiding a live chip
  // is dismissRun, which never touches `unread`.
  const markPendingRead = useCallback((ids: string[]) => {
    if (!ids.length) return
    setFinishedRunIds((prev) => withoutIds(prev, ids))
    setSessions((prev) => {
      if (!prev.some((s) => s.unread && ids.includes(s.id))) return prev
      return prev.map((s) => (s.unread && ids.includes(s.id) ? { ...s, unread: false } : s))
    })
  }, [])

  return { pendingRuns, dismissRun, markPendingRead }
}
