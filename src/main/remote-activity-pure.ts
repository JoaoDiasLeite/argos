/**
 * Pure half of the server sheet's Activity view (src/main/remote-activity.ts): the read-only
 * script that runs on the server, and the parser for what it prints. Free of ssh2 and
 * electron so it is unit-testable.
 *
 * The figures over time are the server's own: what its `sysstat` collector kept for today and
 * yesterday, printed by `sadf -d`. Argos collects nothing and keeps nothing; a server without
 * sysstat has no series, and says so. The changes are what any account may read: boots and
 * shutdowns from the login records, package installs from the package database (or dpkg's
 * log), and when each service last started or stopped since the boot, from the service
 * manager. The system journal is left out: reading it needs root or a group.
 *
 * The script is fixed: nothing from the screen or from the server reaches it. No sudo, and
 * nothing is written. One exec answers everything, each section after a marker line and each
 * failing on its own (as remote-status-pure.ts).
 *
 * Times: `sadf -d` prints UTC and the package database seconds since the epoch. Service times
 * are counted from the boot. Login records and dpkg's log are in the server's local time and
 * are placed with the offset the server has now, so one from the other side of a clock change
 * may be an hour off.
 */

import type {
  ActivityBoot,
  ActivityPackageChange,
  ActivityPoint,
  ActivitySeries,
  ActivityServiceChange,
  ServerActivity
} from '../shared/server-activity'

export type { ServerActivity } from '../shared/server-activity'

export const ACTIVITY_MARK = '@@argos-activity'

/** The most samples of one figure asked of a day; past it the server sends every k-th. */
export const ACTIVITY_DAY_POINTS = 600
/** How far back a sample may be: yesterday's file starts at most two days ago. */
export const ACTIVITY_WINDOW_MS = 49 * 3600 * 1000
/** The most rows of each list of changes. */
export const ACTIVITY_ROWS_MAX = 40
/** A service that started this soon after the boot started with it. */
export const BOOT_GRACE_SECONDS = 180

/** Interfaces left out of the network series (the same families as the specifications). */
const VIRTUAL_IFACE = '^(lo|veth|docker|br-|virbr|cni|flannel|cali|tun|tap)'

function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

const mark = (name: string): string => `echo ${shQuote(`${ACTIVITY_MARK} ${name}`)}`

