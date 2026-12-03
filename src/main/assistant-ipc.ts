import { BrowserWindow, ipcMain, type WebContents } from 'electron'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { getConfig, providerFor, setAssistantPrefs } from './config'
import { isDevModeOn } from './labs'
import { resolvePolicy } from './ai-policy'
import { getEngine } from './providers/registry'
import { readJsonFile } from './json-file'
import { getWeek } from './planner'
import { listSprints } from './sprints'
import { lastPlanUsage } from './plan-usage'
import { cliUpdatesState } from './cli-updates'
import type { OpsLedger } from './ops-audit'
import type { CompanionStore } from './companion-store'
import type { Language } from '../shared/i18n'
import {
  ASSISTANT_QUESTION_MAX,
  buildAskPrompt,
  buildSnapshotWithRefs,
  classifyAskError,
  cleanHistory,
  cleanPinned,
  mayAskAssistant,
  type AssistantSnapshot,
  type SnapshotRefs,
  type SnapshotSources
} from './assistant-pure'
import { ASSISTANT_SERVER, ASSISTANT_TOOL_IDS, toolNameOf, type AskedLookups } from './assistant-tools-pure'
import { assistantToolServer } from './assistant-tools'
import {
  assistantAllowedToolIds,
  chatStillStoppable,
  diagnosisHostStillThere,
  isCompanionIntent,
  isPlannerIntent,
  isWindowIntent,
  type CompanionIntent,
  type PlannerIntent,
  type ProposalIntent,
  type WindowIntent,
  type ProposalCard,
  type ProposalToolName
} from './assistant-proposals-pure'
import { createAssistantProposals, type ProposeAnswer } from './assistant-proposals'
import { runAssistantQuestion } from './assistant-run'
import type { AssistantPrefs } from './assistant-prefs-pure'
import { interventionOutcome } from './ops-audit-pure'
import { createAssistantStore, newStoreId, type AssistantStore } from './assistant-store'
import {
  USAGE_DAYS_KEPT,
  budgetSpent,
  dayBefore,
  dayOf,
  isStoreId,
  type HistoryList,
  type SavedFact,
  type SavedTurn,
  type UsageDay
} from './assistant-store-pure'
import {
  ASSISTANT_PRESENCE_IDLE,
  ASSISTANT_WINDOWS_NONE,
  assistantWindowsWanted,
  cleanPresence,
  glanceOf,
  samePresence,
  type AssistantGlance,
  type AssistantPresence,
  type AssistantWindowsWanted
} from './assistant-presence-pure'
import {
  VOICE_PHASE_MAX_MS,
  isVoicePhase,
  micAllowedFor,
  voicePresence,
  type AssistantVoicePhase,
  type MicSurface
} from './assistant-speech-pure'
import { isSpeaking, speak, speechEnded, startAssistantSpeech, stopSpeaking } from './assistant-speech'
import { MAX_CLIP_BYTES } from './companion-voice-pure'
import type { CompanionVoiceResult } from './companion-types'

// ─── Argos, the assistant (labs) ──────────────────────────────────────────────
//
// A question typed in the assistant view, answered by a headless run with no built-in tool:
// it reads a snapshot of the app's state written into its prompt (assistant-pure.ts) and
// may look a few things up through an in-process server of read-only tools
// (assistant-tools.ts). It can reach nothing else: the run is stopped if it starts with any
// tool that is not one of those (assistant-run.ts). Hidden is main's promise too, so every
// handler here refuses unless developer mode and the assistant's own switch are both on. One
// question at a time; the answer streams to the window that asked.

/** What main hands this module: the state it reads for the snapshot, and the env a run
 *  starts from. Read per question, never held. */
export interface AssistantIpcDeps {
  /** The app's one ledger: Argos's proposal lines are appended to it (a second ledger on
   *  the same folder would break the hash chain). */
  getOpsLedger: () => Pick<OpsLedger, 'listRuns' | 'readRun' | 'readSession' | 'append'>
  /** The folder of the chats' session files. */
  sessionsDir: string
  listTerminals: () => readonly { id: string }[]
  busyTerminals: () => readonly string[]
  waitingTerminals: () => readonly string[]
  /** The ops approvals and operator requests still unanswered, by their request. */
  pendingApprovals: ReadonlyMap<string, { req: Record<string, unknown> }>
  pendingOperatorAsks: ReadonlyMap<string, { req: Record<string, unknown> }>
  listHosts: () => SnapshotSources['servers']
  companionStore: () => Pick<CompanionStore, 'listTodos' | 'listNotes'>
  currentLanguage: () => Language
  buildSubprocessEnv: () => Record<string, string | undefined>
  /** Where Argos keeps what it keeps (userData/assistant). Read when first needed, so the
   *  userData migration at start-up has run by then. */
  assistantDir: () => string
  /** The main window's renderer: the only one whose presence is taken. */
  isMainWindow: (sender: WebContents) => boolean
  /** Brings the main window up on the assistant view. */
  showMainOnAssistant: () => void
  /** Shows the main window and hands it an intent main itself confirmed (a card clicked in the
   *  summon window): the window runs what its own controls run (it goes somewhere, starts
   *  or stops a chat, or opens the intervention start screen on a server, where nothing
   *  starts until the user presses Start). */
  openIntentInMain: (intent: WindowIntent) => void
  /** Runs a confirmed todo card (add, done, remind) through the Companion's own store paths,
   *  the ones its view's controls call. False when it could not (the todo is gone or done,
   *  the title was refused, the write failed). Called only with an intent main confirmed. */
  applyCompanionIntent: (intent: CompanionIntent) => boolean
  /** Runs a confirmed Planner card (a task added to this week's plan, a sprint item moved)
   *  through the Planner's and the sprint board's own save paths. False when it could not
   *  (the item or a sprint is gone or closed, the title was refused, the write failed).
   *  Called only with an intent main confirmed. */
  applyPlannerIntent: (intent: PlannerIntent) => boolean
  /** The global shortcuts the app already holds (overlay, companion, dictation), so the
   *  summon shortcut never takes one of them. */
  takenShortcuts: () => readonly string[]
  /** The summon window and the mini orb (phase 4.5 and 4.6). NO_ASSISTANT_WINDOWS until then. */
  windows: AssistantWindows
  /** The companion's local dictation (companion-voice.ts), shared by push-to-talk (phase 6):
   *  a WAV to text on this computer, and the recognizer loaded ahead of need. No model. */
  voice: {
    transcribe: (wav: Uint8Array) => Promise<CompanionVoiceResult>
    prepare: () => void
  }
}

