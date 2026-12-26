import { app, nativeTheme } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { loadJsonFileGuarded, readJsonFile, writeJsonFileAtomic } from './json-file'
import { isPlainObject } from './json-load-pure'
import { UiPrefs, UiPrefsPatch, applyUiPatch, cleanStoredUi, cleanUiPatch, migrateUiPrefs, resolveUiPrefs } from './ui-prefs-pure'
import { cleanLimitsPatch, isModelId, loadLimits } from './config-values-pure'
import { isCompanionCharacter, type CompanionPrefs } from './companion-types'
import { cleanSubfolder, DEFAULT_OBSIDIAN_FOLDER } from './companion-obsidian-pure'
import { ASSISTANT_PREFS_DEFAULTS, cleanAssistantPrefs, type AssistantPrefs } from './assistant-prefs-pure'
import { devModeFromConfig } from './labs-pure'
import { carriedKeys, forgetCarried, withCarried, type Carried } from './config-carry-pure'
// i18n.ts reads getConfig() from here: a cycle, but both sides only call each other at
// run time, never while the modules load.
import { t } from './i18n'
import {
  DEFAULT_ENABLED_PROVIDERS,
  cleanEnabledProviders,
  defaultModelFor,
  withProviderEnabled,
  type EnabledProviders,
  type ProviderId
} from '../shared/providers'

export type { EnabledProviders, ProviderId } from '../shared/providers'

export interface ModelInfo {
  id: string
  label: string
  /** USD per 1M tokens */
  inputPrice: number
  outputPrice: number
  context: string
  provider: ProviderId
  /** True when this entry came from live catalog discovery, not our bundled/user data. */
  discovered?: boolean
}