export function activityCommand(): string {
  // Keeps the header and at most ACTIVITY_DAY_POINTS evenly spaced rows.
  const thin =
    `awk -v m=${ACTIVITY_DAY_POINTS} '/^#/ { if (!h) { print; h = 1 }; next } { a[n++] = $0 } ` +
    `END { k = int((n + m - 1) / m); if (k < 1) k = 1; for (i = 0; i < n; i++) if (i % k == 0) print a[i] }'`
  // Sums the real interfaces of each moment into one row: time;received;sent (kB/s).
  const net =
    `awk -F';' -v m=${ACTIVITY_DAY_POINTS} '/^#/ { for (i = 1; i <= NF; i++) { if ($i == "IFACE") c = i; if ($i == "rxkB/s") r = i; if ($i == "txkB/s") x = i }; next } ` +
    `c && r && x && $r ~ /^[0-9.]+$/ && $x ~ /^[0-9.]+$/ && $c !~ /${VIRTUAL_IFACE}/ { if (!($3 in rx)) o[n++] = $3; rx[$3] += $r; tx[$3] += $x } ` +
    `END { k = int((n + m - 1) / m); if (k < 1) k = 1; for (i = 0; i < n; i++) if (i % k == 0) print o[i] ";" rx[o[i]] ";" tx[o[i]] }'`
  const script = [
    // A line of its own first: a shell that writes at startup without ending its last line
    // would otherwise glue it to the first line of the answer.
    'echo',
    'export LC_ALL=C',
    // Each tool is bounded so that the whole fits the exec's own limit, which keeps nothing
    // of a reading it cuts: ten sadf runs, the login records, the packages, the services.
    'T=""; TP=""; command -v timeout >/dev/null 2>&1 && T="timeout 3" && TP="timeout 15"',
    mark('clock'),
    "date '+now %s %z'",
    'cat /proc/uptime 2>/dev/null',
    "awk '/^MemTotal:/ { print \"memtotal \" $2 }' /proc/meminfo 2>/dev/null",
    'day() {',
    `  ${mark('sar-cpu')}; $T sadf -d "$1" -- -u 2>/dev/null | ${thin}`,
    `  ${mark('sar-mem')}; $T sadf -d "$1" -- -r 2>/dev/null | ${thin}`,
    `  ${mark('sar-load')}; $T sadf -d "$1" -- -q 2>/dev/null | ${thin}`,
    `  ${mark('sar-io')}; $T sadf -d "$1" -- -b 2>/dev/null | ${thin}`,
    `  ${mark('sar-net')}; $T sadf -d "$1" -- -n DEV 2>/dev/null | ${net}`,
    '}',
    mark('sysstat'),
    'D=""; for d in /var/log/sa /var/log/sysstat; do if [ -d "$d" ]; then D="$d"; break; fi; done',
    'if ! command -v sadf >/dev/null 2>&1; then echo "state none"',
    'elif [ -z "$D" ]; then echo "state empty"',
    'else',
    '  echo "state ok"',
    // Older days are often compressed: they count as days kept all the same.
    `  echo "days $(ls "$D" 2>/dev/null | grep -c -E '^sa[0-9]+(\\.[a-z0-9]+)?$')"`,
    '  N=0; U=0',
    '  for W in yesterday today; do',
    '    for F in "$D/sa$(date -d "$W" +%d 2>/dev/null)" "$D/sa$(date -d "$W" +%Y%m%d 2>/dev/null)"; do',
    '      if [ -f "$F" ] && [ -r "$F" ]; then N=$((N+1)); day "$F"; break; fi',
    '      if [ -f "$F" ]; then U=$((U+1)); fi',
    '    done',
    '  done',
    `  ${mark('sar-files')}`,
    '  echo "found $N unreadable $U"',
    'fi',
    mark('boots'),
    '$T last -x -F -n 30 reboot shutdown 2>/dev/null',
    mark('packages'),
    'if command -v rpm >/dev/null 2>&1; then',
    "  echo 'manager rpm'",
    `  $TP rpm -qa --qf '%{INSTALLTIME}\\t%{NAME}\\t%{VERSION}-%{RELEASE}\\n' 2>/dev/null | sort -rn | head -n ${ACTIVITY_ROWS_MAX}`,
    'elif [ -r /var/log/dpkg.log ]; then',
    "  echo 'manager dpkg'",
    `  cat /var/log/dpkg.log.1 /var/log/dpkg.log 2>/dev/null | grep -E '^[0-9-]+ [0-9:]+ (install|upgrade|remove|purge) ' | tail -n ${ACTIVITY_ROWS_MAX}`,
    'fi',
    mark('services'),
    "$T systemctl show '*.service' --no-pager -p Id -p ActiveState -p ActiveEnterTimestampMonotonic -p InactiveEnterTimestampMonotonic -p NRestarts 2>/dev/null | head -n 8000",
    mark('end')
  ].join('\n')
  return `sh -c ${shQuote(script)}`
}

/** Sections by name; one that comes twice (a day each) keeps its lines in order. */
function splitSections(stdout: string): Map<string, string[]> | null {
  const lines = String(stdout ?? '').replace(/\r/g, '').split('\n')
  const prefix = `${ACTIVITY_MARK} `
  const sections = new Map<string, string[]>()
  let current: string[] | null = null
  let seen = false
  for (const line of lines) {
    if (line.startsWith(prefix)) {
      seen = true
      const name = line.slice(prefix.length).trim()
      current = sections.get(name) ?? []
      sections.set(name, current)
      continue
    }
    if (current) current.push(line)
  }
  return seen ? sections : null
}

function num(s: string | undefined): number | null {
  if (s === undefined || !/^-?\d+(\.\d+)?$/.test(s.trim())) return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

/** `2026-12-16 00:10:01 UTC` (sadf prints UTC), in ms. */
function utcStamp(s: string | undefined): number | null {
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)(?: UTC)?$/.exec((s ?? '').trim())
  if (!m) return null
  const at = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])
  return Number.isFinite(at) ? at : null
}

