import { describe, it, expect } from 'vitest'
import type { RemoteStatus, StatusDisk } from '../types'
import {
  DEFAULT_SHEET_OPEN,
  PACKAGE_ROWS_MAX,
  SAMPLE_FRESH_MS,
  blocksTotalBytes,
  filterPackages,
  formatBytes,
  formatRate,
  sampleIsFresh,
  totalRate,
  fullestDisk,
  memoryUse,
  otherFailedUnits,
  parseSheetOpen,
  serializeSheetOpen,
  servicesCount,
  sheetWarnings,
  toggleSheetSection
} from './server-sheet-pure'

const GIB = 1024 * 1024

function disk(mount: string, usedPercent: number, sizeKb = 10 * GIB): StatusDisk {
  const usedKb = Math.round((sizeKb * usedPercent) / 100)
  return {
    filesystem: `/dev/${mount.replace(/\W/g, '') || 'root'}`,
    mount,
    sizeKb,
    usedKb,
    availKb: sizeKb - usedKb,
    usedPercent,
    level: usedPercent >= 90 ? 'alert' : usedPercent >= 80 ? 'warn' : 'ok'
  }
}

function status(over: Partial<RemoteStatus> = {}): RemoteStatus {
  return {
    complete: true,
    load: { one: 0.5, five: 0.4, fifteen: 0.3, cpus: 4 },
    uptimeSeconds: 86400,
    memory: { totalKb: 8 * GIB, availableKb: 6 * GIB, swapTotalKb: 2 * GIB, swapFreeKb: 2 * GIB },
    disks: [disk('/', 40)],
    failedUnits: [],
    services: [{ name: 'sshd', state: 'active', sub: 'running' }],
    ...over
  }
}

describe('which sections are open', () => {
  it('starts on the defaults', () => {
    expect(parseSheetOpen(null)).toEqual(DEFAULT_SHEET_OPEN)
    expect(parseSheetOpen('')).toEqual(DEFAULT_SHEET_OPEN)
  })

  it('comes back as it was saved', () => {
    const open = toggleSheetSection(toggleSheetSection(DEFAULT_SHEET_OPEN, 'resources'), 'access')
    expect(open).toEqual({ ...DEFAULT_SHEET_OPEN, resources: false, access: true })
    expect(parseSheetOpen(serializeSheetOpen(open))).toEqual(open)
  })

  it('keeps the default of a section the saved choice does not name', () => {
    expect(parseSheetOpen(JSON.stringify({ services: true }))).toEqual({ ...DEFAULT_SHEET_OPEN, services: true })
  })

  it('reads anything else as the defaults', () => {
    for (const raw of ['not json', '[]', 'null', '7', JSON.stringify({ resources: 'yes', extra: true })]) {
      expect(parseSheetOpen(raw)).toEqual(DEFAULT_SHEET_OPEN)
    }
  })

  it('does not change the object it was given', () => {
    const before = { ...DEFAULT_SHEET_OPEN }
    toggleSheetSection(DEFAULT_SHEET_OPEN, 'services')
    expect(DEFAULT_SHEET_OPEN).toEqual(before)
  })
})

describe('fullestDisk', () => {
  it('is the one with the highest percentage, wherever it sits in the list', () => {
    expect(fullestDisk([disk('/', 40), disk('/data', 84), disk('/boot', 43)])?.mount).toBe('/data')
  })
  it('takes the larger filesystem on a tie', () => {
    expect(fullestDisk([disk('/boot', 50, GIB), disk('/data', 50, 500 * GIB)])?.mount).toBe('/data')
  })
  it('is nothing with no disks', () => {
    expect(fullestDisk(null)).toBeNull()
    expect(fullestDisk([])).toBeNull()
  })
})

describe('memoryUse', () => {
  it('counts what is not available as used', () => {
    const m = memoryUse({ totalKb: 8 * GIB, availableKb: 2 * GIB, swapTotalKb: 4 * GIB, swapFreeKb: 3 * GIB })
    expect(m.usedKb).toBe(6 * GIB)
    expect(m.percent).toBe(75)
    expect(m.swapUsedKb).toBe(GIB)
    expect(m.swapPercent).toBe(25)
  })
  it('reads a server without swap as 0 %', () => {
    expect(memoryUse({ totalKb: GIB, availableKb: GIB, swapTotalKb: 0, swapFreeKb: 0 }).swapPercent).toBe(0)
  })
})

describe('sheetWarnings', () => {
  it('says nothing about a quiet reading', () => {
    expect(sheetWarnings(status())).toEqual([])
  })

  it('warns from the limits the Status pane uses', () => {
    expect(sheetWarnings(status({ disks: [disk('/', 79)] }))).toEqual([])
    expect(sheetWarnings(status({ disks: [disk('/', 80)] }))).toEqual([{ kind: 'disk', tone: 'warn', mount: '/', percent: 80 }])
    expect(sheetWarnings(status({ disks: [disk('/', 90)] }))[0].tone).toBe('alert')
  })

  it('warns about memory and load past their limits', () => {
    const w = sheetWarnings(
      status({
        memory: { totalKb: 10 * GIB, availableKb: GIB, swapTotalKb: 0, swapFreeKb: 0 },
        load: { one: 3, five: 1, fifteen: 1, cpus: 4 }
      })
    )
    expect(w).toEqual([
      { kind: 'memory', tone: 'alert', percent: 90 },
      { kind: 'load', tone: 'warn', perCpu: 0.75 }
    ])
  })

  it('does not judge the load without a CPU count', () => {
    expect(sheetWarnings(status({ load: { one: 50, five: 50, fifteen: 50, cpus: null } }))).toEqual([])
  })

  it('lists failed units once, and a failed watched service only when they do not', () => {
    const svc = { name: 'nginx', state: 'failed' as const }
    expect(sheetWarnings(status({ failedUnits: ['nginx.service'], services: [svc] }))).toEqual([
      { kind: 'failedUnits', tone: 'alert', units: ['nginx.service'] }
    ])
    expect(sheetWarnings(status({ failedUnits: null, services: [svc] }))).toEqual([{ kind: 'service', tone: 'alert', name: 'nginx' }])
  })

  it('does not warn about a service that is only stopped', () => {
    expect(sheetWarnings(status({ services: [{ name: 'docker', state: 'inactive' }] }))).toEqual([])
  })

  it('puts the alerts first', () => {
    const w = sheetWarnings(status({ disks: [disk('/', 85), disk('/data', 95)], failedUnits: ['x.service'] }))
    expect(w.map((x) => x.tone)).toEqual(['alert', 'alert', 'warn'])
  })

  it('adds nothing for sections the server did not answer', () => {
    expect(sheetWarnings(status({ load: null, memory: null, disks: null, failedUnits: null, services: null }))).toEqual([])
  })
})

