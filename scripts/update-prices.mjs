// Brings prices/models.json up to the public price lists. Run weekly by
// .github/workflows/prices.yml, which asks for a review; by hand: node scripts/update-prices.mjs
// [file for the summary]. What to take from the lists is decided in price-list-pure.mjs.
import fs from 'node:fs'
import { nextPrices, summary } from './price-list-pure.mjs'

const FILE = new URL('../prices/models.json', import.meta.url)
const LITELLM = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json'
const MODELS_DEV = 'https://models.dev/api.json'

async function get(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) })
  if (!res.ok) throw new Error(`${url} answered ${res.status}`)
  return res.json()
}

const current = JSON.parse(fs.readFileSync(FILE, 'utf8'))
const [liteLlm, modelsDev] = await Promise.all([get(LITELLM), get(MODELS_DEV)])
const { models, report } = nextPrices(current.models, liteLlm, modelsDev)
const text = summary(report)

if (JSON.stringify(models) === JSON.stringify(current.models)) console.log('No price changed.')
else {
  fs.writeFileSync(FILE, JSON.stringify({ updated: new Date().toISOString().slice(0, 10), models }, null, 2) + '\n')
  console.log(text)
}
if (process.argv[2]) fs.writeFileSync(process.argv[2], text)