interface Clock {
  /** The server's now, ms. */
  now: number
  /** Minutes east of UTC. */
  offsetMinutes: number
  /** When the server booted, ms; null when the uptime was not read. */
  bootAt: number | null
  memTotalKb: number | null
}

function parseClock(lines: string[] | undefined): Clock | null {
  let now: number | null = null
  let offsetMinutes = 0
  let uptime: number | null = null
  let memTotalKb: number | null = null
  for (const line of lines ?? []) {
    const c = /^now (\d{9,11}) ([+-])(\d\d)(\d\d)$/.exec(line.trim())
    if (c) {
      now = Number(c[1]) * 1000
      offsetMinutes = (c[2] === '-' ? -1 : 1) * (Number(c[3]) * 60 + Number(c[4]))
      continue
    }
    const m = /^memtotal (\d+)$/.exec(line.trim())
    if (m) {
      memTotalKb = Number(m[1])
      continue
    }
    const u = /^(\d+(?:\.\d+)?) \d+(?:\.\d+)?$/.exec(line.trim())
    if (u) uptime = Number(u[1])
  }
  if (now === null) return null
  return { now, offsetMinutes, bootAt: uptime === null ? null : now - uptime * 1000, memTotalKb }
}

/** The rows of a `sadf -d` listing, each with its time and its columns by name. */
function sadfRows(lines: string[] | undefined, clock: Clock): { at: number; col: (name: string) => string | undefined }[] {
  const rows: { at: number; col: (name: string) => string | undefined }[] = []
  let header: string[] | null = null
  for (const line of lines ?? []) {
    if (line.startsWith('#')) {
      header = line.replace(/^#\s*/, '').split(';').map((h) => h.trim())
      continue
    }
    if (!header) continue
    const cells = line.split(';')
    const at = utcStamp(cells[2])
    // A sample from another month's file of the same name, or from the future, is not shown.
    if (at === null || at < clock.now - ACTIVITY_WINDOW_MS || at > clock.now + 3600 * 1000) continue
    const names = header
    rows.push({ at, col: (name) => cells[names.indexOf(name)] ?? undefined })
  }
  return rows
}

/** Sorted by time, one value a moment; null when there is none. */
function series(points: ActivityPoint[]): ActivityPoint[] | null {
  if (!points.length) return null
  const byTime = new Map<number, number>()
  for (const [at, v] of points) byTime.set(at, v)
  return [...byTime.entries()].sort((a, b) => a[0] - b[0])
}

const clampPercent = (n: number): number => Math.min(100, Math.max(0, Math.round(n * 10) / 10))

function parseSeries(sections: Map<string, string[]>, clock: Clock): ActivitySeries {
  const cpu: ActivityPoint[] = []
  for (const r of sadfRows(sections.get('sar-cpu'), clock)) {
    const which = r.col('CPU')
    const idle = num(r.col('%idle'))
    if (idle !== null && (which === '-1' || which === 'all')) cpu.push([r.at, clampPercent(100 - idle)])
  }
  const memory: ActivityPoint[] = []
  for (const r of sadfRows(sections.get('sar-mem'), clock)) {
    const avail = num(r.col('kbavail'))
    const free = num(r.col('kbmemfree'))
    const used = num(r.col('kbmemused'))
    if (avail !== null && clock.memTotalKb) {
      memory.push([r.at, clampPercent(100 - (avail / clock.memTotalKb) * 100)])
    } else if (free !== null && used !== null && free + used > 0) {
      // An older sysstat: no "available", and "used" counts the caches the kernel gives back.
      const reclaimable = (num(r.col('kbbuffers')) ?? 0) + (num(r.col('kbcached')) ?? 0)
      memory.push([r.at, clampPercent(((used - reclaimable) / (free + used)) * 100)])
    }
  }
  const load: ActivityPoint[] = []
  for (const r of sadfRows(sections.get('sar-load'), clock)) {
    const one = num(r.col('ldavg-1'))
    if (one !== null && one >= 0) load.push([r.at, one])
  }
  const diskRead: ActivityPoint[] = []
  const diskWrite: ActivityPoint[] = []
  for (const r of sadfRows(sections.get('sar-io'), clock)) {
    // Blocks of 512 bytes a second.
    const read = num(r.col('bread/s'))
    const write = num(r.col('bwrtn/s'))
    if (read !== null && read >= 0) diskRead.push([r.at, Math.round(read * 512)])
    if (write !== null && write >= 0) diskWrite.push([r.at, Math.round(write * 512)])
  }
  const netRx: ActivityPoint[] = []
  const netTx: ActivityPoint[] = []
  for (const line of sections.get('sar-net') ?? []) {
    const cells = line.split(';')
    const at = utcStamp(cells[0])
    const rx = num(cells[1])
    const tx = num(cells[2])
    if (at === null || rx === null || tx === null || rx < 0 || tx < 0) continue
    if (at < clock.now - ACTIVITY_WINDOW_MS || at > clock.now + 3600 * 1000) continue
    netRx.push([at, Math.round(rx * 1024)])
    netTx.push([at, Math.round(tx * 1024)])
  }
  return {
    cpu: series(cpu),
    memory: series(memory),
    load: series(load),
    netRx: series(netRx),
    netTx: series(netTx),
    diskRead: series(diskRead),
    diskWrite: series(diskWrite)
  }
}

/** Text from the server, for display: control characters dropped, trimmed, capped. */
function clean(s: string | undefined, max = 100): string | null {
  if (s === undefined) return null
  // eslint-disable-next-line no-control-regex
  const out = s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
  return out || null
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A wall-clock time on the server, as ms, with the offset the server has now. */
function localStamp(clock: Clock, y: number, mo: number, d: number, h: number, mi: number, s: number): number | null {
  const at = Date.UTC(y, mo, d, h, mi, s) - clock.offsetMinutes * 60000
  return Number.isFinite(at) && at <= clock.now + 3600 * 1000 ? at : null
}

function parseBoots(lines: string[] | undefined, clock: Clock): ActivityBoot[] | null {
  if (!lines) return null
  const boots: ActivityBoot[] = []
  let any = false
  for (const line of lines) {
    if (line.trim()) any = true
    // reboot   system boot  5.14.0-427.el9.x Mon Nov  5 09:02:11 2026 - ...
    const m = /^(reboot|shutdown)\s+system (?:boot|down)\s+(\S+)\s+\w{3} (\w{3})\s+(\d{1,2}) (\d\d):(\d\d):(\d\d) (\d{4})/.exec(line)
    if (!m) continue
    const month = MONTHS.indexOf(m[3])
    if (month < 0) continue
    const at = localStamp(clock, +m[8], month, +m[4], +m[5], +m[6], +m[7])
    if (at === null) continue
    boots.push({ kind: m[1] === 'reboot' ? 'boot' : 'shutdown', at, kernel: m[1] === 'reboot' ? clean(m[2], 60) : null })
  }
  // Nothing printed at all: the records could not be read, which is not "never booted".
  if (!any) return null
  return boots.sort((a, b) => b.at - a.at).slice(0, ACTIVITY_ROWS_MAX)
}

const PACKAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9+_.:-]{0,99}$/
const PACKAGE_VERSION = /^[A-Za-z0-9+_.:~^-]{1,80}$/

function parsePackages(lines: string[] | undefined, clock: Clock): ServerActivity['packages'] {
  if (!lines) return null
  const first = lines.find((l) => l.trim())
  const manager = first === 'manager rpm' ? 'rpm' : first === 'manager dpkg' ? 'dpkg' : null
  if (!manager) return null
  // An rpm server always has packages: none listed means the database did not answer in time.
  if (manager === 'rpm' && !lines.some((l) => /^\d{9,11}\t/.test(l))) return null
  const changes: ActivityPackageChange[] = []
  for (const line of lines) {
    if (manager === 'rpm') {
      const [when, name, version] = line.split('\t')
      const at = /^\d{9,11}$/.test(when ?? '') ? Number(when) * 1000 : null
      if (at === null || at > clock.now + 3600 * 1000 || !PACKAGE_NAME.test(name ?? '')) continue
      changes.push({ at, action: 'installed', name, version: PACKAGE_VERSION.test(version ?? '') ? version : null })
    } else {
      // 2026-12-10 03:12:44 upgrade nginx:amd64 1.18.0-1 1.18.0-2
      const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d) (install|upgrade|remove|purge) (\S+) (\S+) (\S+)$/.exec(line.trim())
      if (!m) continue
      const at = localStamp(clock, +m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])
      const name = m[8].replace(/:[a-z0-9-]+$/, '')
      if (at === null || !PACKAGE_NAME.test(name)) continue
      const gone = m[7] === 'remove' || m[7] === 'purge'
      const version = gone ? m[9] : m[10]
      changes.push({ at, action: gone ? 'remove' : (m[7] as 'install' | 'upgrade'), name, version: PACKAGE_VERSION.test(version) ? version : null })
    }
  }
  return { manager, changes: changes.sort((a, b) => b.at - a.at).slice(0, ACTIVITY_ROWS_MAX) }
}

