/**
 * Pure half of the server sheet's specifications (src/main/remote-specs.ts): the read-only
 * script that runs on the server, and the parser for what it prints. Free of ssh2 and
 * electron so it is unit-testable.
 *
 * It is the slow reading: it waits a second between two samples of the CPU and network
 * counters and lists the installed packages, so it runs only when asked. One exec answers
 * everything, each section after a marker line and each failing on its own, as the Status
 * reading does (remote-status-pure.ts).
 *
 * What it reads is names and numbers: the system's identity, block devices, filesystems,
 * addresses, listening ports and package versions. It reads no process command line, no
 * environment, no configuration file's contents beyond the name servers, and nothing with
 * sudo; a listening port therefore comes without the process that owns it. The script is
 * fixed: nothing from the screen or from the server reaches it.
 *
 * Forms an old server understands (CentOS 7): /proc and /sys first, plain-text tool output,
 * `df -P`, `ip -o`, `ss` without `-H`. Tools that can block run under `timeout` when the
 * server has it.
 */

import type {
  ServerSpecs,
  SpecsAddress,
  SpecsBlockDevice,
  SpecsMount,
  SpecsNetRate,
  SpecsPackages,
  SpecsPort,
  SpecsSystem
} from '../shared/server-specs'

export type { ServerSpecs } from '../shared/server-specs'

export const SPECS_MARK = '@@argos-specs'

/** The most packages listed; the real count is printed apart. */
export const SPECS_PACKAGES_MAX = 4000

function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/** The command run over an SSH exec channel. No part of it varies. */
export function specsCommand(): string {
  const mark = (name: string) => `printf '%s ${name}\\n' "$M"`
  const sample = ['cat /proc/uptime 2>/dev/null', 'head -n 1 /proc/stat 2>/dev/null', 'cat /proc/net/dev 2>/dev/null']
  const script = [
    // A line of its own first: a shell that writes at startup without ending its last line
    // would otherwise glue it to the first line of the answer.
    'echo',
    'export LC_ALL=C',
    'T=""; TL=""; command -v timeout >/dev/null 2>&1 && T="timeout 5" && TL="timeout 20"',
    `M=${shQuote(SPECS_MARK)}`,
    mark('system'),
    "grep -E '^(PRETTY_NAME|NAME|VERSION_ID)=' /etc/os-release 2>/dev/null",
    `printf 'kernel %s\\n' "$(uname -r 2>/dev/null)"`,
    `printf 'arch %s\\n' "$(uname -m 2>/dev/null)"`,
    `printf 'host %s\\n' "$(uname -n 2>/dev/null)"`,
    `printf 'tz %s\\n' "$(date +%Z 2>/dev/null)"`,
    `command -v systemd-detect-virt >/dev/null 2>&1 && printf 'virt %s\\n' "$($T systemd-detect-virt 2>/dev/null)"`,
    "grep -m 1 '^model name' /proc/cpuinfo 2>/dev/null",
    `printf 'cpus %s\\n' "$(grep -c '^processor' /proc/cpuinfo 2>/dev/null)"`,
    mark('sample1'),
    ...sample,
    'sleep 1',
    mark('sample2'),
    ...sample,
    mark('blocks'),
    'for d in /sys/block/*; do',
    '  n=${d##*/}',
    '  case "$n" in loop*|ram*|zram*|sr*|fd*|dm-*|md*) continue;; esac',
    `  printf 'dev %s|%s|%s|%s\\n' "$n" "$(cat "$d/size" 2>/dev/null)" "$(cat "$d/queue/rotational" 2>/dev/null)" "$(cat "$d/device/model" 2>/dev/null)"`,
    'done',
    // Local filesystems only, as the Status reading: a dead NFS mount would hang df.
    mark('fstype'),
    '$T df -P -T -l -x tmpfs -x devtmpfs -x overlay -x squashfs 2>/dev/null',
    mark('inodes'),
    '$T df -P -i -l -x tmpfs -x devtmpfs -x overlay -x squashfs 2>/dev/null',
    mark('addr'),
    '$T ip -o addr show 2>/dev/null',
    mark('route'),
    '$T ip route show default 2>/dev/null',
    mark('dns'),
    "grep -E '^nameserver[[:space:]]' /etc/resolv.conf 2>/dev/null",
    mark('ports'),
    '$T ss -ltun 2>/dev/null',
    // Last: the longest section, so a cut answer loses only its end.
    mark('packages'),
    'if command -v rpm >/dev/null 2>&1; then',
    "  printf 'manager rpm\\n'",
    "  P=$($TL rpm -qa --qf '%{NAME}\\t%{VERSION}-%{RELEASE}\\n' 2>/dev/null | sort)",
    'elif command -v dpkg-query >/dev/null 2>&1; then',
    "  printf 'manager dpkg\\n'",
    // With each package's state, to leave out the ones removed with their settings kept.
    "  P=$($TL dpkg-query -W -f '${Package}\\t${Version}\\t${Status}\\n' 2>/dev/null | grep 'ok installed$' | cut -f 1,2 | sort)",
    'else P=""; fi',
    `printf 'count %s\\n' "$(printf '%s\\n' "$P" | grep -c .)"`,
    `printf '%s\\n' "$P" | head -n ${SPECS_PACKAGES_MAX}`,
    mark('end')
  ].join('\n')
  return `sh -c ${shQuote(script)}`
}

