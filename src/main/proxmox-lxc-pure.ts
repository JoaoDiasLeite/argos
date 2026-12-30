/**
 * A Proxmox VE node's own containers (LXC, managed with `pct`), for the Remote Session's
 * Containers pane: the part of the listing script that asks for them, the parser for what
 * it prints, and the commands that enter, start, stop and restart one. They are listed
 * beside docker's or podman's, never instead of them. Pure, so it is unit-testable.
 *
 * `pct` runs as root only, so a login that is not root goes through `sudo -n`, as docker
 * does. It is called by its absolute path: a non-root exec channel often has no /usr/sbin
 * in its PATH, and a sudoers rule names the path too.
 */

import type { ContainerListing, ContainerAction, ContainerRuntime, RemoteContainer } from './remote-containers-pure'

export const PCT = '/usr/sbin/pct'
export const LXC_MARK = '@@argos-lxc'

/** A Proxmox VMID: 100 to 999999999. Never as long as a docker id (12 hex or more), so an
 *  id says which of the two it belongs to. */
export const LXC_ID_RE = /^[1-9]\d{2,8}$/

export type LxcListing =
  | { kind: 'list'; sudo: boolean; containers: RemoteContainer[] }
  | { kind: 'none' }
  | { kind: 'failed'; detail: string }

/** The lines of the listing script that ask for the node's containers. Without root, pct
 *  prints several `ipcc_send_rec` lines before the one that says so: those are left out. */
export const LXC_SCRIPT: readonly string[] = [
  `if [ -x ${PCT} ]; then`,
  `  if out=$(${PCT} list 2>&1); then printf '%s ok\\n' ${LXC_MARK}; printf '%s\\n' "$out"`,
  `  elif out2=$(sudo -n ${PCT} list 2>/dev/null); then printf '%s sudo\\n' ${LXC_MARK}; printf '%s\\n' "$out2"`,
  `  else printf '%s failed\\n' ${LXC_MARK}; printf '%s\\n' "$out" | grep -v '^ipcc_send_rec' | head -n 3; fi`,
  'fi'
]

/**
 * Reads the `pct list` part of the script's answer: `VMID Status Lock Name` columns, the
 * lock empty on most rows. Lines that are not a row (the header, a perl locale warning)
 * are skipped. No marker at all means the host is not a Proxmox node.
 */
export function parseLxcListing(stdout: string): LxcListing {
  const lines = stdout.replace(/\r/g, '').split('\n')
  const at = lines.findIndex((l) => l.startsWith(`${LXC_MARK} `))
  if (at === -1) return { kind: 'none' }
  const head = lines[at].slice(LXC_MARK.length + 1).trim()
  const rest = lines.slice(at + 1)
  if (head === 'failed') return { kind: 'failed', detail: rest.map((l) => l.trim()).filter(Boolean).join('\n') }

  const containers: RemoteContainer[] = []
  for (const line of rest) {
    const m = /^\s*(\d+)\s+(\S+)\s+(?:(\S+)\s+)?(\S+)\s*$/.exec(line)
    if (!m || !LXC_ID_RE.test(m[1])) continue
    const [, id, status, lock, name] = m
    containers.push({
      id,
      name,
      image: `LXC ${id}`,
      status: lock ? `${status} · ${lock}` : status,
      running: status === 'running',
      lxc: true
    })
  }
  containers.sort((a, b) => Number(b.running) - Number(a.running) || a.name.localeCompare(b.name))
  return { kind: 'list', sudo: head === 'sudo', containers }
}

/** Both listings as one answer. `failures` are the runtimes that are there and refused;
 *  they are an error only when nothing else was listed. */
export interface MergedListing {
  runtime: ContainerRuntime | null
  sudo: boolean
  /** Null when the node's containers were not listed. */
  lxc: { sudo: boolean } | null
  containers: RemoteContainer[]
  failures: { runtime: ContainerRuntime | 'pct'; detail: string }[]
}

export function mergeListings(main: Exclude<ContainerListing, { kind: 'garbled' }>, lxc: LxcListing): MergedListing {
  const failures: MergedListing['failures'] = []
  if (main.kind === 'failed') failures.push({ runtime: main.runtime, detail: main.detail })
  if (lxc.kind === 'failed') failures.push({ runtime: 'pct', detail: lxc.detail })
  return {
    runtime: main.kind === 'list' ? main.runtime : null,
    sudo: main.kind === 'list' && main.sudo,
    lxc: lxc.kind === 'list' ? { sudo: lxc.sudo } : null,
    containers: [...(main.kind === 'list' ? main.containers : []), ...(lxc.kind === 'list' ? lxc.containers : [])],
    failures
  }
}

/** Run on the tab's own pty, so a plain `sudo` may ask for the password there. Null for
 *  anything that is not a VMID. */
export function lxcShellCommand(sudo: boolean, id: unknown): string | null {
  if (typeof id !== 'string' || !LXC_ID_RE.test(id)) return null
  return `${sudo === true ? 'sudo ' : ''}${PCT} enter ${id}`
}

/** How long the container gets to shut down cleanly before pct gives up and says so. It is
 *  never killed for being slow. */
const SHUTDOWN_SECONDS = 60

/** Above SHUTDOWN_SECONDS, so that pct's own error arrives rather than our timeout. */
export const LXC_ACTION_TIMEOUT_MS: Record<ContainerAction, number> = {
  start: 60000,
  stop: 90000,
  restart: 120000
}

/** Stop and restart are the clean ones, `shutdown` and `reboot`: `pct stop` pulls the plug.
 *  Null for anything that is not a VMID and a known action. */
export function lxcActionCommand(sudo: boolean, id: unknown, action: ContainerAction): string | null {
  if (typeof id !== 'string' || !LXC_ID_RE.test(id)) return null
  const pct = `${sudo === true ? 'sudo -n ' : ''}${PCT}`
  switch (action) {
    case 'start':
      return `${pct} start ${id}`
    case 'stop':
      return `${pct} shutdown ${id} --timeout ${SHUTDOWN_SECONDS}`
    case 'restart':
      return `${pct} reboot ${id} --timeout ${SHUTDOWN_SECONDS}`
    default:
      return null
  }
}