const UNIT_NAME = /^([A-Za-z0-9][A-Za-z0-9_.@:\\-]{0,120})\.service$/

function parseServices(lines: string[] | undefined, clock: Clock): ServerActivity['services'] {
  if (!lines || clock.bootAt === null) return null
  const bootAt = clock.bootAt
  const changes: ActivityServiceChange[] = []
  let withBoot = 0
  let units = 0
  let unit: Record<string, string> = {}
  const flush = (): void => {
    const u = unit
    unit = {}
    const name = UNIT_NAME.exec(u.Id ?? '')?.[1]
    if (!name) return
    units++
    const started = num(u.ActiveEnterTimestampMonotonic) ?? 0
    const stopped = num(u.InactiveEnterTimestampMonotonic) ?? 0
    const restarts = num(u.NRestarts)
    const at = (usec: number): number => Math.round(bootAt + usec / 1000)
    if (u.ActiveState === 'failed' && stopped > 0) changes.push({ name, kind: 'failed', at: at(stopped), restarts })
    else if (u.ActiveState === 'active' && started > 0) {
      if (started < BOOT_GRACE_SECONDS * 1e6 && !restarts) withBoot++
      else changes.push({ name, kind: 'started', at: at(started), restarts })
    } else if (u.ActiveState === 'inactive' && stopped > 0 && started > 0 && stopped >= BOOT_GRACE_SECONDS * 1e6) {
      // One that ran and stopped after the boot was over; the boot's own one-shot jobs are left out.
      changes.push({ name, kind: 'stopped', at: at(stopped), restarts })
    }
  }
  for (const line of lines) {
    if (!line.trim()) {
      flush()
      continue
    }
    const eq = line.indexOf('=')
    if (eq > 0) unit[line.slice(0, eq)] = line.slice(eq + 1).trim()
  }
  flush()
  // No unit at all: the service manager did not answer (or is not systemd).
  if (!units) return null
  return { changes: changes.sort((a, b) => b.at - a.at).slice(0, ACTIVITY_ROWS_MAX), withBoot }
}