// priceFor() matches by prefix and takes the first hit, so a point release
// ('claude-opus-5-5') must come before the id it extends ('claude-opus-5').
export const MODELS: ModelInfo[] = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5', inputPrice: 4, outputPrice: 20, context: '1M', provider: 'claude' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', inputPrice: 2, outputPrice: 10, context: '1M', provider: 'claude' },
  { id: 'claude-haiku-4-5', label: 'Haiku 4.5', inputPrice: 1, outputPrice: 5, context: '200K', provider: 'claude' },
  { id: 'claude-fable-5-1', label: 'Fable 5.1', inputPrice: 10, outputPrice: 50, context: '1M', provider: 'claude' },
  // Previous generation, still served — kept so existing chats and settings resolve.
  { id: 'claude-opus-5', label: 'Opus 5', inputPrice: 5, outputPrice: 25, context: '1M', provider: 'claude' },
  { id: 'claude-sonnet-5', label: 'Sonnet 5', inputPrice: 2, outputPrice: 10, context: '1M', provider: 'claude' },
  { id: 'claude-fable-5', label: 'Fable 5', inputPrice: 10, outputPrice: 50, context: '1M', provider: 'claude' },
  // Codex ids + context size confirmed locally via `codex debug models` (the
  // installed CLI's own catalog). Pricing is not in that catalog — sourced from
  // third-party trackers; worth a spot-check against platform.openai.com/pricing.
  { id: 'gpt-6-astra', label: 'GPT-6 Astra', inputPrice: 10, outputPrice: 50, context: '272K', provider: 'codex' },
  { id: 'gpt-6-sol', label: 'GPT-6 Sol', inputPrice: 2, outputPrice: 10, context: '272K', provider: 'codex' },
  { id: 'gpt-6-luna', label: 'GPT-6 Luna', inputPrice: 0.1, outputPrice: 0.5, context: '272K', provider: 'codex' },
  { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol', inputPrice: 5, outputPrice: 30, context: '272K', provider: 'codex' },
  { id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra', inputPrice: 2.5, outputPrice: 15, context: '272K', provider: 'codex' },
  { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna', inputPrice: 1, outputPrice: 6, context: '272K', provider: 'codex' },
  // Gemini ids/pricing from ai.google.dev's own model + pricing docs (not
  // locally confirmed — Gemini CLI has no offline catalog command like codex's,
  // and this machine isn't logged into Gemini yet to verify against a live call).
  { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro', inputPrice: 2, outputPrice: 12, context: '1M', provider: 'gemini' },
  { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash', inputPrice: 0.5, outputPrice: 3, context: '1M', provider: 'gemini' }
]

// Effective catalog. Starts as the bundled defaults and is replaced at launch by
// the merged catalog from models-catalog.ts (bundled + the user's models.json +
// live discovery), so pricing for a model we only learned about at runtime is
// used for cost math instead of silently falling back to MODELS[0].
let catalog: ModelInfo[] = MODELS

export function setCatalog(models: ModelInfo[]): void {
  catalog = models.length > 0 ? models : MODELS
}

/** The models and prices as they stand, the user's models.json included. */
export function getCatalog(): ModelInfo[] {
  return catalog
}

export function priceFor(modelId: string): ModelInfo {
  return catalog.find((m) => modelId.startsWith(m.id)) ?? MODELS[0]
}

export function providerFor(modelId: string | undefined): ProviderId {
  if (!modelId) return 'claude'
  return priceFor(modelId).provider
}

export interface UsageLimits {
  hourUsd: number
  sessionUsd: number
  weekUsd: number
}

// The appearance model and its rules live in ui-prefs-pure.ts, which imports nothing,
// so they can be tested without electron. Re-exported here because every existing
// importer says `from './config'`.
export type { UiPrefs, ThemeSettings, UiPrefsPatch } from './ui-prefs-pure'

export interface SystemPrefs {
  openAtLogin: boolean
  startMinimized: boolean
  closeToTray: boolean
  /** Preferred quick-launcher accelerator. '' = automatic (Alt+Space with fallback). */
  overlayShortcut: string
  /** Add an "Open with Argos" entry to the Explorer folder right-click menu (HKCU). */
  explorerContextMenu: boolean
}

/**
 * Where the reports and handovers of ops runs are saved. Absent = the default under the
 * home folder (`~/argos/reports`, `~/argos/interventions`), resolved when used, so a
 * profile moved to another machine follows that machine's home.
 *
 * And where the runbooks are: `runbooksDir`, a parent folder whose direct subfolders are
 * each a runbook, and `runbookFolders`, single runbooks picked one by one. Both are only
 * references: Argos reads the folders where they are and never copies or writes them.
 * `runbookFolders` absent (as opposed to empty) means the renderer has not yet moved its
 * old localStorage recents in.
 */
export interface OpsPrefs {
  reportsDir?: string
  handoversDir?: string
  runbooksDir?: string
  runbookFolders?: string[]
}

export type { CompanionPrefs } from './companion-types'

/** A hand-edited config cannot grow the loose runbook list without bound. */
export const OPS_MAX_RUNBOOK_FOLDERS = 100

export interface AppConfig {
  defaultModel: string
  limits: UsageLimits
  ui: UiPrefs
  system: SystemPrefs
  ops: OpsPrefs
  companion: CompanionPrefs
  /** Which agent CLIs the app offers (Settings, General). A CLI that is off is left out
   *  of every picker and of the model list; its chats and logins stay. */
  providers: EnabledProviders
  /** Bring the agent CLIs up to date in the background each time Argos opens
   *  (cli-updates.ts). Absent or anything but true is off. */
  updateClis?: boolean
  /** The failures the last launch-time update told the user about (failureSignature), so
   *  one that keeps failing is announced once, not at every launch. */
  cliUpdateFailures?: string
  /** The user agreed, on this machine, to Argos running Google's installer for Antigravity
   *  when `agy` is missing (agy-install.ts). Only an explicit true counts; a refusal is
   *  never stored. */
  agyInstallConsent?: boolean
  /** Developer mode: seven taps on the version in Settings unlock it, and the version then
   *  opens the Alpha menu. The experiments below are in effect only while it is on; locking
   *  it again keeps their switches as they were. See labs-pure.ts's devModeFromConfig for
   *  the configs saved before it existed. */
  devMode?: boolean
  /** The remote experiments' switch in the Alpha menu (credentials, gateways, VPNs).
   *  Absent or anything but true is off. Read through labs.ts's
   *  isLabsOn(), which also asks for developer mode. */
  labs?: boolean
  /** Argos, the assistant: its switch in the Alpha menu. Absent or anything but true is
   *  off; it is in effect only while developer mode is on too. */
  assistant?: boolean
  /** Argos's settings, one object for every phase of it (assistant-prefs-pure.ts). Its
   *  on/off switch is `assistant` above, not here. */
  assistantPrefs: AssistantPrefs
}

const COMPANION_DEFAULTS: CompanionPrefs = {
  character: 'dog',
  stayOnScreen: false,
  size: 'normal',
  shortcut: '',
  leadMinutes: 10,
  morningHour: 9,
  hideFromCapture: true,
  voice: false,
  voiceShortcut: '',
  walk: true,
  follow: false,
  focusAssist: true,
  askModel: true,
  obsidianVault: '',
  obsidianFolder: DEFAULT_OBSIDIAN_FOLDER,
  terminalAlerts: true,
  planAlerts: true
}

const configPath = path.join(app.getPath('userData'), 'config.json')
let config: AppConfig = {
  // Sonnet is the default: ~40% cheaper per token than Opus and ample for most
  // chat/coding turns. Opus/Fable remain one click away in the per-chat model picker.
  defaultModel: 'claude-sonnet-5-5',
  // 0 = no personal budget set (no % bar shown). These are user budgets, NOT Anthropic
  // plan limits, which are metered server-side and not readable locally.
  limits: { hourUsd: 0, sessionUsd: 0, weekUsd: 0 },
  ui: {
    theme: 'dark',
    palette: 'warm-rust',
    density: 'comfortable',
    fontSize: 'md',
    onboarded: false,
    showWeekPlanner: false
    // mode/light/dark are deliberately absent rather than spelled out: they get filled
    // in by migrateUiPrefs from theme/palette, which is the same path a config written
    // by an older build takes. One code path, exercised on every launch.
  },
  system: { openAtLogin: false, startMinimized: false, closeToTray: true, overlayShortcut: '', explorerContextMenu: false },
  ops: {},
  companion: { ...COMPANION_DEFAULTS },
  providers: { ...DEFAULT_ENABLED_PROVIDERS },
  assistantPrefs: { ...ASSISTANT_PREFS_DEFAULTS }
}

/**
 * Per-key backfill for `ui`, then migration, then resolution.
 *
 * `light`/`dark` are taken from the file or left absent — never half-seeded from the
 * defaults. migrateUiPrefs fills an absent side in from the user's own `palette`, and
 * it can only do that if the side is genuinely absent; a `{ palette: 'warm-rust' }`
 * placeholder would silently hand a Gruvbox user a Warm Rust light theme.
 */
function loadUiPrefs(defaults: UiPrefs, raw: unknown): UiPrefs {
  // Only what this build knows, each of the right type: a wrong value takes the default.
  const loaded = cleanStoredUi(raw)
  const merged: UiPrefs = { ...defaults, ...loaded }
  merged.light = loaded?.light ? { ...loaded.light } : undefined
  merged.dark = loaded?.dark ? { ...loaded.dark } : undefined
  return resolveUiPrefs(migrateUiPrefs(merged), nativeTheme.shouldUseDarkColors)
}

/** Set when config.json exists but could not be read (transient lock): saving would
 *  replace it with defaults, so saveConfig stays off for the session. */
let configUnreadable = false

/** What config.json held that this build does not keep (a newer build's settings): written
 *  back on every save, never read (config-carry-pure.ts). */
let carried: Carried = {}

export function loadConfig(): void {
  const result = loadJsonFileGuarded<Partial<AppConfig>>(configPath, isPlainObject)
  // `corrupt` was copied aside by the loader; `missing` is a fresh install. Both continue on defaults.
  configUnreadable = result.kind === 'unreadable'
  if (result.kind === 'ok') {
    const loaded = result.value
    try {
      config = {
        ...config,
        ...loaded,
        // A value that is not an id or an amount (an older or broken write) takes the default.
        defaultModel: isModelId(loaded.defaultModel) ? loaded.defaultModel : config.defaultModel,
        limits: loadLimits(loaded.limits, config.limits),
        ui: loadUiPrefs(config.ui, loaded.ui),
        // Backfill for configs saved by older versions that predate `system`.
        system: { ...config.system, ...(loaded.system ?? {}) },
        ops: cleanOpsPrefs(loaded.ops),
        companion: cleanCompanionPrefs(COMPANION_DEFAULTS, loaded.companion),
        providers: cleanEnabledProviders(loaded.providers),
        updateClis: loaded.updateClis === true,
        cliUpdateFailures: typeof loaded.cliUpdateFailures === 'string' ? loaded.cliUpdateFailures : undefined,
        agyInstallConsent: loaded.agyInstallConsent === true,
        devMode: devModeFromConfig(loaded.devMode, loaded.labs),
        labs: loaded.labs === true,
        assistant: loaded.assistant === true,
        assistantPrefs: cleanAssistantPrefs(ASSISTANT_PREFS_DEFAULTS, loaded.assistantPrefs)
      }
      carried = carriedKeys(loaded as Record<string, unknown>, config as unknown as Record<string, unknown>)
      return
    } catch {
      // keep defaults
    }
  }
  // No file, or an unreadable one: the defaults still have to go through migration,
  // so a fresh install hands the renderer the same shape a migrated config has.
  config.ui = loadUiPrefs(config.ui, undefined)
}

function saveConfig(): void {
  if (configUnreadable) {
    console.warn('[argos] config.json was unreadable at startup; not overwriting it with defaults')
    return
  }
  writeJsonFileAtomic(configPath, withCarried(config as unknown as Record<string, unknown>, carried))
}

export function getConfig(): AppConfig {
  return config
}

/** Sets the default model; a value that is not a model id is ignored and the saved one stays. */
export function setDefaultModel(modelId: unknown): void {
  if (!isModelId(modelId)) return
  config.defaultModel = modelId
  saveConfig()
}

export function isProviderEnabled(id: ProviderId): boolean {
  return config.providers[id]
}

/**
 * Turns one agent CLI on or off. The last one on stays on. When the CLI going off is the
 * default model's, the default moves to the first model of a CLI that is still on, so a
 * new chat never starts on the one just switched off.
 */
export function setProviderEnabled(id: ProviderId, on: boolean): { providers: EnabledProviders; defaultModel: string } {
  config.providers = withProviderEnabled(config.providers, id, on)
  config.defaultModel = defaultModelFor(config.defaultModel, providerFor(config.defaultModel), config.providers, catalog)
  saveConfig()
  return { providers: config.providers, defaultModel: config.defaultModel }
}

/** Lays the valid limits of a patch over the saved ones; anything else in it is ignored. */
export function setLimits(raw: unknown): UsageLimits {
  const limits = cleanLimitsPatch(raw)
  config.limits = { ...config.limits, ...limits }
  carried = forgetCarried(carried, 'limits', Object.keys(limits))
  saveConfig()
  return config.limits
}

export function setUiPrefs(prefs: UiPrefsPatch): UiPrefs {
  config.ui = applyUiPatch(config.ui, prefs, nativeTheme.shouldUseDarkColors)
  carried = forgetCarried(carried, 'ui', Object.keys(cleanUiPatch(prefs)))
  saveConfig()
  return config.ui
}

/**
 * Re-resolve the computed fields against the OS's current light/dark, and say whether
 * anything actually changed.
 *
 * This is what main/index.ts calls from nativeTheme's 'updated' event. The event fires
 * for more than a light/dark flip (accent colour, high contrast), and it fires while
 * `mode` may not be 'system' at all, so the caller needs the boolean to decide whether
 * a broadcast and a disk write are warranted rather than firing on every tick.
 */
export function reresolveUiPrefs(): { ui: UiPrefs; changed: boolean } {
  const next = resolveUiPrefs(config.ui, nativeTheme.shouldUseDarkColors)
  const changed = next.theme !== config.ui.theme || next.palette !== config.ui.palette
  config.ui = next
  if (changed) saveConfig()
  return { ui: config.ui, changed }
}

export function setSystemPrefs(prefs: Partial<SystemPrefs>): SystemPrefs {
  config.system = { ...config.system, ...prefs }
  saveConfig()
  return config.system
}

/** Records which failures were announced; true when they differ from the last ones. */
export function noteCliUpdateFailures(signature: string): boolean {
  const changed = (config.cliUpdateFailures ?? '') !== signature
  if (changed) {
    config.cliUpdateFailures = signature
    saveConfig()
  }
  return changed
}

export function setUpdateClis(on: boolean): boolean {
  config.updateClis = on === true
  saveConfig()
  return config.updateClis
}

/** Records that the user agreed to the Antigravity installer. There is no way back to
 *  false from here: a refusal is simply not stored. */
export function setAgyInstallConsent(): void {
  config.agyInstallConsent = true
  saveConfig()
}

/** Unlocks developer mode, or locks it again. The experiments' own switches are kept. */
export function setDevMode(on: boolean): boolean {
  config.devMode = on === true
  saveConfig()
  return config.devMode
}

/** Turns the experimental features on or off. Saved data is never touched either way. */
export function setLabs(on: boolean): boolean {
  config.labs = on === true
  saveConfig()
  return config.labs
}

/** Turns the assistant orb on or off. It only shows while developer mode is on as well. */
export function setAssistant(on: boolean): boolean {
  config.assistant = on === true
  saveConfig()
  return config.assistant
}

/** Lays a patch over Argos's settings, cleaned key by key; answers the saved settings. */
export function setAssistantPrefs(patch: unknown): AssistantPrefs {
  config.assistantPrefs = cleanAssistantPrefs(config.assistantPrefs, patch)
  saveConfig()
  return config.assistantPrefs
}

// ─── Companion ────────────────────────────────────────────────────────────────

/**
 * `patch` laid over `base`, a key at a time, keeping `base`'s value for anything of the
 * wrong type or out of range — the same function cleans a hand-edited config on load and
 * a Settings save, so neither can hand the window code a NaN lead or an hour of 25.
 */
function cleanCompanionPrefs(base: CompanionPrefs, patch: unknown): CompanionPrefs {
  const p = (typeof patch === 'object' && patch !== null ? patch : {}) as Record<string, unknown>
  const int = (v: unknown, min: number, max: number, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback
  return {
    character: isCompanionCharacter(p.character) ? p.character : base.character,
    stayOnScreen: typeof p.stayOnScreen === 'boolean' ? p.stayOnScreen : base.stayOnScreen,
    size: p.size === 'small' || p.size === 'normal' || p.size === 'large' ? p.size : base.size,
    shortcut: typeof p.shortcut === 'string' ? p.shortcut.trim() : base.shortcut,
    leadMinutes: int(p.leadMinutes, 0, 24 * 60, base.leadMinutes),
    morningHour: int(p.morningHour, 0, 23, base.morningHour),
    hideFromCapture: typeof p.hideFromCapture === 'boolean' ? p.hideFromCapture : base.hideFromCapture,
    voice: typeof p.voice === 'boolean' ? p.voice : base.voice,
    voiceShortcut: typeof p.voiceShortcut === 'string' ? p.voiceShortcut.trim() : base.voiceShortcut,
    walk: typeof p.walk === 'boolean' ? p.walk : base.walk,
    follow: typeof p.follow === 'boolean' ? p.follow : base.follow,
    focusAssist: typeof p.focusAssist === 'boolean' ? p.focusAssist : base.focusAssist,
    askModel: typeof p.askModel === 'boolean' ? p.askModel : base.askModel,
    // An absolute folder or '' (off); anything else keeps what was there.
    obsidianVault:
      typeof p.obsidianVault === 'string' && (p.obsidianVault.trim() === '' || path.isAbsolute(p.obsidianVault.trim()))
        ? p.obsidianVault.trim()
        : base.obsidianVault,
    obsidianFolder: typeof p.obsidianFolder === 'string' ? (cleanSubfolder(p.obsidianFolder) ?? base.obsidianFolder) : base.obsidianFolder,
    terminalAlerts: typeof p.terminalAlerts === 'boolean' ? p.terminalAlerts : base.terminalAlerts,
    planAlerts: typeof p.planAlerts === 'boolean' ? p.planAlerts : base.planAlerts
  }
}

export function setCompanionPrefs(patch: unknown): CompanionPrefs {
  config.companion = cleanCompanionPrefs(config.companion, patch)
  saveConfig()
  return config.companion
}

// ─── Ops folders ──────────────────────────────────────────────────────────────

const absDir = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() !== '' && path.isAbsolute(v.trim()) ? v.trim() : undefined

/** Same folder, ignoring a trailing separator and, on Windows, case and slash direction. */
const folderKey = (p: string): string => {
  const r = path.resolve(p)
  return process.platform === 'win32' ? r.toLowerCase() : r
}

/** Absolute paths only, first occurrence kept, capped. */
function cleanRunbookFolders(v: unknown[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of v) {
    const d = absDir(item)
    if (!d || seen.has(folderKey(d))) continue
    seen.add(folderKey(d))
    out.push(d)
    if (out.length >= OPS_MAX_RUNBOOK_FOLDERS) break
  }
  return out
}

/** Only absolute folder paths survive; anything else (a hand-edited file, an empty field) is the default. */
function cleanOpsPrefs(raw: unknown): OpsPrefs {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const out: OpsPrefs = {}
  const reportsDir = absDir(r.reportsDir)
  const handoversDir = absDir(r.handoversDir)
  const runbooksDir = absDir(r.runbooksDir)
  if (reportsDir) out.reportsDir = reportsDir
  if (handoversDir) out.handoversDir = handoversDir
  if (runbooksDir) out.runbooksDir = runbooksDir
  // Kept even when empty: an empty list is "moved in, then emptied", not "never set".
  if (Array.isArray(r.runbookFolders)) out.runbookFolders = cleanRunbookFolders(r.runbookFolders)
  return out
}

/** The ops folders that have a default under home. */
export type OpsDirKey = 'reportsDir' | 'handoversDir'

export interface OpsPrefsPatch {
  reportsDir?: string | null
  handoversDir?: string | null
  runbooksDir?: string | null
  runbookFolders?: string[] | null
}

/**
 * Set or clear the ops folders. A key given as null or '' goes back to the default (for
 * `runbooksDir`, none), a key left out keeps its value, and a path that is not absolute is
 * refused, not stored. `runbookFolders` replaces the whole list (null empties it); it is
 * deduplicated and capped, and one relative path in it refuses the patch.
 */
export function setOpsPrefs(patch: OpsPrefsPatch): { ok: true; ops: OpsPrefs } | { ok: false; error: string } {
  const p: Record<string, unknown> = patch && typeof patch === 'object' ? (patch as Record<string, unknown>) : {}
  const next: Record<string, unknown> = { ...config.ops }
  if ('runbookFolders' in p) {
    const v = p.runbookFolders
    if (v === null || v === undefined) next.runbookFolders = []
    else if (!Array.isArray(v)) return { ok: false, error: t('main.config.opsDirNotAbsolute', { path: String(v) }) }
    else {
      const bad = v.find((d) => !absDir(d))
      if (bad !== undefined) return { ok: false, error: t('main.config.opsDirNotAbsolute', { path: String(bad) }) }
      next.runbookFolders = v
    }
  }
  for (const key of ['reportsDir', 'handoversDir', 'runbooksDir'] as const) {
    if (!(key in p)) continue
    const v = p[key]
    if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) delete next[key]
    else if (typeof v !== 'string' || !path.isAbsolute(v.trim())) return { ok: false, error: t('main.config.opsDirNotAbsolute', { path: String(v) }) }
    else next[key] = v.trim()
  }
  config.ops = cleanOpsPrefs(next)
  carried = forgetCarried(carried, 'ops', Object.keys(p))
  saveConfig()
  return { ok: true, ops: config.ops }
}

const OPS_DEFAULT_DIRS: Record<OpsDirKey, string[]> = {
  reportsDir: ['argos', 'reports'],
  handoversDir: ['argos', 'interventions']
}

/** The effective folder for reports (`reportsDir`) or handovers (`handoversDir`): the setting, or its default under home. */
export function opsDir(which: OpsDirKey): string {
  return config.ops?.[which] ?? path.join(os.homedir(), ...OPS_DEFAULT_DIRS[which])
}

/**
 * The ops folders as the renderer shows them: the effective reports and handovers folders,
 * the runbooks folder (null when none) and the loose runbooks (null when never set, which
 * is what tells the renderer to move its old recents in).
 */
export function opsDirsView(): {
  reportsDir: string
  handoversDir: string
  runbooksDir: string | null
  runbookFolders: string[] | null
} {
  return {
    reportsDir: opsDir('reportsDir'),
    handoversDir: opsDir('handoversDir'),
    runbooksDir: config.ops?.runbooksDir ?? null,
    runbookFolders: config.ops?.runbookFolders ? [...config.ops.runbookFolders] : null
  }
}

// ─── Claude Code's own settings.json (effort, model) ──────────────────────────

const claudeSettingsPath = path.join(os.homedir(), '.claude', 'settings.json')

export function getClaudeSettings(): Record<string, unknown> {
  try {
    if (fs.existsSync(claudeSettingsPath)) {
      return readJsonFile<Record<string, unknown>>(claudeSettingsPath)
    }
  } catch {
    // ignore
  }
  return {}
}

export interface WriteResult {
  ok: boolean
  error?: string
}

/**
 * Atomically merge `patch` into ~/.claude/settings.json.
 *
 * Three cases:
 *   (a) File does not exist → create with the patch object.
 *   (b) File exists and parses successfully → deep-merge then write.
 *   (c) File exists but FAILS to parse → refuse to write; return an error so
 *       callers can surface it to the user instead of silently clobbering the file.
 *
 * The write is atomic: we write to a sibling temp file and rename over the
 * target, so a crash mid-write cannot corrupt settings.json.
 */
function writeClaudeSettings(patch: Record<string, unknown>): WriteResult {
  const dir = path.dirname(claudeSettingsPath)
  fs.mkdirSync(dir, { recursive: true })

  let existing: Record<string, unknown> = {}

  if (fs.existsSync(claudeSettingsPath)) {
    let raw: string
    try {
      raw = fs.readFileSync(claudeSettingsPath, 'utf-8')
      // Tolerate a UTF-8 BOM (external tools like PowerShell 5.1 write one).
      if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1)
    } catch (e) {
      return { ok: false, error: t('main.config.settingsReadFailed', { error: String(e) }) }
    }
    try {
      existing = JSON.parse(raw)
    } catch {
      // File exists but is not valid JSON (e.g. has JSONC comments or is corrupt).
      // Refuse to overwrite — the user must fix it manually.
      return {
        ok: false,
        error: t('main.config.settingsUnparsable')
      }
    }
  }

  const merged = { ...existing, ...patch }
  const tmp = claudeSettingsPath + '.tmp'
  try {
    fs.writeFileSync(tmp, JSON.stringify(merged, null, 2))
    fs.renameSync(tmp, claudeSettingsPath)
  } catch (e) {
    // Clean up temp file on failure if it exists
    try { fs.unlinkSync(tmp) } catch { /* ignore */ }
    return { ok: false, error: t('main.config.settingsWriteFailed', { error: String(e) }) }
  }

  return { ok: true }
}

// ─── Permissions ──────────────────────────────────────────────────────────────

export interface ClaudePermissions {
  allow: string[]
  deny: string[]
  ask: string[]
}

export function getClaudePermissions(): ClaudePermissions {
  const settings = getClaudeSettings()
  const raw = (settings.permissions ?? {}) as Record<string, unknown>
  return {
    allow: Array.isArray(raw.allow) ? (raw.allow as string[]) : [],
    deny: Array.isArray(raw.deny) ? (raw.deny as string[]) : [],
    ask: Array.isArray(raw.ask) ? (raw.ask as string[]) : []
  }
}

/**
 * Validate and coerce an incoming permissions object.
 * Returns a clean object or throws with a descriptive message.
 */
function coercePermissions(raw: unknown): ClaudePermissions {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(t('main.config.permissions.notObject'))
  }
  const r = raw as Record<string, unknown>
  const toStringArray = (v: unknown, key: string): string[] => {
    if (v === undefined || v === null) return []
    if (!Array.isArray(v)) throw new Error(t('main.config.permissions.notArray', { key }))
    return v.map((item, i) => {
      if (typeof item !== 'string') throw new Error(t('main.config.permissions.itemNotString', { key, i }))
      return item.trim()
    }).filter(Boolean)
  }
  return {
    allow: toStringArray(r.allow, 'allow'),
    deny: toStringArray(r.deny, 'deny'),
    ask: toStringArray(r.ask, 'ask')
  }
}

export function setClaudePermissions(raw: unknown): WriteResult & { permissions?: ClaudePermissions } {
  let perms: ClaudePermissions
  try {
    perms = coercePermissions(raw)
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }

  // Merge only allow/deny/ask; preserve all other sub-keys (additionalDirectories, defaultMode, …)
  const settings = getClaudeSettings()
  const existingPerms = (settings.permissions ?? {}) as Record<string, unknown>
  const mergedPerms = { ...existingPerms, allow: perms.allow, deny: perms.deny, ask: perms.ask }

  const result = writeClaudeSettings({ permissions: mergedPerms })
  if (!result.ok) return result
  return { ok: true, permissions: perms }
}

// ─── Hooks ────────────────────────────────────────────────────────────────────

/**
 * Open-ended on purpose, both of these. What comes through here is read out of the
 * user's own `settings.json` and written straight back into it, and Claude Code's hook
 * schema is not ours to pin down: `timeout` is already in it, and more will follow.
 * Modelling only the fields this app reads would turn every save into a silent delete
 * of the ones it does not.
 */
export interface ClaudeHookCommand {
  type: 'command'
  command: string
  [extra: string]: unknown
}

export interface ClaudeHookEntry {
  matcher?: string
  hooks: ClaudeHookCommand[]
  [extra: string]: unknown
}

export type ClaudeHooks = Record<string, ClaudeHookEntry[]>

export function getClaudeHooks(): ClaudeHooks {
  const settings = getClaudeSettings()
  const raw = settings.hooks
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return raw as ClaudeHooks
}

/**
 * Validate and coerce an incoming hooks object.
 * Returns a clean object or throws with a descriptive message.
 */
function coerceHooks(raw: unknown): ClaudeHooks {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(t('main.config.hooks.notObject'))
  }
  const r = raw as Record<string, unknown>
  const result: ClaudeHooks = {}
  for (const [event, entries] of Object.entries(r)) {
    if (!Array.isArray(entries)) throw new Error(t('main.config.hooks.eventNotArray', { event }))
    result[event] = entries.map((entry, i) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new Error(t('main.config.hooks.entryNotObject', { event, i }))
      }
      const e = entry as Record<string, unknown>
      if (!Array.isArray(e.hooks)) throw new Error(t('main.config.hooks.entryHooksNotArray', { event, i }))
      const cmds: ClaudeHookCommand[] = e.hooks.map((cmd, j) => {
        if (!cmd || typeof cmd !== 'object' || Array.isArray(cmd)) {
          throw new Error(t('main.config.hooks.hookNotObject', { event, i, j }))
        }
        const c = cmd as Record<string, unknown>
        if (typeof c.command !== 'string' || !c.command.trim()) {
          throw new Error(t('main.config.hooks.commandEmpty', { event, i, j }))
        }
        // Spread first, then assert the two fields this validator is responsible for:
        // everything else the user had on the hook rides along untouched.
        return { ...c, type: 'command' as const, command: c.command.trim() }
      })
      const hookEntry: ClaudeHookEntry = { ...e, hooks: cmds }
      if (typeof e.matcher === 'string' && e.matcher.trim()) hookEntry.matcher = e.matcher.trim()
      else delete hookEntry.matcher
      return hookEntry
    })
  }
  return result
}

export function setClaudeHooks(raw: unknown): WriteResult & { hooks?: ClaudeHooks } {
  let incomingHooks: ClaudeHooks
  try {
    incomingHooks = coerceHooks(raw)
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }

  // Merge incoming hooks with existing ones, preserving any event keys the UI
  // doesn't know about (unknown events stay untouched in the file).
  const existingHooks = getClaudeHooks()
  const mergedHooks: ClaudeHooks = { ...existingHooks, ...incomingHooks }

  // Remove event keys that were explicitly cleared (empty array → delete key)
  for (const [event, entries] of Object.entries(incomingHooks)) {
    if (entries.length === 0) {
      delete mergedHooks[event]
    }
  }

  const result = writeClaudeSettings({ hooks: mergedHooks })
  if (!result.ok) return result
  return { ok: true, hooks: mergedHooks }
}
