// What the weekly price check makes of the two public lists. Pure: the files are fetched
// and written in update-prices.mjs.

/** The models the three CLIs run, and nothing else: no images, speech, embeddings or dated copies. */
const FAMILIES = {
  claude: { lite: '', dev: 'anthropic', id: /^claude-(opus|sonnet|haiku|fable|mythos)-[4-9]/ },
  codex: { lite: '', dev: 'openai', id: /^gpt-([5-9]|\d{2,})/ },
  gemini: { lite: 'gemini/', dev: 'google', id: /^gemini-(2\.5|[3-9]|\d{2,})/ }
}
const OTHER =
  /-\d{8}$|-\d{4}-\d{2}-\d{2}$|-\d{2}-\d{4}$|-\d{2}-\d{2}$|@|:|latest|image|tts|audio|live|embedding|search|research|realtime|transcribe|customtools|healthcare|computer-use|robotics|exp|-chat\b/

/** The ids and names go into a public issue and into the app, so only plain ones pass. */
const PLAIN_ID = /^[a-z0-9.-]{1,60}$/
const PLAIN_NAME = /^[\w .-]{1,60}$/

const PRICES = ['input', 'output', 'cacheRead', 'cacheWrite']
const perMillion = (n) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Number((n * 1e6).toPrecision(6)) : undefined)
const plain = (n) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined)
const defined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))
/** Free, half a price or an absurd one is a mistake in the list, not a price. */
const usable = (p) => p.input > 0 && p.output > 0 && PRICES.every((k) => (p[k] ?? 0) <= 1000)

function fromLiteLlm(m) {
  const at = (suffix) =>
    defined({
      input: perMillion(m[`input_cost_per_token${suffix}`]),
      output: perMillion(m[`output_cost_per_token${suffix}`]),
      cacheRead: perMillion(m[`cache_read_input_token_cost${suffix}`]),
      cacheWrite: perMillion(m[`cache_creation_input_token_cost${suffix}`])
    })
  const tier = Object.keys(m).map((k) => /^input_cost_per_token_above_(\d+)k_tokens$/.exec(k)).find(Boolean)
  const long = tier ? at(`_above_${tier[1]}k_tokens`) : null
  return { ...at(''), ...(long && usable(long) ? { long: { over: Number(tier[1]) * 1000, ...long } } : {}) }
}

function fromModelsDev(m) {
  const at = (c) => defined({ input: plain(c.input), output: plain(c.output), cacheRead: plain(c.cache_read), cacheWrite: plain(c.cache_write) })
  const tier = m.cost?.tiers?.find((t) => t.tier?.type === 'context')
  const long = tier ? at(tier) : null
  return { ...at(m.cost ?? {}), ...(long && usable(long) ? { long: { over: tier.tier.size, ...long } } : {}) }
}

/** What two prices disagree on, a value only one of them has left out. */
function clashes(a, b) {
  const out = PRICES.filter((k) => a[k] !== undefined && b[k] !== undefined && a[k] !== b[k]).map((k) => `${k} ${a[k]} / ${b[k]}`)
  if (a.long && b.long) for (const c of [...(a.long.over !== b.long.over ? [`over ${a.long.over} / ${b.long.over}`] : []), ...clashes(a.long, b.long)]) out.push(`long ${c}`)
  return out
}

const order = (m) => {
  const { input, output, cacheRead, cacheWrite, long, ...about } = m
  return { ...about, ...defined({ input, output, cacheRead, cacheWrite }), ...(long ? { long } : {}) }
}

/**
 * The next price list, and what changed for whoever reviews it. Where the two sources
 * disagree the current price stays, and a new model is left out: a person decides. A model
 * both dropped stays too, since past sessions still need its price.
 */
export function nextPrices(current, liteLlm, modelsDev) {
  const models = { ...current }
  const report = { added: [], changed: [], disputed: [], oneSource: [] }
  for (const [provider, f] of Object.entries(FAMILIES)) {
    const dev = modelsDev[f.dev]?.models ?? {}
    const lite = Object.keys(liteLlm).filter((k) => k.startsWith(f.lite) && !k.slice(f.lite.length).includes('/')).map((k) => k.slice(f.lite.length))
    const ids = [...new Set([...lite, ...Object.keys(dev)])].filter((id) => PLAIN_ID.test(id) && f.id.test(id) && !OTHER.test(id)).sort()
    for (const id of ids) {
      const l = liteLlm[f.lite + id]
      const d = dev[id]
      const a = l ? fromLiteLlm(l) : {}
      const b = d ? fromModelsDev(d) : {}
      if (!usable(a) && !usable(b)) continue
      const clash = usable(a) && usable(b) ? clashes(a, b) : []
      if (clash.length > 0) {
        report.disputed.push({ id, known: id in current, clash })
        continue
      }
      const old = current[id]
      const name = d?.name?.replace(/ \(latest\)$/, '')
      const both = usable(a) && usable(b)
      const next = order({
        ...old,
        provider,
        name: old?.name ?? (PLAIN_NAME.test(name ?? '') ? name : id),
        ...defined({ context: old?.context ?? d?.limit?.context, released: old?.released ?? d?.release_date }),
        // Claude Code runs a new Claude model by its id; Codex lists its own.
        ...(!old && provider === 'claude' && both ? { offer: true } : {}),
        ...(usable(a) ? a : {}),
        ...(usable(b) ? b : {})
      })
      if (!old) {
        report.added.push({ id, ...next })
        if (!both) report.oneSource.push(id)
      } else if (JSON.stringify(order(old)) !== JSON.stringify(next)) report.changed.push({ id, from: old, to: next })
      models[id] = next
    }
  }
  const sorted = Object.fromEntries(Object.entries(models).sort(([x], [y]) => (x < y ? -1 : 1)))
  return { models: sorted, report }
}

const priced = (m) => PRICES.filter((k) => m[k] !== undefined).map((k) => `${k} ${m[k]}`).join(', ')

/** What changed, in Markdown, for the issue that asks for a review. */
export function summary({ added, changed, disputed, oneSource }) {
  const out = ['Prices in USD per million tokens, from LiteLLM and models.dev.']
  if (changed.length > 0) {
    out.push('', '**Changed**', '', '| Model | Price |', '| --- | --- |')
    for (const { id, from, to } of changed) {
      const diff = PRICES.filter((k) => from[k] !== to[k]).map((k) => `${k} ${from[k] ?? '-'} → ${to[k] ?? '-'}`)
      if (JSON.stringify(from.long) !== JSON.stringify(to.long)) diff.push('long requests')
      out.push(`| \`${id}\` | ${diff.join(', ') || 'details only'} |`)
    }
  }
  if (added.length > 0) {
    out.push('', '**New**', '', '| Model | Price | In the picker |', '| --- | --- | --- |')
    for (const m of added) out.push(`| \`${m.id}\` | ${priced(m)}${oneSource.includes(m.id) ? ' (one list only)' : ''} | ${m.offer ? 'yes' : 'no'} |`)
  }
  if (disputed.length > 0) {
    out.push('', '**The lists disagree** (LiteLLM / models.dev), so nothing was changed for these:', '')
    for (const d of disputed) out.push(`- \`${d.id}\` (${d.known ? 'kept as it was' : 'left out'}): ${d.clash.join(', ')}`)
  }
  return out.join('\n') + '\n'
}
