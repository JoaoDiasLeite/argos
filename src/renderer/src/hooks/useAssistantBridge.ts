import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { ApprovalRequest, OpsIntervention, OpsOperatorRequest, ProviderId, Session } from '../types'
import type { View } from '../components/NavRail'
import type { OpsTabItem } from '../components/OpsTabs'
import type { useT } from '../i18n'
import type { useAppNavigation } from './useAppNavigation'
import type { OpsRunningSet } from '../lib/ops-running'
import { opsTerminalIdFor } from '../lib/ops-terminal'
import { orbFocus, pendingForOrb } from '../lib/assistant-orb-pure'
import { observedKey, waitKind, type Notice, type Observed } from '../lib/assistant-notices-pure'
import { observeForAssistant, resetAssistantNotices, useAssistantNotices } from '../lib/assistant-notices'
import { navigationFor } from '../lib/assistant-cards'
import { chatDisplayName } from '../lib/chat-name'

/**
 * What the assistant orb follows and tells: the intervention in focus and what it waits
 * on, the one last followed, the notices folded from what App tracks, and the intents a
 * confirmed card runs (in this window, or sent by main from the summon window).
 */
export function useAssistantBridge({
  t,
  assistantOn,
  sessions,
  seenIds,
  displayRunningIds,
  attentionIds,
  approvalQueue,
  operatorRequests,
  opsRunning,
  opsOpen,
  opsTabs,
  opsOnScreenId,
  selectOpsTab,
  setOpsStartHostId,
  setOpsStartFresh,
  setActiveId,
  setView,
  setProjectFocus,
  setSettingsTarget,
  startTerminal,
  closeChatTerminal,
  defaultProvider,
  defaultAccountId,
  codexDefaultAccountId,
  geminiDefaultAccountId
}: {
  t: ReturnType<typeof useT>
  assistantOn: boolean
  sessions: Session[]
  seenIds: Set<string>
  displayRunningIds: Set<string>
  attentionIds: Set<string>
  approvalQueue: ApprovalRequest[]
  operatorRequests: OpsOperatorRequest[]
  opsRunning: OpsRunningSet
  opsOpen: OpsIntervention[]
  opsTabs: OpsTabItem[]
  opsOnScreenId: string | null
  selectOpsTab: (iv: OpsIntervention) => void
  setOpsStartHostId: Dispatch<SetStateAction<string | undefined>>
  setOpsStartFresh: Dispatch<SetStateAction<number>>
  setActiveId: (id: string) => void
  setView: (v: View) => void
  setProjectFocus: ReturnType<typeof useAppNavigation>['setProjectFocus']
  setSettingsTarget: ReturnType<typeof useAppNavigation>['setSettingsTarget']
  startTerminal: (opts: { prompt?: string; projectPath?: string; provider?: ProviderId; accountId?: string; wslDistro?: string }) => string
  closeChatTerminal: (sid: string) => void
  defaultProvider: ProviderId
  defaultAccountId: string
  codexDefaultAccountId: string | undefined
  geminiDefaultAccountId: string | undefined
}) {
  // The intervention the assistant orb follows: one waiting on the operator first, else the
  // most recently started; and what it waits on, for the orb's caption.
  const assistantFocus = orbFocus(
    [...opsRunning],
    new Set([...approvalQueue.filter((r) => r.ops).map((r) => r.appSessionId), ...operatorRequests.map((r) => r.appSessionId)])
  )
  const assistantWaiting = pendingForOrb(assistantFocus, approvalQueue, operatorRequests)
  // The one last followed, remembered once it ends: at rest the orb says how it went.
  const [assistantLast, setAssistantLast] = useState<string | null>(null)
  useEffect(() => {
    if (assistantFocus) setAssistantLast(assistantFocus)
  }, [assistantFocus])
  const assistantIntervention = assistantFocus ? opsOpen.find((iv) => opsTerminalIdFor(iv) === assistantFocus) : undefined
  // What Argos tells unasked: App hands it what it already tracks (who works, who waits,
  // what is on screen) and the store folds the changes into notices. Only while it is on.
  const assistantObserved: Observed = {
    interventions: opsTabs
      .filter((it) => !it.ended)
      .map((it) => {
        const id = opsTerminalIdFor(it.intervention)
        return { id, name: it.label.title, waiting: waitKind(id, approvalQueue, operatorRequests, false) }
      }),
    chats: sessions
      .filter((s) => displayRunningIds.has(s.id) || attentionIds.has(s.id))
      .map((s) => ({
        id: s.id,
        name: chatDisplayName(s.name, t),
        waiting: waitKind(s.id, approvalQueue, [], attentionIds.has(s.id))
      })),
    onScreen: [...seenIds, ...(opsOnScreenId ? [opsOnScreenId] : [])],
    followed: assistantFocus
  }
  const assistantObservedRef = useRef(assistantObserved)
  assistantObservedRef.current = assistantObserved
  const assistantObservedKey = assistantOn ? observedKey(assistantObserved) : ''
  useEffect(() => {
    if (assistantOn) observeForAssistant(assistantObservedRef.current)
    else resetAssistantNotices()
  }, [assistantOn, assistantObservedKey])
  const assistantNotices = useAssistantNotices()
  const openAssistantNotice = (n: Notice): (() => void) | undefined => {
    if (n.subject === 'chat') {
      if (!sessions.some((s) => s.id === n.subjectId)) return undefined
      return () => {
        setActiveId(n.subjectId)
        setView('chat')
      }
    }
    const iv = opsOpen.find((o) => opsTerminalIdFor(o) === n.subjectId)
    return iv ? () => selectOpsTab(iv) : undefined
  }
  // What a confirmed proposal card of Argos does: the same calls the app's own controls make
  // (a chat or a notice opens a chat as the chat list does, a project as Home's repo row, a
  // Settings section as a deep link, a view as the rail; a new chat as Home's start box
  // starts one, a chat stopped as its own "Close terminal" closes it; a diagnosis opens the
  // intervention start screen on a server as its "Ops" button does). It runs only an
  // intent main handed back from a confirmed card: assistantProposalConfirm in this window,
  // or assistant:intent from main for a card clicked in the summon window. Anything else is
  // not one of these.
  const runAssistantIntent = async (intent: unknown): Promise<void> => {
    const nav = navigationFor(intent)
    if (!nav) return
    switch (nav.to) {
      case 'start-chat': {
        // Home's start box path (startTerminal), on the app's default CLI and its default
        // account: Argos picks neither. A WSL project starts in its distro, as its own chats
        // did (still this machine); never on a remote host, which the card does not name.
        const where = sessions
          .filter((s) => s.projectPath === nav.projectPath && !s.remoteHostId)
          .sort((a, b) => b.updatedAt - a.updatedAt)[0]
        startTerminal({
          prompt: nav.prompt,
          projectPath: nav.projectPath,
          provider: defaultProvider,
          accountId:
            defaultProvider === 'codex' ? codexDefaultAccountId : defaultProvider === 'gemini' ? geminiDefaultAccountId : defaultAccountId,
          wslDistro: where?.wslDistro
        })
        return
      }
      case 'stop-chat':
        // The chat's "Close terminal": its pty goes, the chat stays in the list. Nothing is
        // typed into it, so a chat waiting on an approval is stopped, never answered.
        if (!sessions.some((s) => s.id === nav.chatId)) return
        closeChatTerminal(nav.chatId)
        return
      case 'diagnosis':
        // A host's "Ops" button (connectOps): the intervention start screen with that host
        // chosen, opened afresh so it is in its default, read-only despiste mode. Nothing
        // starts here: the user presses Start on that screen, or does not.
        setOpsStartHostId(nav.hostId)
        setOpsStartFresh((n) => n + 1)
        setView('ops')
        return
      case 'chat':
        if (!sessions.some((s) => s.id === nav.chatId)) return
        setActiveId(nav.chatId)
        setView('chat')
        return
      case 'intervention': {
        // The intervention is a ledger run: its workspace is there while its terminal is
        // open; an older one is found, as Home finds a finished run, in the Ops list.
        const res = await window.electronAPI.opsRuns({ limit: 50 }).catch(() => null)
        const run = res && res.ok ? res.runs.find((r) => r.runId === nav.runId) : undefined
        const open = run ? opsOpen.find((iv) => opsTerminalIdFor(iv) === run.appSessionId) : undefined
        if (open) {
          selectOpsTab(open)
        } else {
          setOpsStartHostId(run?.scope?.kind === 'host' ? run.scope.hostId : undefined)
          setView('ops')
        }
        return
      }
      case 'project':
        setProjectFocus({ path: nav.path, at: Date.now() })
        setView('projects')
        return
      case 'settings':
        setSettingsTarget((prev) => ({ section: nav.section, n: (prev?.n ?? 0) + 1 }))
        setView('settings')
        return
      case 'view':
        // The sprint board is the Planner's sprint mode, which it reads when it opens.
        if (nav.plannerMode) {
          try {
            localStorage.setItem('planner.mode', nav.plannerMode)
          } catch {
            /* the planner falls back to its own default */
          }
        }
        setView(nav.view)
        return
    }
  }
  const runAssistantIntentRef = useRef(runAssistantIntent)
  runAssistantIntentRef.current = runAssistantIntent
  // A card clicked in the summon window: main confirmed it and sends the intent here.
  useEffect(() => window.electronAPI.onAssistantIntent((intent) => void runAssistantIntentRef.current(intent)), [])

  return {
    assistantFocus,
    assistantWaiting,
    assistantLast,
    assistantIntervention,
    assistantNotices,
    openAssistantNotice,
    runAssistantIntent
  }
}
