import { describe, it, expect } from 'vitest'
import {
  DEFAULT_STATUS_SERVICES,
  DISK_ALERT_PERCENT,
  DISK_WARN_PERCENT,
  STATUS_SERVICES_MAX,
  diskLevel,
  parseStatus,
  readStatusServices,
  statusCommand
} from './remote-status-pure'

const M = '@@argos-status'

const ROCKY9 = [
  `${M} load`,
  '0.42 0.35 0.30 2/312 12345',
  `${M} cpus`,
  '4',
  `${M} uptime`,
  '864123.45 3200000.12',
  `${M} mem`,
  'MemTotal:        7864320 kB',
  'MemFree:          512000 kB',
  'MemAvailable:    4194304 kB',
  'Buffers:           20480 kB',
  'Cached:          3000000 kB',
  'SwapTotal:       2097148 kB',
  'SwapFree:        2000000 kB',
  `${M} disk`,
  'Filesystem         1024-blocks     Used Available Capacity Mounted on',
  '/dev/mapper/rl-root   52403200 26201600  26201600      50% /',
  '/dev/sda1              1038336   934502    103834      91% /boot',
  '/dev/mapper/rl-home   20961280 17000000   3961280      82% /home/shared data',
  'none                         0        0         0       0% /sys/fs/bpf',
  `${M} failed`,
  'systemd yes',
  'kdump.service loaded failed failed Crash recovery kernel arming',
  'rc 0',
  `${M} services`,
  'unit sshd',
  'LoadState=loaded',
  'ActiveState=active',
  'SubState=running',
  'unit crond',
  'LoadState=loaded',
  'ActiveState=active',
  'SubState=running',
  'unit firewalld',
  'LoadState=loaded',
  'ActiveState=inactive',
  'SubState=dead',
  'unit nginx',
  'LoadState=loaded',
  'ActiveState=failed',
  'SubState=failed',
  'unit postgresql',
  'LoadState=loaded',
  'ActiveState=reloading',
  'SubState=reload',
  'unit docker',
  'LoadState=not-found',
  'ActiveState=inactive',
  'SubState=dead',
  `${M} end`,
  ''
].join('\n')

// CentOS 7 on an old kernel: no MemAvailable, the bullet before a failed unit, CRLF.
const CENTOS7 = [
  `${M} load`,
  '1.05 0.98 0.90 1/201 999',
  `${M} cpus`,
  '2',
  `${M} uptime`,
  '120.00 200.00',
  `${M} mem`,
  'MemTotal:        3881904 kB',
  'MemFree:          200000 kB',
  'Buffers:          100000 kB',
  'Cached:           700000 kB',
  'SwapTotal:             0 kB',
  'SwapFree:              0 kB',
  `${M} disk`,
  'Filesystem     1024-blocks    Used Available Capacity Mounted on',
  '/dev/vda1         41926656 8000000  33926656      20% /',
  `${M} failed`,
  'systemd yes',
  '● rh-postgresql96-postgresql.service loaded failed failed PostgreSQL database server',
  '* wm\\x2dworker.service loaded failed failed Worker',
  'rc 0',
  `${M} services`,
  'unit sshd',
  'LoadState=loaded',
  'ActiveState=active',
  'SubState=running',
  'unit docker',
  'LoadState=not-found',
  'ActiveState=inactive',
  'SubState=dead',
  `${M} end`
].join('\r\n')

const DEFAULTS = { services: DEFAULT_STATUS_SERVICES, defaults: true }

