import { getHost } from './ssh'
import { runExecStatus } from './remote-containers'
import { parseSpecs, specsCommand } from './remote-specs-pure'
import { SpecsStore } from './remote-specs-store-pure'
import type { ServerSpecs, ServerSpecsResult } from '../shared/server-specs'
import { t } from './i18n'

/**
 * The server sheet's specifications: the slow reading (remote-specs-pure.ts), taken over the
 * server's own ssh2 connection and only when asked. Read-only on the server. The last reading
 * of each server is kept here, in memory, with its time: it is never written to disk, so it
 * is in no export, and it is gone when Argos closes or the server is deleted. Never throws
 * across the IPC boundary.
 */

// The script sleeps a second and may wait on a package database: well past the Status reading.
const TIMEOUT_MS = 45000

const store = new SpecsStore<ServerSpecs>()

/** The last reading kept for the server, without touching it: `ok` with no `specs` when none. */
export function cachedSpecs(hostId: unknown): ServerSpecsResult {
  if (typeof hostId !== 'string' || !hostId || !getHost(hostId)) return { ok: false, error: t('main.ssh.hostNotFound') }
  const kept = store.get(hostId)
  return kept ? { ok: true, specs: kept.value, readAt: kept.readAt } : { ok: true }
}

/** Reads the server now. Two windows asking at once share one reading. */
export function readSpecs(hostId: unknown): Promise<ServerSpecsResult> {
  if (typeof hostId !== 'string' || !hostId || !getHost(hostId)) return Promise.resolve({ ok: false, error: t('main.ssh.hostNotFound') })
  return store.read(hostId, async (): Promise<ServerSpecsResult> => {
    const epoch = store.epoch(hostId)
    try {
      const res = await runExecStatus(hostId, specsCommand(), TIMEOUT_MS)
      if (!res.ok) return { ok: false, error: res.error }
      const specs = parseSpecs(res.stdout)
      if (!specs) return { ok: false, error: t('main.status.garbled') }
      // The server changed or went while this ran: what came back is not shown as its own.
      const kept = store.keep(hostId, specs, Date.now(), epoch)
      return kept ? { ok: true, specs: kept.value, readAt: kept.readAt } : { ok: true }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  })
}

/** The server was deleted: its reading goes with it. */
export function forgetSpecs(hostId: string): void {
  store.forget(hostId)
}
