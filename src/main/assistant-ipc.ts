import { BrowserWindow, ipcMain } from 'electron'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { getConfig, providerFor, setAssistantPrefs } from './config'
import { isLabsOn } from './labs'
import { resolvePolicy } from './ai-policy'
import { getEngine } from './providers/registry'
import { readJsonFile } from './json-file'
import { getWeek } from './planner'
import { listSprints } from './sprints'
import { lastPlanUsage } from './plan-usage'
import type { OpsLedger } from './ops-audit'
import type { CompanionStore } from './companion-store'
import type { Language } from '../shared/i18n'
import {
  ASSISTANT_QUESTION_MAX,
  buildAskPrompt,
  buildSnapshot,
  cleanHistory,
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

// ─── Argos, the assistant (labs) ──────────────────────────────────────────────
//
// A question typed in the assistant view, answered by a headless run with no built-in tool:
// it reads a snapshot of the app's state written into its prompt (assistant-pure.ts) and
// may look a few things up through an in-process server of read-only tools
// (assistant-tools.ts). It can reach nothing else: the run is stopped if it starts with any
// tool that is not one of those (assistant-run.ts). Hidden is main's promise too, so every
// handler here refuses unless labs and the assistant's own switch are both on. One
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
  companionStore: () => Pick<CompanionStore, 'listTodos'>
  currentLanguage: () => Language
  buildSubprocessEnv: () => Record<string, string | undefined>
}

export type AssistantAskResult =
  | { ok: true; text: string; costUsd: number; firstDeltaMs?: number }
  | { ok: false; reason: 'labs-off' | 'provider' | 'busy' | 'empty' | 'stopped' | 'timeout' | 'error'; error?: string }

const ASSISTANT_TIMEOUT_MS = 60_000

/** How many runs the snapshot reads: the list shows the newest eight, but today's counts
 *  are taken over all of these, so a busy day is not cut at eight. */
const SNAPSHOT_RUNS_READ = 50

const assistantOn = (): boolean => mayAskAssistant(isLabsOn(), getConfig().assistant === true)

/** What Argos is told about the app right now (read here, picked field by field there),
 *  and the run behind each intervention it numbers, for the lookups to resolve. */
async function assistantSnapshot(deps: AssistantIpcDeps): Promise<{ snapshot: AssistantSnapshot; runIds: string[] }> {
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
  const snapshot = buildSnapshot({
    now: Date.now(),
    runs,
    terminalIds: deps.listTerminals().map((info) => info.id),
    busyTerminalIds: deps.busyTerminals(),
    waitingTerminalIds: deps.waitingTerminals(),
    opsWaitingSessionIds: [...waitingOn(deps.pendingApprovals), ...waitingOn(deps.pendingOperatorAsks)],
    chats,
    servers: deps.listHosts().map((h) => ({ name: h.name, production: h.production })),
    todos: deps.companionStore().listTodos()
  })
  return { snapshot, runIds: snapshotRunIds({ runs }) }
}

export function registerAssistantIpc(deps: AssistantIpcDeps): void {
  let assistantAsk: { askId: string; abort: AbortController } | null = null

  ipcMain.handle('assistant:ask', async (event, payload: unknown): Promise<AssistantAskResult> => {
    if (!assistantOn()) return { ok: false, reason: 'labs-off' }
    const p = (payload && typeof payload === 'object' ? payload : {}) as { askId?: unknown; question?: unknown; history?: unknown }
    const askId = typeof p.askId === 'string' ? p.askId.slice(0, 64) : ''
    const question = typeof p.question === 'string' ? p.question.trim().slice(0, ASSISTANT_QUESTION_MAX) : ''
    if (!askId || !question) return { ok: false, reason: 'empty' }
    // Only a Claude model answers for now. On Codex and Gemini the check at init proves
    // nothing (their adapters report no tools) and their read-only modes still hold a shell,
    // so "it cannot act" would be a sentence, not a check. Refused until a spike shows
    // otherwise.
    const policy = resolvePolicy({ profile: 'assistant', mcpServerNames: [ASSISTANT_SERVER] })
    const providerId = providerFor(policy.model)
    if (providerId !== 'claude') return { ok: false, reason: 'provider' }
    if (assistantAsk) return { ok: false, reason: 'busy' }

    const abort = new AbortController()
    assistantAsk = { askId, abort }
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      abort.abort('timeout')
    }, ASSISTANT_TIMEOUT_MS)
    try {
      const { snapshot, runIds } = await assistantSnapshot(deps)
      const prompt = buildAskPrompt({
        snapshot,
        history: cleanHistory(p.history),
        question,
        language: deps.currentLanguage() === 'pt-PT' ? 'pt-PT' : 'en',
        // What it says about itself is what this run is: the model it starts with, the
        // lookups it is handed below. Nothing is saved yet, whatever the prefs say: phase 2
        // flips memory when conversations are kept.
        self: {
          model: policy.model,
          provider: providerId,
          lookups: [...ASSISTANT_TOOL_IDS].flatMap((id) => toolNameOf(id) ?? []),
          memory: 'none',
          canPropose: false
        }
      })
      const ledger = deps.getOpsLedger()
      const server = await assistantToolServer(runIds, {
        readRun: (runId, around) => ledger.readRun(runId, around),
        getWeek,
        listSprints,
        lastPlanUsage,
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
      // A run stopped for its tools is an error, not a stop the user asked for.
      if (out.foreign) {
        console.warn('[assistant] stopped a run that held other tools:', out.foreign.join(', '))
        return { ok: false, reason: 'error', error: out.error }
      }
      if (out.aborted || abort.signal.aborted) return { ok: false, reason: timedOut ? 'timeout' : 'stopped' }
      if (out.error) {
        // The view only says it could not answer; why is for the log.
        console.warn('[assistant] the question failed:', out.error)
        return { ok: false, reason: 'error', error: out.error }
      }
      console.log(`[assistant] answered; first words after ${out.firstDeltaMs ?? '-'} ms`)
      return { ok: true, text: out.text.trim(), costUsd: out.costUsd, firstDeltaMs: out.firstDeltaMs }
    } catch (err: unknown) {
      if (abort.signal.aborted) return { ok: false, reason: timedOut ? 'timeout' : 'stopped' }
      const error = err instanceof Error ? err.message : String(err)
      console.warn('[assistant] the question failed:', error)
      return { ok: false, reason: 'error', error }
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
  // every assistant handler is, while labs or the assistant's switch is off: the prefs are
  // answered as they stand, nothing is saved and no window is told.
  ipcMain.handle('config:set-assistant-prefs', (_, patch: unknown): AssistantPrefs => {
    if (!assistantOn()) return getConfig().assistantPrefs
    const prefs = setAssistantPrefs(patch)
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('config:assistant-prefs', prefs)
    }
    return prefs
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
}