describe('servicesCount', () => {
  it('counts the active ones out of the watched', () => {
    expect(
      servicesCount(
        status({
          services: [
            { name: 'sshd', state: 'active' },
            { name: 'nginx', state: 'failed' },
            { name: 'docker', state: 'inactive' }
          ]
        })
      )
    ).toEqual({ active: 1, total: 3 })
  })
  it('is nothing when the list did not come', () => {
    expect(servicesCount(status({ services: null }))).toBeNull()
  })
})

describe('otherFailedUnits', () => {
  it('leaves out a unit already shown as a watched service that failed', () => {
    const s = status({
      failedUnits: ['nginx.service', 'backup.timer'],
      services: [
        { name: 'nginx', state: 'failed' },
        { name: 'sshd', state: 'active' }
      ]
    })
    expect(otherFailedUnits(s)).toEqual(['backup.timer'])
  })
  it('keeps a failed unit whose watched service does not say it failed', () => {
    expect(otherFailedUnits(status({ failedUnits: ['nginx.service'], services: [{ name: 'nginx', state: 'unknown' }] }))).toEqual(['nginx.service'])
  })
  it('is nothing when the server gave no list', () => {
    expect(otherFailedUnits(status({ failedUnits: null }))).toBeNull()
  })
})

describe('the specifications', () => {
  it('shows a sample on top only when it was read close to the quick reading', () => {
    const at = 1_800_000_000_000
    expect(sampleIsFresh(at, at + 30_000)).toBe(true)
    expect(sampleIsFresh(at + 30_000, at)).toBe(true)
    expect(sampleIsFresh(at, at + SAMPLE_FRESH_MS)).toBe(true)
    // An hour old: it stays in its sections, under its own time.
    expect(sampleIsFresh(at, at + 3_600_000)).toBe(false)
    expect(sampleIsFresh(null, at)).toBe(false)
    expect(sampleIsFresh(at, null)).toBe(false)
    expect(sampleIsFresh(undefined, undefined)).toBe(false)
  })

  it('formats sizes and rates', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1536)).toBe('1.5 KiB')
    expect(formatBytes(20 * 1024 ** 3)).toBe('20.0 GiB')
    expect(formatBytes(-1)).toBe('0 B')
    expect(formatBytes(NaN)).toBe('0 B')
    expect(formatRate(0)).toBe('0 bit/s')
    expect(formatRate(-5)).toBe('0 bit/s')
    expect(formatRate(100)).toBe('800 bit/s')
    expect(formatRate(105_000)).toBe('840 kbit/s')
    expect(formatRate(300_000)).toBe('2.4 Mbit/s')
    expect(formatRate(250_000_000)).toBe('2.00 Gbit/s')
  })

  it('adds the interfaces up, and has nothing to say when none was read', () => {
    expect(totalRate(null)).toBeNull()
    expect(totalRate([])).toBeNull()
    expect(
      totalRate([
        { iface: 'eth0', rxBps: 300, txBps: 50 },
        { iface: 'eth1', rxBps: 20, txBps: 5 }
      ])
    ).toEqual({ rxBps: 320, txBps: 55, busiest: 'eth0' })
  })

  it('searches packages by name, case ignored, and caps the rows', () => {
    const list = Array.from({ length: 200 }, (_, i) => ({ name: i % 2 ? `lib${i}` : `Python3-mod${i}`, version: '1.0' }))
    const packages = { manager: 'rpm' as const, count: 200, list, truncated: false }
    expect(filterPackages(packages, '').rows).toHaveLength(PACKAGE_ROWS_MAX)
    expect(filterPackages(packages, '').matches).toBe(200)
    const py = filterPackages(packages, '  python ')
    expect(py.matches).toBe(100)
    expect(py.rows).toHaveLength(PACKAGE_ROWS_MAX)
    expect(py.rows.every((p) => p.name.startsWith('Python3'))).toBe(true)
    expect(filterPackages(packages, 'lib199')).toEqual({ rows: [{ name: 'lib199', version: '1.0' }], matches: 1 })
    expect(filterPackages(packages, 'nothing')).toEqual({ rows: [], matches: 0 })
  })

  it('remembers the new sections closed by default, and keeps an older choice', () => {
    const open = parseSheetOpen(JSON.stringify({ resources: false, services: true, access: true }))
    expect(open).toMatchObject({ resources: false, services: true, access: true, system: false, storage: false, network: false, ports: false, software: false })
    expect(blocksTotalBytes(null)).toBe(0)
    expect(blocksTotalBytes([{ sizeBytes: 10 }, { sizeBytes: 5 }])).toBe(15)
  })
})