/**
 * The windows Argos has outside the main one, as main drives them: the summon window (a
 * small window over whatever is on screen, page `assistant.html#summon`) and the mini orb
 * (`assistant.html#orb`). assistant-ipc.ts decides when (the gate and the prefs) and the
 * implementation does how; every call comes only while the gate is on, except `sync` with
 * the gate off, which must destroy both windows and unregister the shortcut.
 */
export interface AssistantWindows {
  /** Brings up or takes down what `want` says: the summon shortcut registered (or none), the
   *  mini orb shown (or destroyed). Returns the accelerator that registered, '' for none.
   *  Idempotent: it runs on every prefs save, on every overlay or companion shortcut change,
   *  on every switch of the gate either way, and at start-up (gate off included). */
  sync(want: AssistantWindowsWanted): string
  /** Shows the summon window, focused on the line to ask, or hides it when it shows. */
  toggleSummon(): void
  hideSummon(): void
  /** The renderers of the summon window and the orb that exist now: they hear presence. */
  presenceTargets(): readonly WebContents[]
  /** The mini orb's own page pressed ('start') or let go ('end'), or lost the pointer
   *  ('cancel'): main moves the window with the cursor between the two, and a release that
   *  did not move is a click, which toggles the summon window. Ignored from any other sender. */
  orbDrag(sender: WebContents, phase: 'start' | 'end' | 'cancel'): void
  /** This renderer is the summon window's (where push-to-talk may record). Never the orb's. */
  isSummon(contents: WebContents): boolean
}

/** No windows yet (4.1): the contract stands, nothing is drawn. */
export const NO_ASSISTANT_WINDOWS: AssistantWindows = {
  sync: () => '',
  toggleSummon: () => {},
  hideSummon: () => {},
  presenceTargets: () => [],
  orbDrag: () => {},
  isSummon: () => false
}

/** What a card's click comes back with: a place for the view to go or a chat for it to start
 *  or stop, `applied` for a todo or Planner card main ran, or null (unknown, used, expired,
 *  not logged, an edit the card does not allow, a card that could not be saved, or a chat
 *  that is no longer doing anything to stop). */
export type ProposalConfirmAnswer = WindowIntent | { kind: 'applied' } | null

/**
 * The answer to a question. `turnId` is there only when the turn was saved (keeping
 * conversations is on and the write went through). `conversationId` is the one the
 * renderer sent, or one main minted for a new conversation: the renderer sends it back with
 * the next question.
 *
 * A failure is a reason and nothing else: the engine's own words may hold a path or an
 * account, so they go to the log and never to the view. 'provider': the default model is
 * not a Claude one. 'budget': today's estimated cost has reached the daily budget.
 * 'plan-limit', 'engine-missing', 'signed-out': what classifyAskError read in the engine's
 * error. 'tools': the run started with tools it must not have and was stopped at init.
 */

export type AssistantAskFailure =
  | 'labs-off'
  | 'provider'
  | 'busy'
  | 'empty'
  | 'stopped'
  | 'timeout'
  | 'plan-limit'
  | 'engine-missing'
  | 'signed-out'
  | 'tools'
  | 'budget'
  | 'error'

export type AssistantAskResult =
  | {
      ok: true
      text: string
      costUsd: number
      model: string
      conversationId: string
      turnId?: string
      firstDeltaMs?: number
      /** What Argos proposed with this answer (at most two), each confirmed only by a click
       *  (assistant:proposal-confirm). Absent when it proposed nothing. */
      cards?: ProposalCard[]
    }
  | {
      ok: false
      reason: AssistantAskFailure
      /** 'budget' only: the daily budget, and what today has cost so far (USD, estimated). */
      budgetUsd?: number
      spentUsd?: number
    }

export interface AssistantUsageResult {
  days: ({ day: string } & UsageDay)[]
  today: { day: string; costUsd: number; budgetUsd: number }
}

export type AssistantFactAddResult = { ok: true; fact: SavedFact } | { ok: false; reason: 'labs-off' | 'empty' | 'full' | 'locked' }

