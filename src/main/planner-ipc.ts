/**
 * The Planner and the sprint board: the week and the sprints as saved, the model's help
 * with a week (planner:assist), the standup draft, and the backlog backfill from a forge's
 * MCP. Also what a confirmed Planner card of Argos runs through (applyPlannerIntent). A
 * saved or deleted sprint tells the companion through registerPlannerIpc's deps.
 */
import { ipcMain } from 'electron'
import * as os from 'os'
import { randomUUID } from 'crypto'
import { CHEAP_CEILING, resolvePolicy } from './ai-policy'
import { getEngine } from './providers/registry'
import { collectText } from './providers/collect'
import { buildPrompt } from './headless-prompt'
import { buildSubprocessEnv } from './auth'
import { getConfig, isProviderEnabled, providerFor } from './config'
import { accountConfigDir } from './accounts'
import { providerAccountEnv } from './provider-accounts'
import { listMcpServers, mcpServersForProject } from './mcp'
import { getWeek, saveWeek, WeekPlan } from './planner'
import { listSprints, loadSprints, saveSprint, deleteSprint, Sprint } from './sprints'
import {
  BackfillKind,
  buildBacklogBackfillPrompt,
  buildProjectProbePrompt,
  filterBackfillRows
} from './sprint-backfill-pure'
import {
  BACKFILL_TIMEOUT_MS,
  PLANNER_ASSIST_TIMEOUT_MS,
  STANDUP_TIMEOUT_MS,
  backfillRunRequest,
  forgeReadToolNames,
  forgeServerConfig,
  remoteForPrompt,
  withTimeout
} from './sprint-backfill-run-pure'
import { decideForgeTextRun, providerDisplayName, type ForgeTextRunDecision } from './forge-text-run-pure'
import { Forge, forgeFromRemote, pickForgeServer } from './forge-pure'
import { getLog, getRemoteUrl } from './git'
import { runWslOneShot, wslClaudeConfinesRun } from './wsl'
import type { PlannerIntent } from './assistant-proposals-pure'
import { moveSprintItem, plannerDayIndex, withPlannerTask } from '../shared/assistant-planner'
import { buildAssistPrompt, buildStandupPrompt, extractJson, type PlannerAssistMode } from './planner-ai-pure'
import { t } from './i18n'
import { sendToMainWindow } from './main-window'

export interface PlannerIpcDeps {
  /** A sprint changed: the companion's promoted todos read their status through it. */
  companionSprintChanged: () => void
}
// Set by registerPlannerIpc, which index.ts calls while it loads: before any sprint is saved.
let deps: PlannerIpcDeps

/** `planner:save`: a week saved as given. Also what a confirmed Planner card of Argos saves through. */
function plannerSave(week: WeekPlan): WeekPlan {
  return saveWeek(week)
}

/** `sprint:save`: a sprint saved as given, and the Companion told (its promoted todos read
 *  through to the sprint). Also what a confirmed sprint move of Argos saves through. */
function sprintSave(sprint: Sprint): Sprint {
  const saved = saveSprint(sprint)
  deps.companionSprintChanged()
  return saved
}

/**
 * A Planner card of Argos the user confirmed (assistant-ipc.ts), run through the same paths
 * as the Planner's own controls: the task is added as the Planner's "add a task" adds it and
 * saved as `planner:save` saves; the item is moved as the sprint board's "move" moves it and
 * both sprints saved as `sprint:save` saves (the shared edits are in
 * src/shared/assistant-planner.ts). Everything is read again from disk at the click: an
 * item that left its sprint, or a sprint closed or gone since, is not moved. The main
 * window is told, so a Planner it shows reads the change instead of saving over it.
 */
export function applyPlannerIntent(intent: PlannerIntent): boolean {
  switch (intent.kind) {
    case 'planner-task': {
      // A week that cannot be read is not added to: the card fails rather than save over it.
      let current: WeekPlan
      try {
        current = getWeek(intent.weekStart)
      } catch {
        return false
      }
      const next = withPlannerTask(current, { title: intent.title, day: plannerDayIndex(intent.day) }, randomUUID())
      if (!next) return false
      plannerSave(next)
      sendToMainWindow('planner:changed', { weekStart: intent.weekStart })
      return true
    }
    case 'sprint-move': {
      const sprints = listSprints()
      const from = sprints.find((s) => s.id === intent.fromSprintId)
      const to = sprints.find((s) => s.id === intent.toSprintId)
      const moved = from && to ? moveSprintItem(from, to, intent.itemId, Date.now()) : null
      if (!moved) return false
      // The target first: a failure between the two writes leaves the item in both, never in neither.
      sprintSave(moved.to)
      sprintSave(moved.from)
      sendToMainWindow('sprints:changed')
      return true
    }
  }
}

