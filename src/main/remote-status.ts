import { getHost } from './ssh'
import { runExecStatus } from './remote-containers'
import { DEFAULT_STATUS_SERVICES, parseStatus, readStatusServices, statusCommand, type RemoteStatus } from './remote-status-pure'
import { t } from './i18n'

/**
 * The Remote Session's Status pane: load, memory, disks, failed units and the services the
 * host watches, read in one exec on the SAME ssh2 connection the file browser, terminal and
 * Containers pane already use. Read-only on the host. Never throws across the IPC boundary.
 */

export interface RemoteStatusResult {
  ok: boolean
  error?: string
  status?: RemoteStatus
  /** True when the generic default list was used. */
  defaults?: boolean
}

const TIMEOUT_MS = 20000

export async function remoteStatus(hostId: string): Promise<RemoteStatusResult> {
  if (typeof hostId !== 'string' || !hostId) return { ok: false, error: t('main.ssh.hostNotFound') }
  try {
    const host = getHost(hostId)
    if (!host) return { ok: false, error: t('main.ssh.hostNotFound') }
    const own = readStatusServices(host.statusServices)
    const defaults = own.length === 0
    const services = defaults ? [...DEFAULT_STATUS_SERVICES] : own
    const res = await runExecStatus(hostId, statusCommand(services), TIMEOUT_MS)
    if (!res.ok) return { ok: false, error: res.error }
    const status = parseStatus(res.stdout, { services, defaults })
    if (!status) return { ok: false, error: t('main.status.garbled') }
    return { ok: true, status, defaults }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}
