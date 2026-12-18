import { describe, it, expect } from 'vitest'
import { ACTIVITY_MARK, ACTIVITY_ROWS_MAX, BOOT_GRACE_SECONDS, activityCommand, parseActivity } from './remote-activity-pure'

const M = (name: string): string => `${ACTIVITY_MARK} ${name}`

// The server's now: 2026-12-16 15:02:00 UTC, in a zone one hour east of it.
const NOW = Date.UTC(2026, 11, 16, 15, 2, 0)
const NOW_S = NOW / 1000
const UPTIME_S = 86400 * 10
const BOOT = NOW - UPTIME_S * 1000
const CLOCK = [M('clock'), `now ${NOW_S} +0100`, `${UPTIME_S}.00 6000000.00`, 'memtotal 8000000']

const sar = (when: string, rest: string): string => `web01;600;${when} UTC;${rest}`

const unit = (id: string, state: string, startedS: number, stoppedS: number, restarts?: number): string[] => [
  `Id=${id}`,
  `ActiveState=${state}`,
  `ActiveEnterTimestampMonotonic=${Math.round(startedS * 1e6)}`,
  `InactiveEnterTimestampMonotonic=${Math.round(stoppedS * 1e6)}`,
  ...(restarts === undefined ? [] : [`NRestarts=${restarts}`]),
  ''
]

/** A recent server with sysstat, two days of files. */
const MODERN = [
  'Welcome to web01',
  ...CLOCK,
  M('sysstat'),
  'state ok',
  'days 28',
  // Yesterday.
  M('sar-cpu'),
  '# hostname;interval;timestamp;CPU;%user;%nice;%system;%iowait;%steal;%idle',
  sar('2026-12-15 23:40:01', '-1;10.00;0.00;5.00;1.00;0.00;84.00'),
  sar('2026-12-15 23:50:01', '-1;20.00;0.00;5.00;0.00;0.00;75.00'),
  M('sar-mem'),
  '# hostname;interval;timestamp;kbmemfree;kbavail;kbmemused;%memused;kbbuffers;kbcached;kbcommit;%commit;kbactive;kbinact;kbdirty',
  sar('2026-12-15 23:50:01', '500000;6000000;1500000;18.75;1000;5000000;1;1;1;1;1'),
  M('sar-load'),
  '# hostname;interval;timestamp;runq-sz;plist-sz;ldavg-1;ldavg-5;ldavg-15;blocked',
  sar('2026-12-15 23:50:01', '1;300;0.42;0.40;0.38;0'),
  M('sar-io'),
  '# hostname;interval;timestamp;tps;rtps;wtps;dtps;bread/s;bwrtn/s;bdscd/s',
  sar('2026-12-15 23:50:01', '12.00;2.00;10.00;0.00;100.00;2000.00;0.00'),
  M('sar-net'),
  '2026-12-15 23:50:01 UTC;10.5;2',
  // Today: the same sections again.
  M('sar-cpu'),
  '# hostname;interval;timestamp;CPU;%user;%nice;%system;%iowait;%steal;%idle',
  sar('2026-12-16 00:00:01', '-1;1.00;0.00;1.00;0.00;0.00;98.00'),
  'web01;-1;2026-12-16 03:00:00 UTC;LINUX-RESTART\t(8 CPU)',
  sar('2026-12-16 14:50:01', '-1;60.00;0.00;10.00;5.00;0.00;25.04'),
  M('sar-mem'),
  '# hostname;interval;timestamp;kbmemfree;kbavail;kbmemused;%memused;kbbuffers;kbcached;kbcommit;%commit;kbactive;kbinact;kbdirty',
  sar('2026-12-16 14:50:01', '500000;2000000;1500000;18.75;1000;5000000;1;1;1;1;1'),
  M('sar-load'),
  '# hostname;interval;timestamp;runq-sz;plist-sz;ldavg-1;ldavg-5;ldavg-15;blocked',
  sar('2026-12-16 14:50:01', '4;310;3.10;2.00;1.00;0'),
  M('sar-io'),
  '# hostname;interval;timestamp;tps;rtps;wtps;dtps;bread/s;bwrtn/s;bdscd/s',
  sar('2026-12-16 14:50:01', '12.00;2.00;10.00;0.00;0.00;8.00;0.00'),
  M('sar-net'),
  '2026-12-16 14:50:01 UTC;100;50',
  M('boots'),
  'reboot   system boot  5.14.0-427.el9.x Sun Dec  6 16:02:00 2026   still running',
  'shutdown system down  5.14.0-427.el9.x Sun Dec  6 16:00:30 2026 - Sun Dec  6 16:02:00 2026  (00:01)',
  'reboot   system boot  5.14.0-362.el9.x Thu Nov  5 09:02:11 2026 - Sun Dec  6 16:00:30 2026 (31+06:58)',
  '',
  'wtmp begins Thu Nov  5 09:02:11 2026',
  M('packages'),
  'manager rpm',
  `${NOW_S - 3600}\tnginx\t1.20.1-20.el9`,
  `${NOW_S - 3600}\topenssl\t1:3.0.7-28.el9`,
  `${NOW_S - 86400 * 30}\tgolang\t1.21.0^20230801-1.el9`,
  `${NOW_S - 86400 * 40}\tbad name;rm\t1.0`,
  M('services'),
  ...unit('sshd.service', 'active', 12, 0, 0),
  ...unit('crond.service', 'active', 14, 0, 0),
  ...unit('nginx.service', 'active', UPTIME_S - 3600, UPTIME_S - 3601, 0),
  ...unit('worker.service', 'active', UPTIME_S - 60, UPTIME_S - 61, 7),
  ...unit('backup.service', 'failed', 5000, UPTIME_S - 7200, 0),
  ...unit('report.service', 'inactive', 9000, 9100, 0),
  ...unit('dracut-shutdown.service', 'inactive', 3, 4, 0),
  ...unit('never.service', 'inactive', 0, 0, 0),
  ...unit('boot.mount', 'active', 2, 0),
  M('end')
].join('\n')

