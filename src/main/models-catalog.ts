import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { MODELS, ModelInfo, isProviderEnabled, setCatalog } from './config'
import { forSpawn, resolveCodex } from './providers/cli-resolve'
import { readJsonFile } from './json-file'
import { DiscoveredModel, mergeCatalog, singleFlight } from './models-catalog-pure'

const execFileAsync = promisify(execFile)

/** How long a built catalog is reused before the next call re-probes. The
 *  picker asks for the catalog every time it mounts; without this, each open
 *  would spawn the Codex CLI and hit the network again. */
const CATALOG_TTL_MS = 30 * 60 * 1000

function overridesPath(): string {
  return path.join(app.getPath('userData'), 'models.json')
}

function cachePath(): string {
  return path.join(app.getPath('userData'), 'models-cache.json')
}

// User-writable override/extension file — `{ "models": [...] }`, same shape as
// the bundled MODELS array. Entries here win over bundled defaults by id, and
// unknown ids are added as new catalog entries.
function loadOverrides(): ModelInfo[] {
  try {
    const p = overridesPath()
    if (!fs.existsSync(p)) return []
    const raw = readJsonFile<{ models?: ModelInfo[] }>(p)
    return Array.isArray(raw.models) ? raw.models : []
  } catch {
    return []
  }
}

// Last successful discovery, so a launch with no network (or no credentials
// this session) still lists the models we've already seen instead of quietly
// shrinking the picker back to the bundled set.
function loadDiscoveryCache(): DiscoveredModel[] {
  try {
    const p = cachePath()
    if (!fs.existsSync(p)) return []
    const raw = readJsonFile<{ models?: DiscoveredModel[] }>(p)
    return Array.isArray(raw.models) ? raw.models : []
  } catch {
    return []
  }
}

function saveDiscoveryCache(models: DiscoveredModel[]): void {
  try {
    fs.writeFileSync(cachePath(), JSON.stringify({ fetchedAt: Date.now(), models }, null, 2))
  } catch {
    // best-effort — a cache we can't write just means we re-probe next launch
  }
}

// Best-effort: ask the installed Codex CLI for its own model catalog so a
// model it already knows about but we haven't added yet still shows up
// (flagged `discovered: true`) instead of silently missing. Never throws —
// a missing CLI, a parse failure, or a timeout all just skip discovery.
async function discoverCodexModels(): Promise<DiscoveredModel[]> {
  try {
    const { command, prefixArgs } = forSpawn(resolveCodex())
    // Prints JSON by default (there is no --json flag; passing one makes it exit
    // with a usage error). Each entry carries its full instructions, ~0.5 MB in all.
    const { stdout } = await execFileAsync(command, [...prefixArgs, 'debug', 'models'], {
      timeout: 4000,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true
    })
    if (!stdout) return []
    const parsed = JSON.parse(stdout)
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.models) ? parsed.models : []
    return list
      .map((m: unknown) => {
        // The CLI keys its entries by `slug`; `id` is kept for older builds.
        const entry = m as { slug?: string; id?: string; visibility?: string }
        const id = typeof m === 'string' ? m : (entry?.slug ?? entry?.id)
        if (typeof id !== 'string' || !id) return null
        // 'hide' marks internal/legacy entries the CLI keeps out of its own picker.
        if (typeof m === 'object' && entry?.visibility === 'hide') return null
        const ctx = typeof m === 'object' ? (m as { context_window?: number })?.context_window : undefined
        return { id, provider: 'codex' as const, maxInputTokens: ctx }
      })
      .filter((m): m is DiscoveredModel => m !== null)
  } catch {
    return []
  }
}