/** What `registerAssistantIpc` hands back to main for start-up. */
export interface AssistantIpcHandle {
  /** Deletes the conversations past retention. Called once userData is in place. */
  pruneOnStart(): void
  /**
   * Lines up what Argos has outside the main window with the gate and the prefs. Main calls
   * it at start-up and whenever developer mode or the assistant's switch changes, either
   * way; the prefs handler calls it itself. With the gate off it also stops the question in
   * flight and forgets the presence, so nothing Argos opened outlives its switch.
   */
  syncWindows(): void
  /** Which of Argos's windows this renderer is, for the microphone permission (index.ts):
   *  'assistant-main', 'assistant-summon', or 'other' (the orb among them). */
  micSurfaceOf(contents: WebContents): MicSurface
  /** Developer mode and Argos's switch are both on. */
  gateOn(): boolean
}

/** The counts the chips and the morning line are picked from (assistant-presence-pure.ts);
 *  null while the gate is off. */
export type AssistantGlanceResult = AssistantGlance | null

const ASSISTANT_TIMEOUT_MS = 60_000

/** How many runs the snapshot reads: the list shows the newest eight, but today's counts
 *  are taken over all of these, so a busy day is not cut at eight. */
const SNAPSHOT_RUNS_READ = 50

const assistantOn = (): boolean => mayAskAssistant(isDevModeOn(), getConfig().assistant === true)

/** What Argos is told about the app right now (read here, picked field by field there),
 *  and the run behind each intervention it numbers, for the lookups to resolve. */
async function assistantSnapshot(
  deps: AssistantIpcDeps
): Promise<{ snapshot: AssistantSnapshot; refs: SnapshotRefs; chats: Pick<SnapshotSources, 'chats' | 'busyTerminalIds' | 'waitingTerminalIds'> }> {
  const runs = await deps
    .getOpsLedger()
    .listRuns({ limit: SNAPSHOT_RUNS_READ })
    .then((r) => (r.ok ? r.runs : []))
    .catch(() => [])
  let chats: { id: string; name?: unknown; projectPath?: unknown; updatedAt?: unknown }[] = []
  try {
    chats = fs
      .readdirSync(deps.sessionsDir)
      .filter((f) => f.endsWith('.json'))
      .flatMap((f) => {
        try {
          const s = readJsonFile<Record<string, unknown>>(path.join(deps.sessionsDir, f))
          return typeof s?.id === 'string' ? [{ id: s.id, name: s.name, projectPath: s.projectPath, updatedAt: s.updatedAt }] : []
        } catch {
          return []
        }
      })
  } catch {
    // No sessions folder yet: no chats.
  }
  const waitingOn = (pending: ReadonlyMap<string, { req: Record<string, unknown> }>): string[] =>
    [...pending.values()].flatMap((p) => (typeof p.req.appSessionId === 'string' ? [p.req.appSessionId] : []))
  const busyTerminalIds = deps.busyTerminals()
  const waitingTerminalIds = deps.waitingTerminals()
  const { snapshot, refs } = buildSnapshotWithRefs({
    now: Date.now(),
    runs,
    terminalIds: deps.listTerminals().map((info) => info.id),
    busyTerminalIds,
    waitingTerminalIds,
    opsWaitingSessionIds: [...waitingOn(deps.pendingApprovals), ...waitingOn(deps.pendingOperatorAsks)],
    chats,
    servers: deps.listHosts().map((h) => ({ id: h.id, name: h.name, production: h.production })),
    todos: deps.companionStore().listTodos()
  })
  // The same read serves the recent_chats lookup: what it lists is what this question saw.
  return { snapshot, refs, chats: { chats, busyTerminalIds, waitingTerminalIds } }
}

