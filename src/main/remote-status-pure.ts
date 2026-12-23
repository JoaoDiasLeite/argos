/**
 * Pure half of the Remote Session's Status pane (src/main/remote-status.ts): the read-only
 * script that runs on the host, the parser for what it prints, and the per-host list of
 * services it watches. Kept free of ssh2 and electron so it is unit-testable.
 *
 * One exec answers everything: load, CPU count, uptime, memory, local disks, failed units and
 * the watched services, each section after a marker line. Every section fails on its own (a
 * missing tool or a refused read just leaves its section empty), so an old or stripped-down
 * host still shows what it can. Nothing runs with sudo and nothing is written on the host.
 *
 * Only plain /proc reads and tools every server has are used, in forms CentOS 7 (systemd 219,
 * coreutils 8.22) understands: `systemctl show -p` rather than `--value`, `df -P` for one
 * line per filesystem. `df` and `systemctl` can block (a dead mount, a stuck bus), so they run
 * under `timeout` when the host has it.
 */

export const STATUS_MARK = '@@argos-status'

/** Unit names as systemd accepts them, closely enough: never a leading `-` or anything a
 *  shell would read. Templated units (`getty@tty1`) and suffixes (`nginx.service`) pass. */
export const STATUS_SERVICE_RE = /^[A-Za-z0-9][A-Za-z0-9_.@-]{0,62}$/
export const STATUS_SERVICES_MAX = 20

/** What a host with no list of its own is checked for. The ones it does not have are left
 *  out of the answer rather than shown as missing. */
export const DEFAULT_STATUS_SERVICES: readonly string[] = ['sshd', 'crond', 'firewalld', 'nginx', 'postgresql', 'docker']

/** A disk at or above these percentages is shown as a warning, then an alert. */
export const DISK_WARN_PERCENT = 80
export const DISK_ALERT_PERCENT = 90

export type DiskLevel = 'ok' | 'warn' | 'alert'

export interface StatusDisk {
  filesystem: string
  mount: string
  sizeKb: number
  usedKb: number
  availKb: number
  usedPercent: number
  level: DiskLevel
}

export type ServiceState = 'active' | 'inactive' | 'failed' | 'activating' | 'not-found' | 'unknown'

export interface StatusService {
  name: string
  state: ServiceState
  /** systemd's SubState (`running`, `exited`, `dead`...), when it gave one. */
  sub?: string
}

export interface RemoteStatus {
  /** False when the end marker never came (timeout, dropped channel): what is there is still shown. */
  complete: boolean
  load: { one: number; five: number; fifteen: number; cpus: number | null } | null
  uptimeSeconds: number | null
  memory: { totalKb: number; availableKb: number; swapTotalKb: number; swapFreeKb: number } | null
  disks: StatusDisk[] | null
  /** Null when the host has no systemd or the listing did not answer. */
  failedUnits: string[] | null
  services: StatusService[] | null
}

/** POSIX single-quoting, as ssh.ts's shQuote does it. */
function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/**
 * A service list from untrusted input (a saved host, the renderer): each name trimmed, the
 * ones that are not a plain unit name dropped, duplicates removed (the first wins), at most
 * STATUS_SERVICES_MAX. Never throws; anything that is not an array is an empty list.
 */
export function readStatusServices(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const name = item.trim()
    if (!STATUS_SERVICE_RE.test(name) || out.includes(name)) continue
    out.push(name)
    if (out.length >= STATUS_SERVICES_MAX) break
  }
  return out
}

/**
 * The command run over an SSH exec channel. Wrapped in `sh -c` because the exec runs in the
 * login user's own shell, which may not be POSIX. The service names are the only part that
 * varies: each is checked against STATUS_SERVICE_RE again here, whoever called, and quoted.
 */
