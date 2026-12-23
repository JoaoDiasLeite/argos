import { getHost } from './ssh'
import { runExecStatus } from './remote-containers'
import { activityCommand, parseActivity } from './remote-activity-pure'
import { SpecsStore } from './remote-specs-store-pure'
import type { ServerActivityResult } from '../shared/server-activity'
import { t } from './i18n'

/**
 * The server sheet's Activity view: what the server itself recorded of the last two days
 * (remote-activity-pure.ts), read over the server's own ssh2 connection when the view asks.
 * Read-only on the server. Nothing is kept: each opening reads again, and no reading is held
 * here or on disk. Never throws across the IPC boundary.
 */

// Past the sum of the script's own limits (remote-activity-pure.ts): a reading the exec cuts
// gives nothing at all, where a tool cut on the server costs only its section.
const TIMEOUT_MS = 60000

// Used only so that two windows asking at once share one reading; it keeps nothing.
const flights = new SpecsStore<never>()

export function readActivity(hostId: unknown): Promise<ServerActivityResult> {
  if (typeof hostId !== 'string' || !hostId || !getHost(hostId)) return Promise.resolve({ ok: false, error: t('main.ssh.hostNotFound') })
  return flights.read(hostId, async (): Promise<ServerActivityResult> => {
    try {
      const res = await runExecStatus(hostId, activityCommand(), TIMEOUT_MS)
      if (!res.ok) return { ok: false, error: res.error }
      const activity = parseActivity(res.stdout)
      if (!activity) return { ok: false, error: t('main.status.garbled') }
      return { ok: true, activity, readAt: Date.now() }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  })
}