describe('parseStatus', () => {
  it('reads a Rocky 9 answer', () => {
    const s = parseStatus(ROCKY9, DEFAULTS)
    expect(s).not.toBeNull()
    if (!s) return
    expect(s.complete).toBe(true)
    expect(s.load).toEqual({ one: 0.42, five: 0.35, fifteen: 0.3, cpus: 4 })
    expect(s.uptimeSeconds).toBe(864123.45)
    expect(s.memory).toEqual({ totalKb: 7864320, availableKb: 4194304, swapTotalKb: 2097148, swapFreeKb: 2000000 })
    expect(s.failedUnits).toEqual(['kdump.service'])
  })

  it('sorts disks fullest first, keeps a mount with a space, drops size 0 and grades them', () => {
    const s = parseStatus(ROCKY9, DEFAULTS)
    expect(s?.disks?.map((d) => [d.mount, d.usedPercent, d.level])).toEqual([
      ['/boot', 91, 'alert'],
      ['/home/shared data', 82, 'warn'],
      ['/', 50, 'ok']
    ])
    expect(s?.disks?.[0]).toMatchObject({ filesystem: '/dev/sda1', sizeKb: 1038336, usedKb: 934502, availKb: 103834 })
  })

  it('maps service states, reloading as active, and leaves out a default the host lacks', () => {
    const s = parseStatus(ROCKY9, DEFAULTS)
    expect(s?.services).toEqual([
      { name: 'sshd', state: 'active', sub: 'running' },
      { name: 'crond', state: 'active', sub: 'running' },
      { name: 'firewalld', state: 'inactive', sub: 'dead' },
      { name: 'nginx', state: 'failed', sub: 'failed' },
      { name: 'postgresql', state: 'active', sub: 'reload' }
    ])
  })

  it('keeps a not-found unit from the user own list', () => {
    const s = parseStatus(ROCKY9, { services: ['sshd', 'docker'], defaults: false })
    expect(s?.services).toEqual([
      { name: 'sshd', state: 'active', sub: 'running' },
      { name: 'docker', state: 'not-found' }
    ])
  })

  it('marks a listed name with no answer at all as unknown, and other states too', () => {
    const out = [`${M} failed`, 'systemd yes', `${M} services`, 'unit a', 'LoadState=loaded', 'ActiveState=deactivating', 'unit b', 'ActiveState=activating', `${M} end`].join('\n')
    const s = parseStatus(out, { services: ['a', 'b', 'c'], defaults: true })
    expect(s?.services).toEqual([
      { name: 'a', state: 'unknown' },
      { name: 'b', state: 'activating' },
      { name: 'c', state: 'unknown' }
    ])
  })

  it('reads a CentOS 7 answer: no MemAvailable, bullets, CRLF', () => {
    const s = parseStatus(CENTOS7, { services: ['sshd', 'docker'], defaults: true })
    expect(s?.complete).toBe(true)
    expect(s?.memory).toEqual({ totalKb: 3881904, availableKb: 1000000, swapTotalKb: 0, swapFreeKb: 0 })
    expect(s?.failedUnits).toEqual(['rh-postgresql96-postgresql.service', 'wm\\x2dworker.service'])
    expect(s?.disks).toEqual([
      { filesystem: '/dev/vda1', mount: '/', sizeKb: 41926656, usedKb: 8000000, availKb: 33926656, usedPercent: 20, level: 'ok' }
    ])
    expect(s?.services).toEqual([{ name: 'sshd', state: 'active', sub: 'running' }])
  })

  it('starts its answer on a line of its own', () => {
    expect(statusCommand(['sshd']).startsWith("sh -c 'echo\n")).toBe(true)
  })

  it('skips a login banner before the first marker', () => {
    const s = parseStatus(`*** Authorized use only ***\n0.99 0.99 0.99\nsystemd no\n${ROCKY9}`, DEFAULTS)
    expect(s?.load?.one).toBe(0.42)
    expect(s?.failedUnits).toEqual(['kdump.service'])
  })

  it('reads what a truncated answer holds and says it is not complete', () => {
    const cut = ROCKY9.slice(0, ROCKY9.indexOf(`${M} failed`))
    const s = parseStatus(cut, DEFAULTS)
    expect(s?.complete).toBe(false)
    expect(s?.load?.cpus).toBe(4)
    expect(s?.disks).toHaveLength(3)
    expect(s?.failedUnits).toBeNull()
    expect(s?.services).toBeNull()
  })

  it('has no failed units or services on a host without systemd', () => {
    const out = [`${M} load`, '0.1 0.2 0.3 1/50 7', `${M} failed`, 'systemd no', `${M} services`, `${M} end`].join('\n')
    const s = parseStatus(out, DEFAULTS)
    expect(s?.failedUnits).toBeNull()
    expect(s?.services).toBeNull()
    expect(s?.load).toEqual({ one: 0.1, five: 0.2, fifteen: 0.3, cpus: null })
  })

  it('reads systemd with nothing failed as an empty list', () => {
    const s = parseStatus([`${M} failed`, 'systemd yes', 'rc 0', `${M} end`].join('\n'), DEFAULTS)
    expect(s?.failedUnits).toEqual([])
  })

  it('does not read a systemctl that errored or timed out as nothing failed', () => {
    for (const tail of [[], ['rc 1'], ['rc 124']]) {
      const s = parseStatus([`${M} failed`, 'systemd yes', ...tail, `${M} end`].join('\n'), DEFAULTS)
      expect(s?.failedUnits).toBeNull()
    }
  })

  it('lets each section fail alone', () => {
    const without = (section: string) => {
      const lines = ROCKY9.split('\n')
      const from = lines.indexOf(`${M} ${section}`)
      let to = from + 1
      while (to < lines.length && !lines[to].startsWith(M)) to++
      return lines.slice(0, from + 1).concat(lines.slice(to)).join('\n')
    }
    const full = parseStatus(ROCKY9, DEFAULTS)!
    const cases: [string, keyof typeof full][] = [
      ['load', 'load'],
      ['uptime', 'uptimeSeconds'],
      ['mem', 'memory'],
      ['disk', 'disks'],
      ['failed', 'failedUnits']
    ]
    for (const [section, key] of cases) {
      const s = parseStatus(without(section), DEFAULTS)!
      expect(s[key], section).toBeNull()
      expect(s.complete, section).toBe(true)
      for (const [, other] of cases) if (other !== key) expect(s[other], `${section}/${other}`).toEqual(full[other])
      expect(s.services, section).toEqual(full.services)
    }
    // No CPU count: the load still reads, without it.
    expect(parseStatus(without('cpus'), DEFAULTS)?.load).toEqual({ one: 0.42, five: 0.35, fifteen: 0.3, cpus: null })
    // An empty services section still lists every watched name, each unknown.
    expect(parseStatus(without('services'), { services: ['sshd'], defaults: false })?.services).toEqual([{ name: 'sshd', state: 'unknown' }])
  })

  it('makes a section null rather than NaN when its numbers do not parse', () => {
    const out = [
      `${M} load`, 'abc 0.2 0.3',
      `${M} cpus`, 'x',
      `${M} uptime`, 'soon',
      `${M} mem`, 'MemTotal: lots kB', 'MemAvailable: 100 kB',
      `${M} disk`, 'Filesystem 1024-blocks Used Available Capacity Mounted on', '/dev/x 10 a 5 50% /',
      `${M} end`
    ].join('\n')
    const s = parseStatus(out, DEFAULTS)
    expect(s).toMatchObject({ complete: true, load: null, uptimeSeconds: null, memory: null, disks: null })
  })

  it('is null when there is no marker at all', () => {
    expect(parseStatus('sh: 1: Syntax error\n', DEFAULTS)).toBeNull()
    expect(parseStatus('', DEFAULTS)).toBeNull()
  })
})