export function registerAssistantIpc(deps: AssistantIpcDeps): AssistantIpcHandle {
  let assistantAsk: { askId: string; abort: AbortController } | null = null
  let storeCache: AssistantStore | null = null
  // The cards Argos proposed, and their lines in the ops ledger (assistant-proposals.ts).
  const proposals = createAssistantProposals({ append: (e) => deps.getOpsLedger().append(e) })
  /** Proposals are on: the gate, and the user's switch for them. A Claude model is the ask's check. */
  const proposalsOn = (): boolean => assistantOn() && getConfig().assistantPrefs.proposals === true
  const store = (): AssistantStore => (storeCache ??= createAssistantStore(deps.assistantDir()))
  /** Which of Argos's windows a renderer is: only these two may record (never the orb). */
  const micSurfaceOf = (contents: WebContents): MicSurface =>
    deps.isMainWindow(contents) ? 'assistant-main' : deps.windows.isSummon(contents) ? 'assistant-summon' : 'other'
  /** This renderer may record for Argos now: one of its two windows, the gate, voice in. */
  const mayRecord = (contents: WebContents): boolean =>
    micAllowedFor(micSurfaceOf(contents), {
      companionVoice: false,
      assistantGate: assistantOn(),
      voiceIn: getConfig().assistantPrefs.voiceIn === true
    })

  /** Store reads and writes: whatever fails is logged and never turns a paid answer into an
   *  error. */
  const quietly = <T>(what: string, fn: () => T): T | undefined => {
    try {
      return fn()
    } catch (err: unknown) {
      console.warn(`[assistant] could not ${what}:`, err instanceof Error ? err.message : String(err))
      return undefined
    }
  }

  ipcMain.handle('assistant:ask', async (event, payload: unknown): Promise<AssistantAskResult> => {
    if (!assistantOn()) return { ok: false, reason: 'labs-off' }
    const p = (payload && typeof payload === 'object' ? payload : {}) as {
      askId?: unknown
      question?: unknown
      history?: unknown
      conversationId?: unknown
      pinned?: unknown
      acknowledgeBudget?: unknown
    }
    const askId = typeof p.askId === 'string' ? p.askId.slice(0, 64) : ''
    const question = typeof p.question === 'string' ? p.question.trim().slice(0, ASSISTANT_QUESTION_MAX) : ''
    if (!askId || !question) return { ok: false, reason: 'empty' }
    // A new question silences the last answer.
    stopSpeaking('new-question')
    // Only a Claude model answers. On Codex and Antigravity the check at init proves
    // nothing (they cannot run without their built-in tools), so "it cannot act" would be a
    // sentence, not a check.
    const prefs = getConfig().assistantPrefs
    // The model is the tier the user chose (Settings). The policy resolves it on Claude
    // even when the app's default model is another provider's; it only hands back a
    // non-Claude model when Claude Code is switched off, and that is what is refused here.
    const policy = resolvePolicy({ profile: 'assistant', mcpServerNames: [ASSISTANT_SERVER], assistantTier: prefs.model })
    const providerId = providerFor(policy.model)
    if (providerId !== 'claude') return { ok: false, reason: 'provider' }
    if (assistantAsk) return { ok: false, reason: 'busy' }
    // The day's budget, from Argos's own tally (its runs leave no session for the Usage view
    // to count). Checked here, before anything runs: nothing else starts a model. The user
    // may go past it for one question ("Ask anyway", acknowledgeBudget: true): that run is
    // counted all the same.
    const budget = quietly('read the usage', () => budgetSpent(store().usageFile(), dayOf(Date.now()), prefs.dailyBudgetUsd))
    if (budget?.spent && p.acknowledgeBudget !== true) return { ok: false, reason: 'budget', budgetUsd: prefs.dailyBudgetUsd, spentUsd: budget.costUsd }
    // The renderer's id for the conversation it continues, or a new one. Only ever a value
    // in a turn, never a file name.
    const conversationId = isStoreId(p.conversationId) ? p.conversationId : newStoreId('conv')

    const abort = new AbortController()
    assistantAsk = { askId, abort }
    // Decided once for the question: what the run is handed, what it may hold and what it is
    // told about itself all say the same. Only a Claude model gets here.
    const proposing = prefs.proposals === true
    let delivered = false
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      abort.abort('timeout')
    }, ASSISTANT_TIMEOUT_MS)
    try {
      // The cards of the last answer die with it: they were checked against its snapshot.
      await proposals.beginAsk(askId)
      const { snapshot, refs, chats } = await assistantSnapshot(deps)
      const prompt = buildAskPrompt({
        snapshot,
        history: cleanHistory(p.history),
        question,
        language: deps.currentLanguage() === 'pt-PT' ? 'pt-PT' : 'en',
        // What it says about itself is what this run is: the model it starts with, the
        // lookups it is handed below, and whether this exchange is kept (the prefs).
        self: {
          model: policy.model,
          provider: providerId,
          lookups: [...ASSISTANT_TOOL_IDS].flatMap((id) => toolNameOf(id) ?? []),
          memory: prefs.saveConversations ? 'saved' : 'none',
          retentionDays: prefs.retentionDays,
          canPropose: proposing
        },
        facts: quietly('read the facts', () => store().listFacts().map((f) => f.text)) ?? [],
        pinned: cleanPinned(p.pinned),
        spoken: prefs.voiceOut === true
      })
      const ledger = deps.getOpsLedger()
      // What this question's lookups showed by position (the sprints), filled as the model
      // looks, so a sprint move resolves against what it saw in this same answer.
      const asked: AskedLookups = {}
      // Each proposal is checked against this question's snapshot, and refused once the gate
      // or the switch went off while the question ran.
      const propose = proposing
        ? (tool: ProposalToolName, input: unknown): Promise<ProposeAnswer> =>
            proposalsOn()
              ? proposals.propose(askId, { snapshot, refs, question, asked, now: Date.now() }, tool, input)
              : Promise.resolve({ error: 'proposals are off' })
        : undefined
      const server = await assistantToolServer(
        refs.runIds,
        {
          readRun: (runId, around) => ledger.readRun(runId, around),
          getWeek,
          listSprints,
          lastPlanUsage,
          listChats: () => chats,
          listNotes: () => deps.companionStore().listNotes(),
          cliUpdates: cliUpdatesState,
          now: Date.now
        },
        propose,
        asked
      )
      const send = (channel: string, data: Record<string, unknown>): void => {
        if (!event.sender.isDestroyed()) event.sender.send(channel, { askId, ...data })
      }
      const out = await runAssistantQuestion({
        engine: getEngine(providerId),
        policy,
        prompt,
        env: deps.buildSubprocessEnv(),
        cwd: os.homedir(),
        abort,
        mcpServers: { [ASSISTANT_SERVER]: server },
        allowedToolIds: assistantAllowedToolIds(proposing),
        onDelta: (text) => send('assistant:delta', { text }),
        onLookup: (tool) => send('assistant:lookup', { tool })
      })
      // Every run that reached the engine is counted, with what it reported it cost, whether
      // it answered, was stopped or failed: the budget must see what was spent.
      if (!out.foreign) quietly('add to the usage', () => store().addUsage(dayOf(Date.now()), policy.model, out.costUsd))
      // A run stopped for its tools is an error, not a stop the user asked for.
      if (out.foreign) {
        console.warn('[assistant] stopped a run that held other tools:', out.foreign.join(', '))
        return { ok: false, reason: 'tools' }
      }
      if (out.aborted || abort.signal.aborted) return { ok: false, reason: timedOut ? 'timeout' : 'stopped' }
      if (out.error) {
        // The view says why in one fixed line; the engine's own words are for the log only.
        const reason = classifyAskError({ text: out.error, code: out.errorCode }, providerId)
        console.warn(`[assistant] the question failed (${reason}${out.errorCode ? `, ${out.errorCode}` : ''}):`, out.error)
        return { ok: false, reason }
      }
      console.log(`[assistant] answered; first words after ${out.firstDeltaMs ?? '-'} ms`)
      const text = out.text.trim()
      let turnId: string | undefined
      if (prefs.saveConversations && text) {
        const turn: SavedTurn = {
          id: newStoreId('turn'),
          conversationId,
          at: Date.now(),
          question,
          answer: text,
          model: policy.model,
          lookups: out.lookups,
          costUsd: out.costUsd
        }
        if (quietly('save the turn', () => store().appendTurn(turn, prefs.retentionDays))) turnId = turn.id
      }
      const cards = proposalsOn() ? proposals.cardsFor(askId) : []
      delivered = true
      // The one place Argos speaks (phase 6): the end of an answer the user asked for, to the
      // window that asked, with voice out on. Never a notice, never the morning line.
      if (text && getConfig().assistantPrefs.voiceOut === true) {
        void speak(text, deps.currentLanguage() === 'pt-PT' ? 'pt-PT' : 'en', event.sender)
      }
      return {
        ok: true,
        text,
        costUsd: out.costUsd,
        model: policy.model,
        conversationId,
        ...(turnId ? { turnId } : {}),
        firstDeltaMs: out.firstDeltaMs,
        ...(cards.length ? { cards } : {})
      }
    } catch (err: unknown) {
      if (abort.signal.aborted) return { ok: false, reason: timedOut ? 'timeout' : 'stopped' }
      const error = err instanceof Error ? err.message : String(err)
      const reason = classifyAskError({ text: error }, providerId)
      console.warn(`[assistant] the question failed (${reason}):`, error)
      return { ok: false, reason }
    } finally {
      clearTimeout(timer)
      if (assistantAsk?.askId === askId) assistantAsk = null
      // The question is over: a late proposal (an engine still going after a stop) is
      // refused, and one that did not answer shows no card: what it proposed expires unseen.
      await proposals.endAsk(askId, delivered)
    }
  })

  // ─── Proposals (phase 5) ────────────────────────────────────────────────────
  // The card's button and its dismiss. Confirm hands back the intent main resolved and
  // logged, once; the view then runs what the app's own control runs. A todo card or a
  // Planner card is run here instead, through the Companion's, the Planner's or the sprint
  // board's own save paths, and the view only hears that it ran: the ids behind it never
  // leave main. A chat card (start one, stop one) is run by the main window, as Home's start
  // box and a chat's "Close terminal" run it, so its intent goes there, once, like a place
  // to go. Both refuse while the gate or the proposals switch is off (the cards were
  // expired when it went off).

  /** A confirmed card main runs itself (a todo, a Planner task, a sprint move), run; null
   *  when it is not one of those, false when it could not be. The click is already logged
   *  as confirmed, so the ledger may show a confirmation whose save then failed. */
  const runInMain = (intent: ProposalIntent): boolean | null => {
    const apply = isCompanionIntent(intent)
      ? () => deps.applyCompanionIntent(intent)
      : isPlannerIntent(intent)
        ? () => deps.applyPlannerIntent(intent)
        : null
    if (!apply) return null
    try {
      return apply()
    } catch (err: unknown) {
      console.warn(`[assistant] a confirmed ${intent.kind} card could not be saved:`, err instanceof Error ? err.message : String(err))
      return false
    }
  }

  /** A confirmed card the main window runs (it goes somewhere, starts or stops a chat, or
   *  opens the start screen of a diagnosis), or null. A stop card is checked again here: the card may be minutes old, and a chat that
   *  went idle or closed since has nothing to stop. The click is already logged as
   *  confirmed, as for a save that then failed. */
  const forWindow = (intent: ProposalIntent): WindowIntent | null => {
    if (!isWindowIntent(intent)) return null
    if (intent.kind === 'chat-stop' && !chatStillStoppable(intent.chatId, deps.busyTerminals(), deps.waitingTerminals())) return null
    // A diagnosis card only opens the start screen on its server; a server removed since
    // the card was made has nothing to open on.
    if (intent.kind === 'diagnosis-open' && !diagnosisHostStillThere(intent.hostId, deps.listHosts().flatMap((h) => h.id ?? []))) return null
    return intent
  }

  ipcMain.handle('assistant:proposal-confirm', async (_, id: unknown, edit?: unknown): Promise<ProposalConfirmAnswer> => {
    if (!proposalsOn()) return null
    const intent = await proposals.confirm(id, edit)
    if (!intent) return null
    const ran = runInMain(intent)
    if (ran !== null) return ran ? { kind: 'applied' } : null
    return forWindow(intent)
  })

  // A card clicked in the summon window, which is another renderer: main confirms it here, by
  // the card's id, and forwards the intent it got to the main window. The intent is never
  // taken from a renderer and never goes back to the one that clicked.
  ipcMain.handle('assistant:proposal-open', async (_, id: unknown, edit?: unknown): Promise<boolean> => {
    if (!proposalsOn()) return false
    const intent = await proposals.confirm(id, edit)
    if (!intent) return false
    // A todo or Planner card goes nowhere: it is saved here, and the summon window stays up.
    const ran = runInMain(intent)
    if (ran !== null) return ran
    const forMain = forWindow(intent)
    if (!forMain) return false
    deps.windows.hideSummon()
    deps.openIntentInMain(forMain)
    return true
  })

  ipcMain.handle('assistant:proposal-dismiss', async (_, id: unknown): Promise<{ ok: boolean }> => {
    if (!proposalsOn()) return { ok: false }
    return { ok: await proposals.dismiss(id) }
  })

  ipcMain.handle('assistant:stop', (_, askId: unknown) => {
    if (assistantAsk && assistantAsk.askId === askId) assistantAsk.abort.abort('stopped')
    return { ok: true as const }
  })

  // Argos's settings, one object for all of them (assistant-prefs-pure.ts). Refused, as
  // every assistant handler is, while developer mode or the assistant's switch is off: the prefs are
  // answered as they stand, nothing is saved and no window is told.
  ipcMain.handle('config:set-assistant-prefs', (_, patch: unknown): AssistantPrefs => {
    if (!assistantOn()) return getConfig().assistantPrefs
    const prefs = setAssistantPrefs(patch)
    // Proposals switched off: every card still shown dies now, not at its time.
    if (!prefs.proposals) void proposals.expireAll('proposals-off')
    // Voice switched off: what is said stops now, and a recording is no longer shown. The
    // window that records hears the broadcast below and stops its microphone.
    if (!prefs.voiceOut) stopSpeaking('off')
    if (!prefs.voiceIn) setVoicePhase('idle', null)
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('config:assistant-prefs', prefs)
    }
    // A new summon shortcut, or the mini orb switched, applies at once.
    syncWindows()
    // A shorter retention applies at once, not at the next start.
    quietly('prune the conversations', () => store().prune(prefs.retentionDays))
    return prefs
  })

  // ─── What Argos keeps (assistant-store.ts) ──────────────────────────────────
  // Read and deleted only at the user's hand; none of these starts a model (rule 8). Each
  // answers empty, or refuses, while labs or the assistant's switch is off.

  ipcMain.handle('assistant:history-list', (): HistoryList => {
    if (!assistantOn()) return { days: [] }
    return quietly('read the history', () => store().history()) ?? { days: [] }
  })

  ipcMain.handle('assistant:history-get', (_, id: unknown): SavedTurn[] => {
    if (!assistantOn() || !isStoreId(id)) return []
    return quietly('read a conversation', () => store().getConversation(id)) ?? []
  })

  // "Forget all": every conversation and every fact. The usage tally stays, since the daily
  // budget reads it, and it holds no words.
  ipcMain.handle('assistant:history-forget', (): { ok: boolean } => {
    if (!assistantOn()) return { ok: false }
    const done = quietly('forget', () => {
      store().forgetAll()
      return true
    })
    return { ok: done === true }
  })

  ipcMain.handle('assistant:facts-list', (): SavedFact[] => {
    if (!assistantOn()) return []
    return quietly('read the facts', () => store().listFacts()) ?? []
  })

  // Called from the fact card's Save only: the text is the user's own words, edited on the
  // card. No model writes a fact.
  ipcMain.handle('assistant:facts-add', (_, text: unknown): AssistantFactAddResult => {
    if (!assistantOn()) return { ok: false, reason: 'labs-off' }
    const r = quietly('save the fact', () => store().addFact(text))
    if (!r) return { ok: false, reason: 'locked' }
    return r.ok ? { ok: true, fact: r.fact } : { ok: false, reason: r.reason }
  })

  ipcMain.handle('assistant:facts-delete', (_, id: unknown): { ok: boolean } => {
    if (!assistantOn() || !isStoreId(id)) return { ok: false }
    return { ok: quietly('delete the fact', () => store().deleteFact(id)) === true }
  })

  // Argos's tally for the last `days` days (today included, 1 to 400; 30 when not a number),
  // newest first, and where today stands against the budget.
  ipcMain.handle('assistant:usage', (_, days: unknown): AssistantUsageResult => {
    const now = Date.now()
    const today = dayOf(now)
    const budgetUsd = getConfig().assistantPrefs.dailyBudgetUsd
    if (!assistantOn()) return { days: [], today: { day: today, costUsd: 0, budgetUsd } }
    const n = typeof days === 'number' && Number.isFinite(days) ? Math.min(USAGE_DAYS_KEPT, Math.max(1, Math.round(days))) : 30
    const list = quietly('read the usage', () => store().usage(dayBefore(now, n - 1))) ?? []
    return { days: list, today: { day: today, costUsd: list.find((d) => d.day === today)?.costUsd ?? 0, budgetUsd } }
  })

  // How the intervention an app session last ran ended, for the notice and the caption that
  // say "with things left for you". Said only from a run.end in the ledger (null while there
  // is none, or for an unknown session); the sentence is fixed text on the other side.
  ipcMain.handle(
    'assistant:intervention-outcome',
    async (_, appSessionId: unknown): Promise<{ outcome: 'finished' | 'finished-with-follow-ups' | 'failed' | 'stopped' } | null> => {
      if (!assistantOn() || typeof appSessionId !== 'string' || !appSessionId || appSessionId.length > 200) return null
      try {
        const r = await deps.getOpsLedger().readSession(appSessionId)
        if (!r.ok) return null
        // The session's latest run: the last run.start in file order.
        let runId: string | undefined
        for (const l of r.lines) if (l.event.kind === 'run.start') runId = l.event.runId
        if (!runId) return null
        const o = interventionOutcome(r.lines, runId)
        if (!o) return null
        return { outcome: o.outcome === 'finished with follow-ups' ? 'finished-with-follow-ups' : o.outcome }
      } catch {
        return null
      }
    }
  )

  // ─── Outside the main window (phase 4) ──────────────────────────────────────
  // Presence, the glance, the summon window and the orb. Enums and counts only cross here:
  // no name, title or model text (rules 8 and 10). Every handler refuses while the gate is
  // off; syncWindows takes everything down when it goes off. The summon window asks through
  // assistant:ask like the view does, so it shares the one question at a time (rule 9).

  let presence: AssistantPresence = ASSISTANT_PRESENCE_IDLE
  let summonShortcut = ''
  // Push-to-talk (phase 6): what the window recording says it is doing, and which window. Laid
  // over the main window's presence, with Argos speaking, for the summon window and the orb.
  let voicePhase: AssistantVoicePhase = 'idle'
  let voicePhaseOwner: WebContents | null = null
  let voicePhaseTimer: ReturnType<typeof setTimeout> | null = null
  const watchedOwners = new WeakSet<WebContents>()

  const effectivePresence = (): AssistantPresence => voicePresence(presence, { phase: voicePhase, speaking: isSpeaking() })

  const sendPresence = (): void => {
    const p = effectivePresence()
    for (const wc of deps.windows.presenceTargets()) {
      if (!wc.isDestroyed()) wc.send('assistant:presence', p)
    }
  }

  /** Sets the voice phase; a phase other than idle ends by itself after VOICE_PHASE_MAX_MS
   *  or when its window goes, so the orb never stays on listen. */
  function setVoicePhase(phase: AssistantVoicePhase, owner: WebContents | null): void {
    if (voicePhaseTimer) clearTimeout(voicePhaseTimer)
    voicePhaseTimer = null
    const changed = phase !== voicePhase
    voicePhase = phase
    voicePhaseOwner = phase === 'idle' ? null : owner
    if (phase !== 'idle') {
      voicePhaseTimer = setTimeout(() => setVoicePhase('idle', null), VOICE_PHASE_MAX_MS)
      if (owner && !watchedOwners.has(owner)) {
        watchedOwners.add(owner)
        owner.once('destroyed', () => {
          if (voicePhaseOwner === owner) setVoicePhase('idle', null)
        })
      }
    }
    if (changed) sendPresence()
  }

  // Voice out: one utterance at a time (assistant-speech.ts), on only with the gate and the pref.
  startAssistantSpeech({
    voiceOutOn: () => assistantOn() && getConfig().assistantPrefs.voiceOut === true,
    engine: () => getConfig().assistantPrefs.voiceEngine,
    onSpeaking: () => sendPresence()
  })

  const syncWindows = (): void => {
    const on = assistantOn()
    if (!on) {
      // Nothing Argos started outlives its switch: the question in flight stops, and the
      // presence is forgotten so a window made later starts idle.
      assistantAsk?.abort.abort('stopped')
      presence = ASSISTANT_PRESENCE_IDLE
      // Nor does its voice: what is said stops, and a recording is forgotten.
      stopSpeaking('off')
      setVoicePhase('idle', null)
      // No card outlives the gate either.
      void proposals.expireAll('gate')
    }
    const want = on ? assistantWindowsWanted(true, getConfig().assistantPrefs, deps.takenShortcuts()) : ASSISTANT_WINDOWS_NONE
    try {
      summonShortcut = deps.windows.sync(want)
    } catch (err: unknown) {
      summonShortcut = ''
      console.warn('[assistant] could not set up its windows:', err instanceof Error ? err.message : String(err))
    }
  }

  // From the main window only, whenever its orb state, its unseen count or what waits
  // changes. Cleaned field by field, cached, and passed on to the summon window and the orb.
  ipcMain.on('assistant:presence', (event, raw: unknown) => {
    if (!assistantOn() || !deps.isMainWindow(event.sender)) return
    const next = cleanPresence(raw)
    if (!next || samePresence(next, presence)) return
    presence = next
    sendPresence()
  })

  // For a window that has just opened: the last presence the main window sent.
  ipcMain.handle('assistant:presence-get', (): AssistantPresence | null => (assistantOn() ? effectivePresence() : null))

  // The counts the chips and the morning line pick their fixed text from. Never a model.
  ipcMain.handle('assistant:glance', async (): Promise<AssistantGlanceResult> => {
    if (!assistantOn()) return null
    const now = Date.now()
    const runs = await deps
      .getOpsLedger()
      .listRuns({ limit: SNAPSHOT_RUNS_READ })
      .then((r) => (r.ok ? r.runs : []))
      .catch(() => [])
    // One entry per unanswered request, with its session when it has one.
    const waitingOn = (pending: ReadonlyMap<string, { req: Record<string, unknown> }>): string[] =>
      [...pending.values()].map((p) => (typeof p.req.appSessionId === 'string' ? p.req.appSessionId : ''))
    const askedToday = quietly('read the usage', () => store().usageFile().days[dayOf(now)]?.questions) ?? 0
    return glanceOf({
      now,
      runs,
      terminalIds: deps.listTerminals().map((info) => info.id),
      busyTerminalIds: deps.busyTerminals(),
      waitingTerminalIds: deps.waitingTerminals(),
      opsWaitingSessionIds: [...waitingOn(deps.pendingApprovals), ...waitingOn(deps.pendingOperatorAsks)],
      todos: quietly('read the todos', () => deps.companionStore().listTodos()) ?? [],
      askedToday
    })
  })

  // The summon window: shown or hidden (the orb's click, the shortcut), hidden (Escape,
  // blur), and the way back to the main window on the assistant view.
  ipcMain.on('assistant:summon-toggle', () => {
    if (assistantOn()) deps.windows.toggleSummon()
  })
  ipcMain.on('assistant:summon-hide', () => {
    if (assistantOn()) deps.windows.hideSummon()
  })
  // The mini orb pressed and let go: a drag, or a click that toggles the summon window.
  ipcMain.on('assistant:orb-drag', (event, phase: unknown) => {
    if (!assistantOn() || (phase !== 'start' && phase !== 'end' && phase !== 'cancel')) return
    deps.windows.orbDrag(event.sender, phase)
  })
  ipcMain.on('assistant:open-main', () => {
    if (!assistantOn()) return
    deps.windows.hideSummon()
    deps.showMainOnAssistant()
  })

  // The summon accelerator that registered, '' for none (empty in the prefs, taken by the
  // app, or refused by the system): what Settings shows beside the one asked for.
  ipcMain.handle('assistant:summon-shortcut', (): string => (assistantOn() ? summonShortcut : ''))

  // ─── Voice (phase 6) ────────────────────────────────────────────────────────
  // Push-to-talk in the main window or the summon window, held in the window (Electron's
  // global shortcuts have no key-up). The window records, main transcribes on this computer
  // with the companion's dictation, and the text goes back to the window that recorded, which
  // only ever puts it in the line to ask: no handler here asks, confirms or dismisses
  // anything (rules 1 and 8). Each refuses unless the gate and voice in are on, from one of
  // those two windows. Model status and install are the companion's own
  // (companion:voice-status, companion:voice-install).

  ipcMain.handle('assistant:voice-transcribe', async (event, clip: unknown): Promise<CompanionVoiceResult> => {
    if (!mayRecord(event.sender)) return { ok: false, error: 'unavailable' }
    const bytes = clip instanceof ArrayBuffer ? new Uint8Array(clip) : clip instanceof Uint8Array ? clip : null
    if (!bytes) return { ok: false, error: 'invalid' }
    if (bytes.byteLength > MAX_CLIP_BYTES) return { ok: false, error: 'too-long' }
    const r = await deps.voice.transcribe(bytes)
    // Switched off while it transcribed: the words go nowhere.
    if (!mayRecord(event.sender)) return { ok: false, error: 'unavailable' }
    return r
  })

  // The user pressed to talk: Argos stops speaking, and the recognizer loads meanwhile.
  ipcMain.on('assistant:voice-prepare', (event) => {
    if (!mayRecord(event.sender)) return
    stopSpeaking('barge-in')
    deps.voice.prepare()
  })

  // What the recording window is doing, for the orb: recording is listen, transcribing is
  // think. Idle is taken only from the window that set the phase.
  ipcMain.on('assistant:voice-phase', (event, phase: unknown) => {
    if (!isVoicePhase(phase)) return
    if (phase === 'idle') {
      if (!voicePhaseOwner || voicePhaseOwner === event.sender) setVoicePhase('idle', null)
      return
    }
    if (!mayRecord(event.sender)) return
    if (phase === 'recording') stopSpeaking('barge-in')
    setVoicePhase(phase, event.sender)
  })

  // The window that spoke says it ended (or had no voice for the language); matched to what
  // was sent to it, ignored otherwise.
  ipcMain.on('assistant:speech-ended', (event, raw: unknown) => speechEnded(event.sender, raw))

  // The user talked, typed, clicked, pressed Escape, or the window hid: stop speaking.
  ipcMain.on('assistant:speech-barge', () => stopSpeaking('barge-in'))

  return {
    syncWindows,
    micSurfaceOf,
    gateOn: assistantOn,
    // Retention is kept whatever the switches say: what was saved for N days is gone after N
    // days, even while the assistant is off. Nothing is created when nothing was saved.
    pruneOnStart: () => void quietly('prune the conversations', () => store().prune(getConfig().assistantPrefs.retentionDays))
  }
}