// Best-effort: ask the Anthropic Models API (GET /v1/models, via the SDK's
// `client.models.list()`) for the live catalog, so a Claude model released
// after this build still shows up (flagged `discovered: true`) instead of
// silently missing. The endpoint returns ids, display names and context
// windows — it does NOT return pricing, which is why a discovered entry has
// none and the picker says so rather than guessing.
//
// Credentials: we construct the client with no explicit key so the SDK runs
// its own resolution order — ANTHROPIC_API_KEY, then ANTHROPIC_AUTH_TOKEN,
// then an `ant auth login` OAuth profile on disk. Requiring an API key here
// used to skip discovery entirely for anyone signed in the normal way.
//
// Never throws — no credentials, a network failure, or a timeout all just
// skip discovery, and the on-disk cache covers the gap.
//
// The SDK is loaded here, on the first pass, rather than with the main bundle: it is only
// ever used for this call, and parsing it would otherwise hold up every launch before the
// window. A failure to load it skips discovery like any other.
async function discoverClaudeModels(): Promise<DiscoveredModel[]> {
  try {
    const { Anthropic } = await import('@anthropic-ai/sdk')
    const client = new Anthropic({ timeout: 4000, maxRetries: 0 })
    const out: DiscoveredModel[] = []
    for await (const model of client.models.list()) {
      if (!model?.id) continue
      out.push({
        id: model.id,
        provider: 'claude',
        label: model.display_name,
        // Added to the API in Mar 2026; older/proxied deployments may omit it,
        // in which case the context renders as '?' rather than a guess.
        maxInputTokens: (model as { max_input_tokens?: number }).max_input_tokens
      })
    }
    return out
  } catch {
    return []
  }
}

let cached: { at: number; models: ModelInfo[] } | null = null
// The discovery pass a read joins when one is already running (see singleFlight).
const pass = singleFlight<ModelInfo[]>()
// Bumped by invalidateModelsCatalog: a pass started before it does not fill the cache.
let generation = 0

/**
 * Effective model catalog: bundled defaults from config.ts, overridden or
 * extended by a user-writable models.json under userData, then extended again
 * by a live discovery pass (Anthropic's Models API + the Codex CLI) so a model
 * released after this build still appears, flagged as newly discovered.
 *
 * Result is memoized for CATALOG_TTL_MS; pass `force` to re-probe now.
 */
export async function buildModelsCatalog(force = false): Promise<ModelInfo[]> {
  if (!force && cached && Date.now() - cached.at < CATALOG_TTL_MS) return offered(cached.models)
  if (force) pass.drop()
  return offered(await pass.run(discoverAndMerge))
}

/** One discovery pass: the full catalog, every CLI's models included. */
async function discoverAndMerge(): Promise<ModelInfo[]> {
  const startedIn = generation
  // Run both discovery calls concurrently — one CLI/API being slow (or
  // hanging up to its own timeout) shouldn't serialize with the other. Codex is
  // not probed while it is switched off: that would spawn its CLI in the
  // background for a tool the user turned off.
  const codexOn = isProviderEnabled('codex')
  const [codex, claude] = await Promise.all([
    codexOn ? discoverCodexModels() : Promise.resolve([]),
    discoverClaudeModels()
  ])
  const live = [...claude, ...codex]

  // A pass that found nothing (offline, not logged in) must not erase what we
  // knew last time, so fall back to the cache instead of an empty list. When Codex
  // was skipped, its cached entries ride along with whatever else was found, so
  // saving the cache doesn't drop them and old Codex chats still price.
  const cache = loadDiscoveryCache()
  let discovered = live
  if (live.length > 0) {
    if (!codexOn) discovered = [...live, ...cache.filter((m) => m.provider === 'codex')]
    saveDiscoveryCache(discovered)
  } else discovered = cache

  const all = mergeCatalog(MODELS, loadOverrides(), discovered)
  // Publish the full catalog to config.ts so cost math uses override/discovered
  // pricing too, the CLIs that are switched off included, so their old chats still price.
  setCatalog(all)
  if (startedIn === generation) cached = { at: Date.now(), models: all }
  return all
}

/** Drops the memoized catalog so the next read rebuilds it. Called when an agent CLI is
 *  switched on, because a catalog built while it was off holds none of its fresh discovery. */
export function invalidateModelsCatalog(): void {
  cached = null
  generation++
  pass.drop()
}

/** The models of the agent CLIs that are on. Filtered on the way out, never in the cache,
 *  so switching a CLI in Settings shows in the next read without another discovery pass. */
function offered(all: ModelInfo[]): ModelInfo[] {
  return all.filter((m) => isProviderEnabled(m.provider))
}