/** Null when the output is not this script's at all. */
export function parseActivity(stdout: string): ServerActivity | null {
  const sections = splitSections(stdout)
  if (!sections) return null
  const clock = parseClock(sections.get('clock'))
  if (!clock) return null
  const state = (sections.get('sysstat') ?? []).find((l) => l.startsWith('state '))?.slice(6).trim()
  const days = /^days (\d+)$/.exec((sections.get('sysstat') ?? []).find((l) => l.startsWith('days ')) ?? '')
  const found = parseSeries(sections, clock)
  const any = Object.values(found).some((s) => s !== null)
  const files = /^found (\d+) unreadable (\d+)$/.exec((sections.get('sar-files') ?? []).find((l) => l.startsWith('found ')) ?? '')
  // What is said of sysstat is only what was seen: a section that never came, a day file that
  // could not be opened or a tool that gave nothing is "not read", not "nothing recorded".
  const sysstat: ServerActivity['sysstat'] = any
    ? 'ok'
    : state === 'none'
      ? 'none'
      : state === 'empty' || (state === 'ok' && files && files[1] === '0' && files[2] === '0')
        ? 'empty'
        : 'unread'
  return {
    complete: sections.has('end'),
    sysstat,
    daysKept: days ? Number(days[1]) : null,
    series: found,
    boots: parseBoots(sections.get('boots'), clock),
    packages: parsePackages(sections.get('packages'), clock),
    services: parseServices(sections.get('services'), clock)
  }
}