export function statusCommand(services: readonly string[]): string {
  const names = readStatusServices(services)
  const mark = (name: string) => `printf '%s ${name}\\n' "$M"`
  const script = [
    // A line of its own first: a shell that writes at startup without ending its last line
    // would otherwise glue it to the first line of the answer.
    'echo',
    'export LC_ALL=C',
    'T=""; command -v timeout >/dev/null 2>&1 && T="timeout 5"',
    `M=${shQuote(STATUS_MARK)}`,
    mark('load'),
    'cat /proc/loadavg 2>/dev/null',
    mark('cpus'),
    "grep -c '^processor' /proc/cpuinfo 2>/dev/null",
    mark('uptime'),
    'cat /proc/uptime 2>/dev/null',
    mark('mem'),
    "grep -E '^(MemTotal|MemAvailable|MemFree|Buffers|Cached|SwapTotal|SwapFree):' /proc/meminfo 2>/dev/null",
    // Local filesystems only: a dead NFS mount would hang df for the whole answer.
    mark('disk'),
    '$T df -P -k -l -x tmpfs -x devtmpfs -x overlay -x squashfs 2>/dev/null',
    mark('failed'),
    'S=no; command -v systemctl >/dev/null 2>&1 && S=yes',
    `printf 'systemd %s\\n' "$S"`,
    // Its exit status too: an empty listing alone cannot tell "nothing failed" from "did not run".
    `if [ "$S" = yes ]; then $T systemctl --failed --no-legend --plain --no-pager 2>/dev/null; printf 'rc %s\\n' "$?"; fi`,
    mark('services'),
    ...(names.length
      ? [
          `if [ "$S" = yes ]; then for u in ${names.map(shQuote).join(' ')}; do`,
          `  printf 'unit %s\\n' "$u"`,
          '  $T systemctl show -p LoadState -p ActiveState -p SubState "$u" 2>/dev/null',
          'done; fi'
        ]
      : []),
    mark('end')
  ].join('\n')
  return `sh -c ${shQuote(script)}`
}

/** A non-negative decimal number, or null for anything else (never NaN). */
function num(s: string | undefined): number | null {
  if (s === undefined || !/^\d+(?:\.\d+)?$/.test(s)) return null
  return Number(s)
}

/** The lines of each section, by name, from the first marker on. A login banner before it is
 *  skipped; a section that appears twice keeps its first answer. */
function splitSections(stdout: string): Map<string, string[]> | null {
  const lines = String(stdout ?? '').replace(/\r/g, '').split('\n')
  const prefix = `${STATUS_MARK} `
  const sections = new Map<string, string[]>()
  let current: string[] | null = null
  let seen = false
  for (const line of lines) {
    if (line.startsWith(prefix)) {
      seen = true
      const name = line.slice(prefix.length).trim()
      if (sections.has(name)) current = null
      else {
        current = []
        sections.set(name, current)
      }
      continue
    }
    if (current) current.push(line)
  }
  return seen ? sections : null
}

function firstLine(lines: string[] | undefined): string | undefined {
  return lines?.map((l) => l.trim()).find(Boolean)
}

function parseLoad(lines: string[] | undefined, cpuLines: string[] | undefined): RemoteStatus['load'] {
  const parts = firstLine(lines)?.split(/\s+/) ?? []
  const one = num(parts[0])
  const five = num(parts[1])
  const fifteen = num(parts[2])
  if (one === null || five === null || fifteen === null) return null
  const cpus = num(firstLine(cpuLines))
  return { one, five, fifteen, cpus: cpus !== null && Number.isInteger(cpus) && cpus > 0 ? cpus : null }
}

function parseUptime(lines: string[] | undefined): number | null {
  return num(firstLine(lines)?.split(/\s+/)[0])
}

function parseMemory(lines: string[] | undefined): RemoteStatus['memory'] {
  if (!lines) return null
  const kb = new Map<string, number>()
  for (const line of lines) {
    const m = /^(\w+):\s+(\d+)(?:\s+kB)?\s*$/.exec(line.trim())
    if (m && !kb.has(m[1])) kb.set(m[1], Number(m[2]))
  }
  const totalKb = kb.get('MemTotal')
  if (totalKb === undefined || totalKb <= 0) return null
  // Kernels before 3.14 (CentOS 6) have no MemAvailable: free plus what the cache can give back.
  let availableKb = kb.get('MemAvailable')
  if (availableKb === undefined) {
    const free = kb.get('MemFree')
    const buffers = kb.get('Buffers')
    const cached = kb.get('Cached')
    if (free === undefined || buffers === undefined || cached === undefined) return null
    availableKb = Math.min(totalKb, free + buffers + cached)
  }
  // A host without swap still prints both lines as 0; their absence is read the same way.
  return { totalKb, availableKb, swapTotalKb: kb.get('SwapTotal') ?? 0, swapFreeKb: kb.get('SwapFree') ?? 0 }
}

export function diskLevel(usedPercent: number): DiskLevel {
  if (usedPercent >= DISK_ALERT_PERCENT) return 'alert'
  if (usedPercent >= DISK_WARN_PERCENT) return 'warn'
  return 'ok'
}

