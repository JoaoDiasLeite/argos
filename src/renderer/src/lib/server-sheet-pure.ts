/**
 * The server sheet's pure half: which sections are open (remembered between visits) and
 * what a reading says that deserves a warning. Nothing here reads the server; it works on
 * the reading the Status pane already takes.
 */
import type { RemoteStatus, SpecsNetRate, SpecsPackages, StatusDisk } from '../types'
import { loadTone, percentOf, usageTone, type StatusTone } from './status-format-pure'

export const SHEET_SECTIONS = ['resources', 'services', 'system', 'storage', 'network', 'ports', 'software', 'access'] as const
export type SheetSection = (typeof SHEET_SECTIONS)[number]
export type SheetOpen = Record<SheetSection, boolean>

/** One choice for every server: the sheet is laid out the same wherever it is opened. */
export const SHEET_OPEN_KEY = 'argos.serverSheet.open.v1'

export const DEFAULT_SHEET_OPEN: SheetOpen = {
  resources: true,
  services: false,
  system: false,
  storage: false,
  network: false,
  ports: false,
  software: false,
  access: false
}

/** Anything that is not what `serializeSheetOpen` wrote reads as the defaults; a section
 *  missing from it (one added later) keeps its default. */
export function parseSheetOpen(raw: string | null): SheetOpen {
  const out: SheetOpen = { ...DEFAULT_SHEET_OPEN }
  if (!raw) return out
  try {
    const v: unknown = JSON.parse(raw)
    if (!v || typeof v !== 'object' || Array.isArray(v)) return out
    for (const id of SHEET_SECTIONS) {
      const b = (v as Record<string, unknown>)[id]
      if (typeof b === 'boolean') out[id] = b
    }
  } catch {
    // Not ours: the defaults.
  }
  return out
}

export function serializeSheetOpen(open: SheetOpen): string {
  return JSON.stringify(Object.fromEntries(SHEET_SECTIONS.map((id) => [id, open[id] === true])))
}

export function toggleSheetSection(open: SheetOpen, id: SheetSection): SheetOpen {
  return { ...open, [id]: !open[id] }
}

/** The filesystem with the least room left, by percentage; the larger one on a tie. */
export function fullestDisk(disks: readonly StatusDisk[] | null): StatusDisk | null {
  if (!disks || disks.length === 0) return null
  return disks.reduce((a, b) => (b.usedPercent > a.usedPercent || (b.usedPercent === a.usedPercent && b.sizeKb > a.sizeKb) ? b : a))
}

export interface MemoryUse {
  usedKb: number
  percent: number
  swapUsedKb: number
  swapPercent: number
}

export function memoryUse(m: NonNullable<RemoteStatus['memory']>): MemoryUse {
  const usedKb = Math.max(0, m.totalKb - m.availableKb)
  const swapUsedKb = Math.max(0, m.swapTotalKb - m.swapFreeKb)
  return { usedKb, percent: percentOf(usedKb, m.totalKb), swapUsedKb, swapPercent: percentOf(swapUsedKb, m.swapTotalKb) }
}

export type SheetWarning =
  | { kind: 'disk'; tone: 'warn' | 'alert'; mount: string; percent: number }
  | { kind: 'memory'; tone: 'warn' | 'alert'; percent: number }
  | { kind: 'load'; tone: 'warn' | 'alert'; perCpu: number }
  | { kind: 'failedUnits'; tone: 'alert'; units: string[] }
  | { kind: 'service'; tone: 'alert'; name: string }

/** A watched service and a unit systemd lists are the same thing under either name. */
const sameUnit = (unit: string, service: string): boolean => unit === service || unit === `${service}.service` || `${unit}.service` === service

/**
 * The failed units that are not already on the sheet as a watched service that failed, so
 * one failure is one row. Null when the server gave no list.
 */
export function otherFailedUnits(s: RemoteStatus): string[] | null {
  if (!s.failedUnits) return null
  const shown = (s.services ?? []).filter((svc) => svc.state === 'failed').map((svc) => svc.name)
  return s.failedUnits.filter((u) => !shown.some((name) => sameUnit(u, name)))
}

const strong = (tone: StatusTone): tone is 'warn' | 'alert' => tone === 'warn' || tone === 'alert'

/**
 * What in this reading is past a limit, the alerts first. The limits are the Status pane's
 * own (disks and memory from 80 %, load from 0.7 per CPU). A section the server did not
 * answer adds nothing: no warning is not a statement that all is well.
 */