describe('activityCommand', () => {
  const cmd = activityCommand()

  it('is one fixed command with nothing of the caller in it', () => {
    expect(activityCommand()).toBe(cmd)
    expect(activityCommand.length).toBe(0)
    expect(cmd.startsWith("sh -c '")).toBe(true)
  })

  it('never asks for more rights, and reads no journal, process or environment', () => {
    for (const word of ['sudo', 'su -', 'doas', 'pkexec']) expect(cmd, word).not.toContain(word)
    for (const source of ['journalctl', '/var/log/messages', '/var/log/secure', 'auth.log', 'dmesg', '/environ', 'cmdline', 'ps ', 'printenv', 'history', '/etc/shadow']) {
      expect(cmd, source).not.toContain(source)
    }
  })

  it('writes nothing on the server and changes nothing', () => {
    // No redirection to a file: only to /dev/null, and 2>&1.
    const redirects = cmd.match(/>+\s*[^\s&|;)]+/g) ?? []
    for (const r of redirects) expect(r.replace(/\s+/g, ''), r).toMatch(/^>(\/dev\/null|=)/)
    for (const word of [' rm ', 'mv ', 'tee ', 'systemctl start', 'systemctl stop', 'systemctl restart', 'sa1', 'sa2', 'sadc', 'dnf ', 'yum ', 'apt']) {
      expect(cmd, word).not.toContain(word)
    }
  })

  it('reads two days of what sysstat kept, a figure at a time, and bounds each', () => {
    for (const flag of ['-- -u', '-- -r', '-- -q', '-- -b', '-- -n DEV']) expect(cmd, flag).toContain(`sadf -d "$1" ${flag}`)
    expect(cmd).toContain('for W in yesterday today')
    expect(cmd).toContain('T="timeout 3"')
    expect(cmd).toContain('TP="timeout 15"')
    // A restart marker carries no rates: the sum takes numbers only.
    expect(cmd).toContain('$r ~ /^[0-9.]+$/ && $x ~ /^[0-9.]+$/')
    expect(cmd).toContain(`head -n ${ACTIVITY_ROWS_MAX}`)
    expect(cmd).toContain(`tail -n ${ACTIVITY_ROWS_MAX}`)
  })
})