/** `df -P` rows: five fixed columns, then the mount point, which may hold spaces. */
const DF_ROW = /^(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+(.+?)\s*$/

function parseDisks(lines: string[] | undefined): StatusDisk[] | null {
  if (!lines) return null
  const disks: StatusDisk[] = []
  for (const line of lines) {
    const m = DF_ROW.exec(line)
    if (!m) continue
    const sizeKb = Number(m[2])
    if (sizeKb === 0) continue
    const usedPercent = Number(m[5])
    disks.push({
      filesystem: m[1],
      mount: m[6],
      sizeKb,
      usedKb: Number(m[3]),
      availKb: Number(m[4]),
      usedPercent,
      level: diskLevel(usedPercent)
    })
  }
  if (!disks.length) return null
  disks.sort((a, b) => b.usedPercent - a.usedPercent || a.mount.localeCompare(b.mount))
  return disks
}

/** The section's systemd line: true, false, or null when it never came. */
function systemdPresent(lines: string[] | undefined): boolean | null {
  const head = firstLine(lines)
  if (head === 'systemd yes') return true
  if (head === 'systemd no') return false
  return null
}

/** Unit names as systemctl prints them, `\x2d` escapes included. */
const UNIT_NAME = /^[A-Za-z0-9_.@:\\-]+$/

function parseFailed(lines: string[] | undefined): string[] | null {
  if (systemdPresent(lines) !== true || !lines) return null
  // An empty listing only means "nothing failed" when systemctl itself said it ran: one that
  // errored or was cut off by the timeout prints nothing either, and must not read as all clear.
  if (!lines.some((l) => l.trim() === 'rc 0')) return null
  const units: string[] = []
  let headSeen = false
  for (const raw of lines) {
    const line = raw.trim()
    if (!line || /^rc \d+$/.test(line)) continue
    if (!headSeen) {
      headSeen = true
      continue
    }
    // Older systemd prints a bullet before a failed unit even with --plain: `●`, or `*` in
    // the C locale.
    const name = line.replace(/^[●*]\s*/, '').split(/\s+/)[0]
    if (name && UNIT_NAME.test(name) && !units.includes(name)) units.push(name)
  }
  return units
}

function serviceState(props: Map<string, string>): ServiceState {
  if (props.get('LoadState') === 'not-found') return 'not-found'
  switch (props.get('ActiveState')) {
    case 'active':
    case 'reloading':
      return 'active'
    case 'inactive':
      return 'inactive'
    case 'failed':
      return 'failed'
    case 'activating':
      return 'activating'
    default:
      return 'unknown'
  }
}

function parseServices(
  lines: string[] | undefined,
  systemd: boolean | null,
  opts: { services: readonly string[]; defaults: boolean }
): StatusService[] | null {
  if (!lines || systemd === false) return null
  const blocks = new Map<string, Map<string, string>>()
  let current: Map<string, string> | null = null
  for (const raw of lines) {
    const line = raw.trim()
    const unit = /^unit (\S+)$/.exec(line)
    if (unit) {
      current = blocks.has(unit[1]) ? null : new Map()
      if (current) blocks.set(unit[1], current)
      continue
    }
    const kv = /^(LoadState|ActiveState|SubState)=(.*)$/.exec(line)
    if (kv && current && !current.has(kv[1])) current.set(kv[1], kv[2].trim())
  }
  const out: StatusService[] = []
  for (const name of readStatusServices(opts.services)) {
    const props = blocks.get(name)
    const state = props ? serviceState(props) : 'unknown'
    // The generic list is a guess at what a server runs: what it does not have is left out.
    if (state === 'not-found' && opts.defaults) continue
    const row: StatusService = { name, state }
    const sub = props?.get('SubState')
    if (sub && state !== 'not-found') row.sub = sub
    out.push(row)
  }
  return out
}

/**
 * Reads what statusCommand printed. Each section is read on its own and comes back null when
 * it is missing or does not make sense; `complete` says whether the answer reached its end.
 * Null when there is no marker at all (not this script's answer).
 */
export function parseStatus(stdout: string, opts: { services: readonly string[]; defaults: boolean }): RemoteStatus | null {
  const s = splitSections(stdout)
  if (!s) return null
  const systemd = systemdPresent(s.get('failed'))
  return {
    complete: s.has('end'),
    load: parseLoad(s.get('load'), s.get('cpus')),
    uptimeSeconds: parseUptime(s.get('uptime')),
    memory: parseMemory(s.get('mem')),
    disks: parseDisks(s.get('disk')),
    failedUnits: parseFailed(s.get('failed')),
    services: parseServices(s.get('services'), systemd, opts)
  }
}