function splitSections(stdout: string): Map<string, string[]> | null {
  const lines = String(stdout ?? '').replace(/\r/g, '').split('\n')
  const prefix = `${SPECS_MARK} `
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

/** Text from the server, for display: control characters dropped, trimmed, capped. Null when empty. */
function clean(s: string | undefined, max = 120): string | null {
  if (s === undefined) return null
  // eslint-disable-next-line no-control-regex
  const out = s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
  return out || null
}

function int(s: string | undefined): number | null {
  return s !== undefined && /^\d+$/.test(s) ? Number(s) : null
}

function parseSystem(lines: string[] | undefined): SpecsSystem {
  const out: SpecsSystem = { os: null, kernel: null, arch: null, hostname: null, virtualization: null, timezone: null, cpuModel: null, cpus: null }
  if (!lines) return out
  let name: string | null = null
  let version: string | null = null
  for (const raw of lines) {
    const line = raw.trim()
    const kv = /^(PRETTY_NAME|NAME|VERSION_ID)=(.*)$/.exec(line)
    if (kv) {
      const value = clean(kv[2].replace(/^["']|["']$/g, ''))
      if (kv[1] === 'PRETTY_NAME') out.os = out.os ?? value
      else if (kv[1] === 'NAME') name = name ?? value
      else version = version ?? value
      continue
    }
    const model = /^model name\s*:\s*(.*)$/.exec(line)
    if (model) {
      out.cpuModel = out.cpuModel ?? clean(model[1])
      continue
    }
    const sp = line.indexOf(' ')
    const key = sp === -1 ? line : line.slice(0, sp)
    const value = sp === -1 ? '' : line.slice(sp + 1)
    if (key === 'kernel') out.kernel = out.kernel ?? clean(value)
    else if (key === 'arch') out.arch = out.arch ?? clean(value, 32)
    else if (key === 'host') out.hostname = out.hostname ?? clean(value)
    else if (key === 'tz') out.timezone = out.timezone ?? clean(value, 16)
    else if (key === 'virt') out.virtualization = out.virtualization ?? clean(value, 32)
    else if (key === 'cpus') {
      const n = int(value.trim())
      if (out.cpus === null && n !== null && n > 0) out.cpus = n
    }
  }
  if (!out.os && name) out.os = version ? `${name} ${version}` : name
  return out
}

interface Sample {
  uptime: number | null
  cpu: { busy: number; total: number } | null
  net: Map<string, { rx: number; tx: number }>
}

function parseSample(lines: string[] | undefined): Sample | null {
  if (!lines) return null
  const sample: Sample = { uptime: null, cpu: null, net: new Map() }
  for (const raw of lines) {
    const line = raw.trim()
    if (sample.uptime === null && /^\d+(\.\d+)?\s+\d+(\.\d+)?$/.test(line)) {
      sample.uptime = Number(line.split(/\s+/)[0])
      continue
    }
    if (line.startsWith('cpu ')) {
      const n = line.split(/\s+/).slice(1).map((x) => (/^\d+$/.test(x) ? Number(x) : NaN))
      // user nice system idle iowait irq softirq steal; guest time is already inside user.
      const fields = n.slice(0, 8)
      if (fields.length >= 4 && fields.every((x) => Number.isFinite(x))) {
        const total = fields.reduce((a, b) => a + b, 0)
        const idle = fields[3] + (fields[4] ?? 0)
        sample.cpu = { busy: total - idle, total }
      }
      continue
    }
    const net = /^([^\s:]+):\s*(.+)$/.exec(line)
    if (net) {
      const cols = net[2].trim().split(/\s+/)
      const rx = int(cols[0])
      const tx = int(cols[8])
      if (rx !== null && tx !== null && !sample.net.has(net[1])) sample.net.set(net[1], { rx, tx })
    }
  }
  return sample
}

/** Loopback and the interfaces containers and bridges make: not the server's own traffic. */
export function isVirtualInterface(name: string): boolean {
  return /^(lo|veth|docker|br-|virbr|cni|flannel|cali|kube|dummy|podman|vnet|tap)/.test(name)
}

function cpuPercent(a: Sample | null, b: Sample | null): number | null {
  if (!a?.cpu || !b?.cpu) return null
  const total = b.cpu.total - a.cpu.total
  const busy = b.cpu.busy - a.cpu.busy
  if (!(total > 0) || busy < 0) return null
  return Math.min(100, Math.max(0, (busy / total) * 100))
}

function netRates(a: Sample | null, b: Sample | null): SpecsNetRate[] | null {
  if (!a || !b || a.net.size === 0 || b.net.size === 0) return null
  const dt = a.uptime !== null && b.uptime !== null ? b.uptime - a.uptime : 1
  if (!(dt > 0.2)) return null
  const out: SpecsNetRate[] = []
  for (const [iface, second] of b.net) {
    if (isVirtualInterface(iface)) continue
    const first = a.net.get(iface)
    if (!first) continue
    const rx = second.rx - first.rx
    const tx = second.tx - first.tx
    // A counter that went backwards (it wrapped, or the interface was reset) is not a rate.
    if (rx < 0 || tx < 0) continue
    out.push({ iface: iface.slice(0, 32), rxBps: rx / dt, txBps: tx / dt })
  }
  out.sort((x, y) => y.rxBps + y.txBps - (x.rxBps + x.txBps) || x.iface.localeCompare(y.iface))
  return out
}

function parseBlocks(lines: string[] | undefined): SpecsBlockDevice[] | null {
  if (!lines) return null
  const out: SpecsBlockDevice[] = []
  for (const raw of lines) {
    const m = /^dev ([A-Za-z0-9_.:-]{1,32})\|(\d*)\|([01]?)\|(.*)$/.exec(raw.trim())
    if (!m) continue
    // /sys counts 512-byte sectors whatever the device's own sector size.
    const sizeBytes = (int(m[2]) ?? 0) * 512
    if (sizeBytes === 0) continue
    out.push({ name: m[1], sizeBytes, rotational: m[3] === '' ? null : m[3] === '1', model: clean(m[4], 64) })
  }
  return out.length ? out : null
}

function parseMounts(typeLines: string[] | undefined, inodeLines: string[] | undefined): SpecsMount[] | null {
  if (!typeLines) return null
  const inodes = new Map<string, number | null>()
  for (const line of inodeLines ?? []) {
    // Filesystem Inodes IUsed IFree IUse% Mounted on; `-` where there is no fixed count.
    const m = /^(\S+)\s+(\d+|-)\s+(\d+|-)\s+(\d+|-)\s+(\d+%|-)\s+(.+?)\s*$/.exec(line)
    if (m) inodes.set(m[6], m[5] === '-' ? null : Number(m[5].slice(0, -1)))
  }
  const out: SpecsMount[] = []
  for (const line of typeLines) {
    const m = /^(\S+)\s+(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+(.+?)\s*$/.exec(line)
    if (!m || Number(m[3]) === 0) continue
    out.push({ filesystem: m[1].slice(0, 120), type: m[2].slice(0, 24), mount: m[7].slice(0, 200), inodesPercent: inodes.get(m[7]) ?? null })
  }
  if (!out.length) return null
  out.sort((a, b) => a.mount.localeCompare(b.mount))
  return out
}

function parseAddresses(lines: string[] | undefined): SpecsAddress[] | null {
  if (!lines) return null
  const out: SpecsAddress[] = []
  for (const line of lines) {
    // `2: eth0    inet 10.0.12.21/24 brd … scope global eth0`
    const m = /^\d+:\s+(\S+)\s+(inet6?)\s+([0-9A-Fa-f:.]+\/\d{1,3})\s.*\bscope\s+(\w+)/.exec(line)
    if (!m) continue
    const iface = m[1].replace(/@.*$/, '')
    // Loopback and link-local addresses say nothing about how the server is reached.
    if (isVirtualInterface(iface) || m[4] !== 'global') continue
    out.push({ iface: iface.slice(0, 32), family: m[2] as 'inet' | 'inet6', address: m[3] })
  }
  return out.length || lines.some((l) => l.trim()) ? out : null
}

function parseGateway(lines: string[] | undefined): string | null {
  for (const line of lines ?? []) {
    const m = /^default\s+via\s+([0-9A-Fa-f:.]+)(?:\s+dev\s+(\S+))?/.exec(line.trim())
    if (m) return m[2] ? `${m[1]} (${m[2].slice(0, 32)})` : m[1]
  }
  return null
}

function parseDns(lines: string[] | undefined): string[] | null {
  if (!lines) return null
  const out: string[] = []
  for (const line of lines) {
    const m = /^nameserver\s+([0-9A-Fa-f:.%a-z]+)\s*$/.exec(line.trim())
    if (m && !out.includes(m[1]) && out.length < 6) out.push(m[1].slice(0, 64))
  }
  return out.length ? out : null
}

function parsePorts(lines: string[] | undefined): SpecsPort[] | null {
  if (!lines || !lines.some((l) => /^Netid\b/.test(l.trim()))) return null
  const seen = new Set<string>()
  const out: SpecsPort[] = []
  for (const raw of lines) {
    const cols = raw.trim().split(/\s+/)
    if (cols[0] !== 'tcp' && cols[0] !== 'udp') continue
    // Netid State Recv-Q Send-Q Local:Port Peer:Port
    const local = cols[4]
    const at = local?.lastIndexOf(':') ?? -1
    if (!local || at <= 0) continue
    const port = int(local.slice(at + 1))
    if (port === null || port < 1 || port > 65535) continue
    const address = local.slice(0, at).slice(0, 64)
    const key = `${cols[0]} ${address} ${port}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ proto: cols[0], address, port })
  }
  // By code point, so the order is the same on every machine.
  const byText = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0)
  out.sort((a, b) => a.port - b.port || byText(a.proto, b.proto) || byText(a.address, b.address))
  return out.slice(0, 500)
}

function parsePackages(lines: string[] | undefined): SpecsPackages | null {
  if (!lines) return null
  let manager: 'rpm' | 'dpkg' | null = null
  let count: number | null = null
  const list: { name: string; version: string }[] = []
  for (const raw of lines) {
    if (manager === null) {
      const m = /^manager (rpm|dpkg)$/.exec(raw.trim())
      if (m) manager = m[1] as 'rpm' | 'dpkg'
      continue
    }
    if (count === null) {
      const c = /^count (\d+)$/.exec(raw.trim())
      if (c) count = Number(c[1])
      continue
    }
    const tab = raw.indexOf('\t')
    if (tab <= 0 || list.length >= SPECS_PACKAGES_MAX) continue
    const name = raw.slice(0, tab).trim()
    const version = raw.slice(tab + 1).trim()
    if (/^[A-Za-z0-9][A-Za-z0-9+_.:-]{0,99}$/.test(name) && /^[A-Za-z0-9+_.:~^-]{1,80}$/.test(version)) list.push({ name, version })
  }
  if (!manager || count === null || count === 0) return null
  // Cut by the cap only: a row left out for its odd name does not make the list partial.
  return { manager, count, list, truncated: count > SPECS_PACKAGES_MAX }
}

/**
 * Reads what specsCommand printed. Each section is read on its own and comes back null (or
 * with null fields) when it is missing or does not make sense. Null when there is no marker
 * at all (not this script's answer).
 */
export function parseSpecs(stdout: string): ServerSpecs | null {
  const s = splitSections(stdout)
  if (!s) return null
  const first = parseSample(s.get('sample1'))
  const second = parseSample(s.get('sample2'))
  return {
    complete: s.has('end'),
    system: parseSystem(s.get('system')),
    cpuPercent: cpuPercent(first, second),
    net: netRates(first, second),
    blocks: parseBlocks(s.get('blocks')),
    mounts: parseMounts(s.get('fstype'), s.get('inodes')),
    addresses: parseAddresses(s.get('addr')),
    gateway: parseGateway(s.get('route')),
    dns: parseDns(s.get('dns')),
    ports: parsePorts(s.get('ports')),
    packages: parsePackages(s.get('packages'))
  }
}