describe('parseActivity', () => {
  it('is null for output that is not the script’s, or without the clock', () => {
    expect(parseActivity('')).toBeNull()
    expect(parseActivity('bash: sh: command not found')).toBeNull()
    expect(parseActivity([M('sysstat'), 'state ok', M('end')].join('\n'))).toBeNull()
  })

  it('starts its answer on a line of its own', () => {
    expect(activityCommand().startsWith("sh -c 'echo\n")).toBe(true)
  })

  it('skips what the shell wrote before the first marker', () => {
    const noisy = ['\x1b[?2004l\x1b[32mweb01\x1b[0m', 'Kernel: 5.14.0-1.el9.x86_64', '', MODERN].join('\r\n')
    expect(parseActivity(noisy)).toEqual(parseActivity(MODERN))
    expect(parseActivity(noisy)).not.toBeNull()
  })

  it('reads the series of both days in order, in UTC', () => {
    const a = parseActivity(MODERN)!
    expect(a.complete).toBe(true)
    expect(a.sysstat).toBe('ok')
    expect(a.daysKept).toBe(28)
    expect(a.series.cpu).toEqual([
      [Date.UTC(2026, 11, 15, 23, 40, 1), 16],
      [Date.UTC(2026, 11, 15, 23, 50, 1), 25],
      [Date.UTC(2026, 11, 16, 0, 0, 1), 2],
      // The restart marker between them is not a sample.
      [Date.UTC(2026, 11, 16, 14, 50, 1), 75]
    ])
    expect(a.series.load).toEqual([
      [Date.UTC(2026, 11, 15, 23, 50, 1), 0.42],
      [Date.UTC(2026, 11, 16, 14, 50, 1), 3.1]
    ])
  })

  it('counts memory the kernel can give back as free', () => {
    const a = parseActivity(MODERN)!
    // 8 000 000 kB in all; 6 000 000 then 2 000 000 available.
    expect(a.series.memory!.map((p) => p[1])).toEqual([25, 75])
  })

  it('reads memory from an older sysstat, which has no "available" column', () => {
    const old = [
      ...CLOCK,
      M('sysstat'),
      'state ok',
      M('sar-mem'),
      '# hostname;interval;timestamp;kbmemfree;kbmemused;%memused;kbbuffers;kbcached;kbcommit;%commit',
      sar('2026-12-16 14:50:01', '1000000;7000000;87.50;500000;4500000;1;1'),
      M('end')
    ].join('\n')
    // 7 000 000 used, of which 5 000 000 is buffers and cache: 2 000 000 of 8 000 000.
    expect(parseActivity(old)!.series.memory).toEqual([[Date.UTC(2026, 11, 16, 14, 50, 1), 25]])
  })

  it('gives disk and network in bytes a second', () => {
    const a = parseActivity(MODERN)!
    expect(a.series.diskRead!.map((p) => p[1])).toEqual([51200, 0])
    expect(a.series.diskWrite!.map((p) => p[1])).toEqual([1024000, 4096])
    expect(a.series.netRx!.map((p) => p[1])).toEqual([10752, 102400])
    expect(a.series.netTx!.map((p) => p[1])).toEqual([2048, 51200])
  })

  it('drops samples outside the last two days: a file of the same name from another month', () => {
    const stale = [
      ...CLOCK,
      M('sysstat'),
      'state ok',
      'days 3',
      M('sar-cpu'),
      '# hostname;interval;timestamp;CPU;%user;%nice;%system;%iowait;%steal;%idle',
      sar('2026-11-15 12:00:01', '-1;1;0;1;0;0;50.00'),
      sar('2026-12-20 12:00:01', '-1;1;0;1;0;0;50.00'),
      M('sar-net'),
      '2026-11-15 12:00:01 UTC;1;1',
      M('end')
    ].join('\n')
    const a = parseActivity(stale)!
    expect(a.series.cpu).toBeNull()
    expect(a.series.netRx).toBeNull()
    // A file was there and gave nothing of these two days: that is not known to be "nothing recorded".
    expect(a.sysstat).toBe('unread')
  })

  it('says when the server has no sysstat, or one that keeps nothing', () => {
    const none = parseActivity([...CLOCK, M('sysstat'), 'state none', M('end')].join('\n'))!
    expect(none.sysstat).toBe('none')
    expect(none.daysKept).toBeNull()
    expect(Object.values(none.series).every((s) => s === null)).toBe(true)
    expect(parseActivity([...CLOCK, M('sysstat'), 'state empty', M('end')].join('\n'))!.sysstat).toBe('empty')
    // The folder is there with no file for today or yesterday.
    expect(parseActivity([...CLOCK, M('sysstat'), 'state ok', 'days 0', M('sar-files'), 'found 0 unreadable 0', M('end')].join('\n'))!.sysstat).toBe('empty')
  })

  it('says the figures were not read, rather than that there are none, when it cannot tell', () => {
    // The reading was cut before sysstat was looked at.
    expect(parseActivity([...CLOCK].join('\n'))!.sysstat).toBe('unread')
    // The day files are there and this account may not open them.
    expect(parseActivity([...CLOCK, M('sysstat'), 'state ok', 'days 28', M('sar-files'), 'found 0 unreadable 2', M('end')].join('\n'))!.sysstat).toBe('unread')
    // They opened and the tool gave nothing (cut by its limit, or a format it does not read).
    expect(parseActivity([...CLOCK, M('sysstat'), 'state ok', 'days 28', M('sar-cpu'), M('sar-files'), 'found 2 unreadable 0', M('end')].join('\n'))!.sysstat).toBe('unread')
    // Cut in the middle of the days: no count of files came.
    expect(parseActivity([...CLOCK, M('sysstat'), 'state ok', 'days 28', M('sar-cpu')].join('\n'))!.sysstat).toBe('unread')
  })

  it('shows packages as not read when an rpm database listed nothing', () => {
    expect(parseActivity([...CLOCK, M('packages'), 'manager rpm', M('end')].join('\n'))!.packages).toBeNull()
    // A dpkg log with no change in it is a real "none".
    expect(parseActivity([...CLOCK, M('packages'), 'manager dpkg', M('end')].join('\n'))!.packages).toEqual({ manager: 'dpkg', changes: [] })
  })

  it('ignores rows that are not numbers', () => {
    const odd = [
      ...CLOCK,
      M('sysstat'),
      'state ok',
      M('sar-cpu'),
      sar('2026-12-16 14:00:01', '-1;1;0;1;0;0;50.00'),
      '# hostname;interval;timestamp;CPU;%user;%nice;%system;%iowait;%steal;%idle',
      sar('2026-12-16 14:10:01', '-1;1;0;1;0;0;$(reboot)'),
      sar('2026-12-16 14:20:01', '0;1;0;1;0;0;10.00'),
      sar('not a time', '-1;1;0;1;0;0;10.00'),
      sar('2026-12-16 14:30:01', '-1;1;0;1;0;0;140.00'),
      M('end')
    ].join('\n')
    // Before the header nothing is read; one CPU alone is not the whole; idle over 100 is held at 0.
    expect(parseActivity(odd)!.series.cpu).toEqual([[Date.UTC(2026, 11, 16, 14, 30, 1), 0]])
  })

  it('reads boots and shutdowns, newest first, in the server’s zone', () => {
    const a = parseActivity(MODERN)!
    expect(a.boots).toEqual([
      // 16:02 at +01:00 is 15:02 UTC.
      { kind: 'boot', at: Date.UTC(2026, 11, 6, 15, 2, 0), kernel: '5.14.0-427.el9.x' },
      { kind: 'shutdown', at: Date.UTC(2026, 11, 6, 15, 0, 30), kernel: null },
      { kind: 'boot', at: Date.UTC(2026, 10, 5, 8, 2, 11), kernel: '5.14.0-362.el9.x' }
    ])
  })

  it('tells boots that were not read from a server that never recorded one', () => {
    expect(parseActivity([...CLOCK, M('boots'), M('end')].join('\n'))!.boots).toBeNull()
    expect(parseActivity([...CLOCK, M('end')].join('\n'))!.boots).toBeNull()
    expect(parseActivity([...CLOCK, M('boots'), '', 'wtmp begins Thu Nov  5 09:02:11 2026', M('end')].join('\n'))!.boots).toEqual([])
  })

  it('lists the latest package installs of an rpm server, leaving out odd rows', () => {
    const a = parseActivity(MODERN)!
    expect(a.packages).toEqual({
      manager: 'rpm',
      changes: [
        { at: NOW - 3600_000, action: 'installed', name: 'nginx', version: '1.20.1-20.el9' },
        { at: NOW - 3600_000, action: 'installed', name: 'openssl', version: '1:3.0.7-28.el9' },
        { at: NOW - 86400_000 * 30, action: 'installed', name: 'golang', version: '1.21.0^20230801-1.el9' }
      ]
    })
  })

  it('reads installs, upgrades and removals from a dpkg log', () => {
    const deb = [
      ...CLOCK,
      M('packages'),
      'manager dpkg',
      '2026-12-10 03:12:44 upgrade nginx:amd64 1.18.0-1 1.18.0-2',
      '2026-12-11 04:00:00 install jq:amd64 <none> 1.6-2',
      '2026-12-12 05:00:00 remove telnet:amd64 0.17-44 <none>',
      '2026-12-12 05:00:01 status installed man-db:amd64 2.10.2-1',
      M('end')
    ].join('\n')
    expect(parseActivity(deb)!.packages).toEqual({
      manager: 'dpkg',
      changes: [
        { at: Date.UTC(2026, 11, 12, 4, 0, 0), action: 'remove', name: 'telnet', version: '0.17-44' },
        { at: Date.UTC(2026, 11, 11, 3, 0, 0), action: 'install', name: 'jq', version: '1.6-2' },
        { at: Date.UTC(2026, 11, 10, 2, 12, 44), action: 'upgrade', name: 'nginx', version: '1.18.0-2' }
      ]
    })
    expect(parseActivity([...CLOCK, M('packages'), M('end')].join('\n'))!.packages).toBeNull()
  })

  it('lists what services did since the boot, and counts the ones that started with it', () => {
    const a = parseActivity(MODERN)!
    expect(a.services).toEqual({
      withBoot: 2,
      changes: [
        { name: 'worker', kind: 'started', at: BOOT + (UPTIME_S - 60) * 1000, restarts: 7 },
        { name: 'nginx', kind: 'started', at: BOOT + (UPTIME_S - 3600) * 1000, restarts: 0 },
        { name: 'backup', kind: 'failed', at: BOOT + (UPTIME_S - 7200) * 1000, restarts: 0 },
        { name: 'report', kind: 'stopped', at: BOOT + 9100 * 1000, restarts: 0 }
      ]
    })
    expect(BOOT_GRACE_SECONDS).toBeGreaterThan(14)
  })

  it('shows services as not read when the service manager did not answer', () => {
    expect(parseActivity([...CLOCK, M('services'), M('end')].join('\n'))!.services).toBeNull()
    // Without the uptime there is no boot to count from.
    const noUptime = [M('clock'), `now ${NOW_S} +0000`, M('services'), ...unit('nginx.service', 'active', 500, 0), M('end')].join('\n')
    expect(parseActivity(noUptime)!.services).toBeNull()
  })

  it('reads an older service manager, which gives no restart count', () => {
    const old = [...CLOCK, M('services'), ...unit('nginx.service', 'active', 5000, 0), M('end')].join('\n')
    expect(parseActivity(old)!.services!.changes).toEqual([{ name: 'nginx', kind: 'started', at: BOOT + 5000_000, restarts: null }])
  })

  it('caps each list, and marks a reading that was cut short', () => {
    const many = [
      ...CLOCK,
      M('packages'),
      'manager rpm',
      ...Array.from({ length: 90 }, (_, i) => `${NOW_S - i * 60}\tpkg${i}\t1.0-1`),
      M('services'),
      ...Array.from({ length: 90 }, (_, i) => unit(`svc${i}.service`, 'active', 1000 + i, 0)).flat()
    ].join('\n')
    const a = parseActivity(many)!
    expect(a.complete).toBe(false)
    expect(a.packages!.changes).toHaveLength(ACTIVITY_ROWS_MAX)
    expect(a.packages!.changes[0].name).toBe('pkg0')
    expect(a.services!.changes).toHaveLength(ACTIVITY_ROWS_MAX)
  })

  it('strips control characters from text it shows', () => {
    const esc = [...CLOCK, M('boots'), 'reboot   system boot  5.14\u001b[31m Sun Dec  6 16:02:00 2026   still running', M('end')].join('\n')
    const boots = parseActivity(esc)!.boots!
    expect(boots).toHaveLength(1)
    expect(boots[0].kernel).not.toMatch(/\u001b/)
  })
})