describe('diskLevel', () => {
  it('warns at 80 and alerts at 90', () => {
    expect(DISK_WARN_PERCENT).toBe(80)
    expect(DISK_ALERT_PERCENT).toBe(90)
    expect([79, 80, 89, 90, 100].map(diskLevel)).toEqual(['ok', 'warn', 'warn', 'alert', 'alert'])
  })
})

describe('readStatusServices', () => {
  it('trims, keeps plain unit names in order and dedupes', () => {
    expect(readStatusServices([' nginx ', 'getty@tty1', 'php-fpm.service', 'nginx', 'rh-postgresql96-postgresql'])).toEqual([
      'nginx',
      'getty@tty1',
      'php-fpm.service',
      'rh-postgresql96-postgresql'
    ])
  })

  it('drops anything a shell could read', () => {
    expect(readStatusServices(['nginx; rm -rf /', '$(id)', '`id`', 'a b', '-x', '', '   ', "a'b", 'x'.repeat(64), 42, null, 'ok'])).toEqual(['ok'])
    expect(readStatusServices(['x'.repeat(63)])).toEqual(['x'.repeat(63)])
  })

  it('caps the list and refuses what is not an array', () => {
    const many = Array.from({ length: 30 }, (_, i) => `svc${i}`)
    expect(readStatusServices(many)).toHaveLength(STATUS_SERVICES_MAX)
    expect(STATUS_SERVICES_MAX).toBe(20)
    expect(readStatusServices('nginx')).toEqual([])
    expect(readStatusServices(undefined)).toEqual([])
    expect(readStatusServices({ 0: 'nginx' })).toEqual([])
  })
})

describe('statusCommand', () => {
  it('is one read-only sh -c script with every section and the end marker', () => {
    const cmd = statusCommand(['sshd', 'nginx'])
    expect(cmd.startsWith('sh -c ')).toBe(true)
    expect(cmd).not.toMatch(/\bsudo\b/)
    expect(cmd).not.toMatch(/set -e|\bexit\b/)
    expect(cmd).toContain('LC_ALL=C')
    for (const s of ['load', 'cpus', 'uptime', 'mem', 'disk', 'failed', 'services', 'end']) expect(cmd).toContain(`%s ${s}`)
    expect(cmd).toContain('$T df -P -k -l')
    expect(cmd).toContain('$T systemctl show -p LoadState -p ActiveState -p SubState')
  })

  it('quotes each service name', () => {
    const cmd = statusCommand(['sshd', 'nginx'])
    // The script is itself single-quoted, so each inner quote is written as '\''.
    expect(cmd).toContain(`for u in '\\''sshd'\\'' '\\''nginx'\\''; do`)
  })

  it('silently drops an invalid name passed to it directly', () => {
    const cmd = statusCommand(['sshd', 'nginx; rm -rf /', '$(id)', '-x'])
    expect(cmd).toContain(`for u in '\\''sshd'\\''; do`)
    expect(cmd).not.toContain('rm -rf')
    expect(cmd).not.toContain('$(id)')
  })

  it('leaves the services loop out when no name is left', () => {
    const cmd = statusCommand(['a b'])
    expect(cmd).not.toContain('for u in')
    expect(cmd).toContain('%s services')
  })
})