/** Why a forge-text task (or another run over text a model must not act on) was not run, in one sentence for the user. */
export function forgeTextRefusal(d: Pick<Extract<ForgeTextRunDecision, { run: false }>, 'reason' | 'provider'>, distro?: string): string {
  return d.reason === 'wsl-cli'
    ? t('main.ipc.ai.forgeText.wslCli', { distro: distro ?? 'WSL' })
    : t('main.ipc.ai.forgeText.noClaude', { provider: providerDisplayName(d.provider) })
}

/** What the user is told when a forge-text task ran on Claude Code instead of the model picked. */
function forgeTextNotice(d: Extract<ForgeTextRunDecision, { run: true }>): string | undefined {
  return d.movedFrom ? t('main.ipc.ai.forgeText.movedToClaude', { provider: providerDisplayName(d.movedFrom) }) : undefined
}

/** Registers the handlers; called once, from index.ts as it loads. */
export function registerPlannerIpc(d: PlannerIpcDeps): void {
  deps = d

  ipcMain.handle('planner:get', (_, weekStart: string) => getWeek(weekStart))

  ipcMain.handle('planner:save', (_, week: WeekPlan) => plannerSave(week))

  // ─── Sprints (Scrum board / standups / burndown) ───────────────────────────────

  ipcMain.handle('sprint:list', () => loadSprints())

  ipcMain.handle('sprint:save', (_, sprint: Sprint) => sprintSave(sprint))

  ipcMain.handle('sprint:delete', (_, id: string) => {
    const left = deleteSprint(id)
    deps.companionSprintChanged()
    return left
  })

  ipcMain.handle(
    'planner:assist',
    async (
      _,
      payload: {
        mode: PlannerAssistMode
        week: WeekPlan
        notes?: string
        images?: { mediaType: string; data: string }[]
        model?: string
        accountId?: string
      }
    ) => {
      const abort = new AbortController()
      const env = buildSubprocessEnv()
      // No claude.ai connectors: the policy is strict, and this stops them connecting at all.
      env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false'
      const policy = resolvePolicy({ profile: 'headless-reasoning', requestedModel: payload.model })
      // Account env depends on which provider the resolved model belongs to — `accountId` is
      // interpreted as an account of THAT provider, not always Claude.
      const providerId = providerFor(policy.model)
      if (providerId === 'claude') {
        const configDir = accountConfigDir(payload.accountId)
        if (configDir) {
          env.CLAUDE_CONFIG_DIR = configDir
          delete env.ANTHROPIC_API_KEY
        }
      } else {
        Object.assign(env, providerAccountEnv(providerId, payload.accountId))
      }
      try {
        const stream = getEngine(providerFor(policy.model)).run({
          prompt: buildPrompt(buildAssistPrompt(payload.mode, payload.week, payload.notes), payload.images, undefined, '') as string,
          ...policy,
          cwd: os.homedir(),
          env,
          abortController: abort,
          permissionMode: 'bypassPermissions'
        })

        const out = await withTimeout(collectText(stream), abort, PLANNER_ASSIST_TIMEOUT_MS)
        if (!out) return { ok: false as const, error: t('main.ipc.ai.timedOut', { s: PLANNER_ASSIST_TIMEOUT_MS / 1000 }), costUsd: 0 }
        const { text, costUsd, isError, errorText } = out

        if (isError) return { ok: false as const, error: errorText || t('main.ipc.ai.modelError'), costUsd }
        try {
          const data = extractJson(text)
          return { ok: true as const, data, costUsd }
        } catch {
          return { ok: false as const, error: t('main.ipc.ai.unparsableJson'), raw: text, costUsd }
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        return { ok: false as const, error: msg, costUsd: 0 }
      }
    }
  )

  // ─── Standup generation (git log + board state → draft standup) ─────────────────

  ipcMain.handle(
    'standup:generate',
    async (
      _,
      payload: {
        projectPath?: string
        date: string
        boardSummary?: string
        model?: string
        accountId?: string
      }
    ) => {
      // The board's items can come from the forge backfill (issue titles others wrote), so
      // the run is held to no tool at all, which only Claude Code can be (forge-text-run-pure.ts).
      const asked = payload.model || getConfig().defaultModel
      const decision = decideForgeTextRun({
        model: asked,
        provider: providerFor(asked),
        accountId: payload.accountId,
        place: 'local',
        claudeEnabled: isProviderEnabled('claude'),
        claudeModel: CHEAP_CEILING.claude
      })
      if (!decision.run) return { ok: false as const, error: forgeTextRefusal(decision), costUsd: 0, commitCount: 0 }
      const notice = forgeTextNotice(decision)
      const abort = new AbortController()
      const env = buildSubprocessEnv()
      // No claude.ai connectors: the policy is strict, and this stops them connecting at all.
      env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false'
      const policy = resolvePolicy({ profile: 'headless-reasoning', requestedModel: decision.model })
      // The policy picks the provider from the model again: anything but Claude Code is not run.
      if (providerFor(policy.model) !== 'claude') {
        return { ok: false as const, error: forgeTextRefusal({ reason: 'no-claude', provider: providerFor(policy.model) }), costUsd: 0, commitCount: 0 }
      }
      const configDir = accountConfigDir(decision.accountId)
      if (configDir) {
        env.CLAUDE_CONFIG_DIR = configDir
        delete env.ANTHROPIC_API_KEY
      }
      let commits: { date: string; subject: string }[] = []
      try {
        if (payload.projectPath) {
          // 7-day window (not 3) so a standup still has commit context across weekends/gaps —
          // the prompt scopes "yesterday" to commits on or just before the standup date itself.
          commits = (await getLog(payload.projectPath, 7, true)).map((c) => ({ date: c.date, subject: c.subject }))
        }
      } catch {
        /* git is best-effort context — a failure just means no commits in the digest */
      }
      try {
        const stream = getEngine('claude').run({
          prompt: buildPrompt(buildStandupPrompt(payload.date, commits, payload.boardSummary), undefined, undefined, '') as string,
          ...policy,
          cwd: os.homedir(),
          env,
          abortController: abort,
          permissionMode: 'bypassPermissions'
        })
        const out = await withTimeout(collectText(stream), abort, STANDUP_TIMEOUT_MS)
        if (!out) return { ok: false as const, error: t('main.ipc.ai.timedOut', { s: STANDUP_TIMEOUT_MS / 1000 }), costUsd: 0, commitCount: commits.length, notice }
        const { text, costUsd, isError, errorText } = out
        if (isError) return { ok: false as const, error: errorText || t('main.ipc.ai.modelError'), costUsd, commitCount: commits.length, notice }
        try {
          const data = extractJson(text)
          return { ok: true as const, data, costUsd, commitCount: commits.length, notice }
        } catch {
          return { ok: false as const, error: t('main.ipc.ai.unparsableJson'), raw: text, costUsd, commitCount: commits.length, notice }
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        return { ok: false as const, error: msg, costUsd: 0, commitCount: commits.length, notice }
      }
    }
  )

  // ─── Sprint backfill (a forge's MCP → sprint items) ─────────────────────────────

  ipcMain.handle(
    'sprint:backfill',
    async (
      _,
      payload: {
        projectPath?: string
        instructions?: string
        model?: string
        accountId?: string
        probe?: boolean
        kind?: BackfillKind
        /** Overrides the forge derived from the git remote. */
        forge?: Forge
      }
    ) => {
      const asked = payload.model || getConfig().defaultModel

      // Find the forge MCP wherever it lives — local ~/.claude.json OR a WSL distro's.
      let servers: { name: string; source: string; scope?: string; url?: string; config?: Record<string, unknown> }[] = []
      try {
        servers = await listMcpServers()
      } catch {
        servers = []
      }
      // Which forge this project actually uses decides which MCP to run against, and
      // every noun in the prompt. The caller can say; otherwise the git remote does.
      const remoteUrl = payload.projectPath ? await getRemoteUrl(payload.projectPath) : ''
      const fromRemote = payload.projectPath ? forgeFromRemote(remoteUrl) : null
      const picked = pickForgeServer(servers, payload.forge ?? fromRemote)
      if (!picked) {
        return {
          ok: false as const,
          error: t('main.ipc.ai.noForgeMcp'),
          costUsd: 0
        }
      }
      const { server: forgeServer, forge } = picked

      // The run cannot read .git/config itself (no file tool, not in the project folder), so
      // the remote goes in the prompt, without any credential it holds.
      const remote = remoteForPrompt(remoteUrl)
      const promptText = payload.probe
        ? buildProjectProbePrompt(payload.instructions, forge, remote)
        : buildBacklogBackfillPrompt(payload.instructions, payload.kind ?? 'issues', forge, remote)
      const readTools = forgeReadToolNames(forgeServer.name, forge)

      // Which engine may read the forge, and where (forge-text-run-pure.ts). `source` is the
      // distro name for a server defined in WSL, 'local' otherwise; a WSL server runs on
      // that distro's own Claude Code, so a stdio server installed there can start.
      const distro = forgeServer.source && forgeServer.source !== 'local' ? forgeServer.source : null
      const provider = providerFor(asked)
      const claudeEnabled = isProviderEnabled('claude')
      // The distro's CLI is only asked when its answer can change the outcome.
      const wslCliConfines = distro && (provider === 'claude' || claudeEnabled) ? await wslClaudeConfinesRun(distro) : undefined
      const decision = decideForgeTextRun({
        model: asked,
        provider,
        accountId: payload.accountId,
        place: distro ? 'wsl' : 'local',
        claudeEnabled,
        wslCliConfines,
        claudeModel: CHEAP_CEILING.claude
      })
      if (!decision.run) return { ok: false as const, error: forgeTextRefusal(decision, distro ?? undefined), costUsd: 0 }
      const notice = forgeTextNotice(decision)
      const policy = resolvePolicy({
        profile: 'mcp-ask',
        requestedModel: decision.model,
        mcpToolNames: readTools
      })
      // The policy picks the provider from the model again: anything but Claude Code is not run.
      if (providerFor(policy.model) !== 'claude') {
        return { ok: false as const, error: forgeTextRefusal({ reason: 'no-claude', provider: providerFor(policy.model) }), costUsd: 0 }
      }

      // ── WSL-hosted MCP: that distro's `claude -p`, given the forge server alone.
      if (distro) {
        const wslConfig = forgeServerConfig(forgeServer.name, forgeServer.config, {})
        if (!wslConfig) return { ok: false as const, error: t('main.ipc.ai.noForgeMcp'), costUsd: 0 }
        const res = await runWslOneShot(distro, promptText, {
          model: policy.model,
          allowedTools: readTools,
          noAccountConnectors: true,
          mcpServers: { [forgeServer.name]: wslConfig },
          timeoutMs: BACKFILL_TIMEOUT_MS
        })
        if (!res.ok) return { ok: false as const, error: res.error || t('main.ipc.ai.wslBackfillFailed'), costUsd: 0, notice }
        try {
          const parsed = extractJson(res.text)
          if (payload.probe) return { ok: true as const, data: { ...(parsed as object), forge }, costUsd: 0, notice }
          const { items, warning } = filterBackfillRows(parsed, payload.kind ?? 'issues', forge)
          return { ok: true as const, data: { ...(parsed as object), items, forge }, warning, costUsd: 0, notice }
        } catch {
          return { ok: false as const, error: t('main.ipc.ai.unparsableJson'), raw: res.text, costUsd: 0, notice }
        }
      }

      // ── Local MCP: SDK path with the forge server alone (sprint-backfill-run-pure.ts).
      const serverConfig = forgeServerConfig(forgeServer.name, forgeServer.config, mcpServersForProject(payload.projectPath))
      if (!serverConfig) return { ok: false as const, error: t('main.ipc.ai.noForgeMcp'), costUsd: 0 }
      const abort = new AbortController()
      const env = buildSubprocessEnv()
      // No claude.ai connectors: the forge server comes from ~/.claude.json, never the account.
      env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false'
      const configDir = accountConfigDir(decision.accountId)
      if (configDir) {
        env.CLAUDE_CONFIG_DIR = configDir
        delete env.ANTHROPIC_API_KEY
      }
      try {
        const stream = getEngine('claude').run({
          prompt: buildPrompt(promptText, undefined, undefined, '') as string,
          ...backfillRunRequest({ policy, serverName: forgeServer.name, serverConfig, home: os.homedir() }),
          env,
          abortController: abort
        })
        const out = await withTimeout(collectText(stream), abort, BACKFILL_TIMEOUT_MS)
        if (!out) return { ok: false as const, error: t('main.ipc.ai.timedOut', { s: BACKFILL_TIMEOUT_MS / 1000 }), costUsd: 0, notice }
        const { text, costUsd, isError, errorText } = out
        if (isError) return { ok: false as const, error: errorText || t('main.ipc.ai.modelError'), costUsd, notice }
        try {
          const data = extractJson(text)
          if (payload.probe) return { ok: true as const, data: { ...(data as object), forge }, costUsd, notice }
          const { items, warning } = filterBackfillRows(data, payload.kind ?? 'issues', forge)
          return { ok: true as const, data: { ...(data as object), items, forge }, warning, costUsd, notice }
        } catch {
          return { ok: false as const, error: t('main.ipc.ai.unparsableJson'), raw: text, costUsd, notice }
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        return { ok: false as const, error: msg, costUsd: 0, notice }
      }
    }
  )
}