export function sheetWarnings(s: RemoteStatus): SheetWarning[] {
  const out: SheetWarning[] = []
  for (const d of s.disks ?? []) {
    if (d.level !== 'ok') out.push({ kind: 'disk', tone: d.level, mount: d.mount, percent: d.usedPercent })
  }
  if (s.memory) {
    const { percent } = memoryUse(s.memory)
    const tone = usageTone(percent)
    if (strong(tone)) out.push({ kind: 'memory', tone, percent })
  }
  if (s.load && s.load.cpus) {
    const tone = loadTone(s.load.one, s.load.cpus)
    if (strong(tone)) out.push({ kind: 'load', tone, perCpu: s.load.one / s.load.cpus })
  }
  const failed = s.failedUnits ?? []
  if (failed.length > 0) out.push({ kind: 'failedUnits', tone: 'alert', units: [...failed] })
  for (const svc of s.services ?? []) {
    // A watched service that failed is already in the failed units when systemd listed them.
    const listed = failed.some((u) => sameUnit(u, svc.name))
    if (svc.state === 'failed' && !listed) out.push({ kind: 'service', tone: 'alert', name: svc.name })
  }
  return [...out.filter((w) => w.tone === 'alert'), ...out.filter((w) => w.tone === 'warn')]
}

/** How many of the watched services are active, out of how many. Null with no list. */
export function servicesCount(s: RemoteStatus): { active: number; total: number } | null {
  if (!s.services) return null
  return { active: s.services.filter((svc) => svc.state === 'active').length, total: s.services.length }
}

// ─── The specifications (the slow reading) ─────────────────────────────────────

/** How long a sample of CPU and network use stands beside a newer quick reading. */
export const SAMPLE_FRESH_MS = 5 * 60_000

/**
 * Whether the CPU and network sample may be shown on top, beside the quick reading taken at
 * `statusAt`: only when the two were read close together. An older sample stays in its own
 * sections, under its own time, and never passes for the server as it is now.
 */
export function sampleIsFresh(specsAt: number | null | undefined, statusAt: number | null | undefined): boolean {
  if (typeof specsAt !== 'number' || typeof statusAt !== 'number') return false
  return Math.abs(statusAt - specsAt) <= SAMPLE_FRESH_MS
}

/** Bytes in binary units: "512 B", "1.5 KiB", "20.0 GiB". */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
  let n = bytes
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return i === 0 ? `${Math.round(n)} B` : `${n.toFixed(1)} ${units[i]}`
}

/** A transfer rate from bytes per second, in bits as networks are measured: "840 kbit/s", "2.4 Mbit/s". */
export function formatRate(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '0 bit/s'
  const bits = bytesPerSecond * 8
  if (bits < 1000) return `${Math.round(bits)} bit/s`
  if (bits < 1_000_000) return `${Math.round(bits / 1000)} kbit/s`
  if (bits < 1_000_000_000) return `${(bits / 1_000_000).toFixed(1)} Mbit/s`
  return `${(bits / 1_000_000_000).toFixed(2)} Gbit/s`
}

/** Everything the server's own interfaces moved over the sample; null when none was read. */
export function totalRate(net: readonly SpecsNetRate[] | null): { rxBps: number; txBps: number; busiest: string } | null {
  if (!net || net.length === 0) return null
  let rxBps = 0
  let txBps = 0
  for (const r of net) {
    rxBps += r.rxBps
    txBps += r.txBps
  }
  return { rxBps, txBps, busiest: net[0].iface }
}

/** The most package rows drawn at once: the pane is narrow and a server has thousands. */
export const PACKAGE_ROWS_MAX = 60

/**
 * The packages whose name holds the typed text, case ignored, capped for the screen. The
 * search never leaves the window. `matches` counts every hit, shown or not.
 */
export function filterPackages(
  packages: SpecsPackages,
  query: string,
  max = PACKAGE_ROWS_MAX
): { rows: SpecsPackages['list']; matches: number } {
  const q = query.trim().toLowerCase()
  const hits = q ? packages.list.filter((p) => p.name.toLowerCase().includes(q)) : packages.list
  return { rows: hits.slice(0, max), matches: hits.length }
}

/** Total size of the block devices, for the Storage summary. */
export function blocksTotalBytes(blocks: readonly { sizeBytes: number }[] | null): number {
  return (blocks ?? []).reduce((sum, b) => sum + b.sizeBytes, 0)
}
