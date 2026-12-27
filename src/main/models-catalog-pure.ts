import { ModelInfo, ProviderId } from './config'
import { listedModel, offeredModels } from './list-prices-pure'

/** One entry as a live source (an API or a CLI) reports it. Pricing is never
 *  part of this: no provider exposes prices programmatically, so a discovered
 *  model has the price of prices/models.json, or none, and is flagged for the UI. */
export interface DiscoveredModel {
  id: string
  provider: ProviderId
  /** Human label from the source (Anthropic's `display_name`), if any. */
  label?: string
  /** Context window in tokens, if the source reports one. */
  maxInputTokens?: number
}

/** Render a context window the way the bundled catalog writes it ('1M', '200K').
 *  Unknown sizes render as '?' rather than a made-up number. */
export function formatContext(maxInputTokens?: number): string {
  if (!maxInputTokens || !Number.isFinite(maxInputTokens) || maxInputTokens <= 0) return '?'
  if (maxInputTokens >= 1_000_000) {
    const m = maxInputTokens / 1_000_000
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`
  }
  if (maxInputTokens >= 1000) {
    const k = maxInputTokens / 1000
    return `${Number.isInteger(k) ? k : k.toFixed(1)}K`
  }
  return String(maxInputTokens)
}

/**
 * Merge the catalog sources, in precedence order, each at the price of prices/models.json:
 *   1. `bundled`   — curated defaults (ids, labels, pricing, context).
 *   2. `overrides` — the user's models.json; wins by id, adds unknown ids.
 *   3. `discovered`— live from an API/CLI; only ever *adds* ids nobody else
 *      knows about, flagged `discovered`.
 * After the bundled ones come the models the price list offers: released since this build.
 */
export function mergeCatalog(
  bundled: ModelInfo[],
  overrides: ModelInfo[],
  discovered: DiscoveredModel[],
  offered = offeredModels()
): ModelInfo[] {
  const byId = new Map<string, ModelInfo>()
  const priced = (id: string): { inputPrice: number; outputPrice: number } | null => {
    const p = listedModel(id)
    return p && { inputPrice: p.input, outputPrice: p.output }
  }
  for (const m of bundled) byId.set(m.id, { ...m, ...priced(m.id) })
  for (const [id, m] of offered) {
    if (byId.has(id)) continue
    const label = m.name.replace(/^Claude /, '')
    byId.set(id, { id, label, inputPrice: m.input, outputPrice: m.output, context: formatContext(m.context), provider: m.provider as ProviderId })
  }
  for (const m of overrides) byId.set(m.id, { ...m, own: true })

  for (const d of discovered) {
    if (!d?.id || byId.has(d.id)) continue
    byId.set(d.id, {
      id: d.id,
      label: d.label && d.label.trim() ? d.label : d.id,
      ...(priced(d.id) ?? { inputPrice: 0, outputPrice: 0 }),
      context: formatContext(d.maxInputTokens),
      provider: d.provider,
      discovered: true
    })
  }

  return [...byId.values()]
}

/**
 * One pass at a time: a read made while a pass is running shares it instead of starting a
 * second one (at startup the app and the page ask together, and each pass spawns the Codex
 * CLI and calls the Models API). `drop` forgets the running pass, so the next read starts
 * afresh; whoever already waits on the dropped pass still gets its result.
 */
export function singleFlight<T>(): { run: (start: () => Promise<T>) => Promise<T>; drop: () => void } {
  let current: Promise<T> | null = null
  return {
    run(start) {
      if (current) return current
      const pass: Promise<T> = start().finally(() => {
        if (current === pass) current = null
      })
      current = pass
      return pass
    },
    drop() {
      current = null
    }
  }
}
