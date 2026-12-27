import { app, net } from 'electron'
import * as path from 'path'
import { readJsonFile, writeJsonFileAtomic } from './json-file'
import { priceListDate, setPriceList } from './list-prices-pure'
import { invalidateModelsCatalog } from './models-catalog'
import { cleanPriceList, isNewer } from './price-list-pure'

// The model prices as they stand on this repository's main branch, so a new price does not
// wait for a release. What lands there was reviewed (.github/workflows/prices.yml). The
// last download is kept; without one, or offline, the list the app shipped with stands.

const URL = 'https://raw.githubusercontent.com/JoaoDiasLeite/argos/main/prices/models.json'
const EVERY_MS = 24 * 60 * 60 * 1000
const TIMEOUT_MS = 15_000

const cachePath = (): string => path.join(app.getPath('userData'), 'prices-cache.json')

function take(raw: unknown): boolean {
  const list = cleanPriceList(raw)
  if (!list || !isNewer(list.updated, priceListDate())) return false
  setPriceList(list)
  return true
}

async function refresh(): Promise<void> {
  try {
    const res = await net.fetch(URL, { signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!res.ok) return
    const raw: unknown = await res.json()
    if (!take(raw)) return
    invalidateModelsCatalog()
    writeJsonFileAtomic(cachePath(), raw)
  } catch {
    // Offline, or not a list: the prices already in use stay.
  }
}

/** Call once at startup, before the model catalogue is built. */
export function startPriceList(): void {
  try {
    take(readJsonFile(cachePath()))
  } catch {
    // Never downloaded.
  }
  void refresh()
  setInterval(() => void refresh(), EVERY_MS).unref()
}
