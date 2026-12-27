import { app, net } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import type { EurRate } from '../shared/currency'
import { isEurRate, parseEcbRates } from './eur-rate-pure'
import { readJsonFile, writeJsonFileAtomic } from './json-file'
import { InFlight } from './usage-pure'

// Dollars per euro, from the European Central Bank. Asked for only while the app shows
// euros; the last one is kept, so it still does offline.

const URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml'
/** The bank publishes once a working day. */
const FRESH_MS = 12 * 60 * 60 * 1000
const TIMEOUT_MS = 10_000

const file = (): string => path.join(app.getPath('userData'), 'eur-rate.json')
const read = new InFlight<EurRate | null>()

function kept(): { rate: EurRate; at: number } | null {
  try {
    const rate = readJsonFile(file())
    return isEurRate(rate) ? { rate, at: fs.statSync(file()).mtimeMs } : null
  } catch {
    return null
  }
}

export function getEurRate(): Promise<EurRate | null> {
  return read.run(async () => {
    const last = kept()
    if (last && Date.now() - last.at < FRESH_MS) return last.rate
    try {
      const res = await net.fetch(URL, { signal: AbortSignal.timeout(TIMEOUT_MS) })
      const rate = res.ok ? parseEcbRates(await res.text()) : null
      if (rate) {
        writeJsonFileAtomic(file(), rate)
        return rate
      }
    } catch {
      // Offline: the last one will do.
    }
    return last?.rate ?? null
  })
}
