import { BrowserWindow, ipcMain } from 'electron'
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
  buildSnapshot,
  classifyAskError,
  cleanHistory,
  cleanPinned,
  mayAskAssistant,
  snapshotRunIds,
  type AssistantSnapshot,
  type SnapshotSources
} from './assistant-pure'
import { ASSISTANT_SERVER, ASSISTANT_TOOL_IDS, toolNameOf } from './assistant-tools-pure'
import { assistantToolServer } from './assistant-tools'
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
  getOpsLedger: () => Pick<OpsLedger, 'listRuns' | 'readRun' | 'readSession'>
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
}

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
  | { ok: true; text: string; costUsd: number; model: string; conversationId: string; turnId?: string; firstDeltaMs?: number }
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
}

const ASSISTANT_TIMEOUT_MS = 60_000

/** How many runs the snapshot reads: the list shows the newest eight, but today's counts
 *  are taken over all of these, so a busy day is not cut at eight. */
const SNAPSHOT_RUNS_READ = 50

const assistantOn = (): boolean => mayAskAssistant(isDevModeOn(), getConfig().assistant === true)

/** What Argos is told about the app right now (read here, picked field by field there),
 *  and the run behind each intervention it numbers, for the lookups to resolve. */
async function assistantSnapshot(
  deps: AssistantIpcDeps
): Promise<{ snapshot: AssistantSnapshot; runIds: string[]; chats: Pick<SnapshotSources, 'chats' | 'busyTerminalIds' | 'waitingTerminalIds'> }> {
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
  const snapshot = buildSnapshot({
    now: Date.now(),
    runs,
    terminalIds: deps.listTerminals().map((info) => info.id),
    busyTerminalIds,
    waitingTerminalIds,
    opsWaitingSessionIds: [...waitingOn(deps.pendingApprovals), ...waitingOn(deps.pendingOperatorAsks)],
    chats,
    servers: deps.listHosts().map((h) => ({ name: h.name, production: h.production })),
    todos: deps.companionStore().listTodos()
  })
  // The same read serves the recent_chats lookup: what it lists is what this question saw.
  return { snapshot, runIds: snapshotRunIds({ runs }), chats: { chats, busyTerminalIds, waitingTerminalIds } }
}

export function registerAssistantIpc(deps: AssistantIpcDeps): AssistantIpcHandle {
  let assistantAsk: { askId: string; abort: AbortController } | null = null
  let storeCache: AssistantStore | null = null
  const store = (): AssistantStore => (storeCache ??= createAssistantStore(deps.assistantDir()))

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
    }
    const askId = typeof p.askId === 'string' ? p.askId.slice(0, 64) : ''
    const question = typeof p.question === 'string' ? p.question.trim().slice(0, ASSISTANT_QUESTION_MAX) : ''
    if (!askId || !question) return { ok: false, reason: 'empty' }
    // Only a Claude model answers for now. On Codex and Gemini the check at init proves
    // nothing (their adapters report no tools) and their read-only modes still hold a shell,
    // so "it cannot act" would be a sentence, not a check. Refused until a spike shows
    // otherwise.
    const prefs = getConfig().assistantPrefs
    // The model is the tier the user chose (Settings), resolved against the default model's
    // provider: a tier never moves Argos onto another provider.
    const policy = resolvePolicy({ profile: 'assistant', mcpServerNames: [ASSISTANT_SERVER], assistantTier: prefs.model })
    const providerId = providerFor(policy.model)
    if (providerId !== 'claude') return { ok: false, reason: 'provider' }
    if (assistantAsk) return { ok: false, reason: 'busy' }
    // The day's budget, from Argos's own tally (its runs leave no session for the Usage view
    // to count). Checked here, before anything runs: nothing else starts a model.
    const budget = quietly('read the usage', () => budgetSpent(store().usageFile(), dayOf(Date.now()), prefs.dailyBudgetUsd))
    if (budget?.spent) return { ok: false, reason: 'budget', budgetUsd: prefs.dailyBudgetUsd, spentUsd: budget.costUsd }
    // The renderer's id for the conversation it continues, or a new one. Only ever a value
    // in a turn, never a file name.
    const conversationId = isStoreId(p.conversationId) ? p.conversationId : newStoreId('conv')

    const abort = new AbortController()
    assistantAsk = { askId, abort }
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      abort.abort('timeout')
    }, ASSISTANT_TIMEOUT_MS)
    try {
      const { snapshot, runIds, chats } = await assistantSnapshot(deps)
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
          canPropose: false
        },
        facts: quietly('read the facts', () => store().listFacts().map((f) => f.text)) ?? [],
        pinned: cleanPinned(p.pinned)
      })
      const ledger = deps.getOpsLedger()
      const server = await assistantToolServer(runIds, {
        readRun: (runId, around) => ledger.readRun(runId, around),
        getWeek,
        listSprints,
        lastPlanUsage,
        listChats: () => chats,
        listNotes: () => deps.companionStore().listNotes(),
        cliUpdates: cliUpdatesState,
        now: Date.now
      })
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
        allowedToolIds: ASSISTANT_TOOL_IDS,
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
      return { ok: true, text, costUsd: out.costUsd, model: policy.model, conversationId, ...(turnId ? { turnId } : {}), firstDeltaMs: out.firstDeltaMs }
    } catch (err: unknown) {
      if (abort.signal.aborted) return { ok: false, reason: timedOut ? 'timeout' : 'stopped' }
      const error = err instanceof Error ? err.message : String(err)
      const reason = classifyAskError({ text: error }, providerId)
      console.warn(`[assistant] the question failed (${reason}):`, error)
      return { ok: false, reason }
    } finally {
      clearTimeout(timer)
      if (assistantAsk?.askId === askId) assistantAsk = null
    }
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
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('config:assistant-prefs', prefs)
    }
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

  return {
    // Retention is kept whatever the switches say: what was saved for N days is gone after N
    // days, even while the assistant is off. Nothing is created when nothing was saved.
    pruneOnStart: () => void quietly('prune the conversations', () => store().prune(getConfig().assistantPrefs.retentionDays))
  }
}
