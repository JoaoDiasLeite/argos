import { describe, it, expect } from 'vitest'
import type { RemoteStatus, StatusDisk } from '../types'
import {
  DEFAULT_SHEET_OPEN,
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
    expect(open).toEqual({ resources: false, services: false, access: true })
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
