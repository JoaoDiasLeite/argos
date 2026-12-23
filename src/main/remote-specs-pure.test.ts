import { describe, it, expect } from 'vitest'
import { SPECS_MARK, SPECS_PACKAGES_MAX, isVirtualInterface, parseSpecs, specsCommand } from './remote-specs-pure'
import { SpecsStore } from './remote-specs-store-pure'

const M = (name: string): string => `${SPECS_MARK} ${name}`

const NET_HEAD = ['Inter-|   Receive                                                |  Transmit', ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed']
const net = (iface: string, rx: number, tx: number): string => `${iface.padStart(6)}: ${rx} 100 0 0 0 0 0 0 ${tx} 90 0 0 0 0 0 0`

/** A recent server (Rocky 9 shapes). */
const MODERN = [
  'Welcome to web01',
  M('system'),
  'NAME="Rocky Linux"',
  'VERSION_ID="9.4"',
  'PRETTY_NAME="Rocky Linux 9.4 (Blue Onyx)"',
  'kernel 5.14.0-427.el9.x86_64',
  'arch x86_64',
  'host web01.example.internal',
  'tz WET',
  'virt kvm',
  'model name\t: Intel(R) Xeon(R) Gold 6248 CPU @ 2.50GHz',
  'cpus 8',
  M('sample1'),
  '3564000.10 28000000.00',
  'cpu  1000 0 500 8000 500 0 0 0 0 0',
  ...NET_HEAD,
  net('lo', 500, 500),
  net('eth0', 1_000_000, 2_000_000),
  net('veth12ab', 10, 10),
  net('ens4', 9000, 100),
  M('sample2'),
  '3564001.10 28000008.00',
  'cpu  1100 0 550 8300 550 0 0 0 0 0',
  ...NET_HEAD,
  net('lo', 900, 900),
  net('eth0', 1_300_000, 2_050_000),
  net('veth12ab', 999, 999),
  net('ens4', 8000, 100),
  M('blocks'),
  'dev sda|209715200|0|QEMU HARDDISK   ',
  'dev sdb|1677721600|1|',
  'dev nvme0n1|1000215216||Samsung SSD 980',
  'dev sdc|0|0|',
  M('fstype'),
  'Filesystem     Type 1024-blocks     Used Available Capacity Mounted on',
  '/dev/sda2      xfs     62914560 36490445  26424115      58% /',
  '/dev/sdb1      ext4   838860800 704643072 134217728      84% /data',
  '/dev/sda1      xfs      1038336   384184    654152      37% /boot',
  M('inodes'),
  'Filesystem       Inodes  IUsed    IFree IUse% Mounted on',
  '/dev/sda2      31457280 412000 31045280    2% /',
  '/dev/sdb1      52428800 9000000 43428800   18% /data',
  '/dev/sda1             -      -        -     - /boot',
  M('addr'),
  '1: lo    inet 127.0.0.1/8 scope host lo\\       valid_lft forever preferred_lft forever',
  '2: eth0    inet 10.0.12.21/24 brd 10.0.12.255 scope global noprefixroute eth0\\       valid_lft forever preferred_lft forever',
  '2: eth0    inet6 fe80::5054:ff:fe12:3456/64 scope link \\       valid_lft forever preferred_lft forever',
  '2: eth0    inet6 2001:db8::21/64 scope global \\       valid_lft forever preferred_lft forever',
  '5: docker0    inet 172.17.0.1/16 brd 172.17.255.255 scope global docker0\\       valid_lft forever preferred_lft forever',
  M('route'),
  'default via 10.0.12.1 dev eth0 proto static metric 100',
  M('dns'),
  'nameserver 10.0.0.53',
  'nameserver 10.0.0.54',
  'nameserver 10.0.0.53',
  M('ports'),
  'Netid State  Recv-Q Send-Q Local Address:Port  Peer Address:Port Process',
  'udp   UNCONN 0      0          127.0.0.1:323        0.0.0.0:*',
  'tcp   LISTEN 0      128          0.0.0.0:22         0.0.0.0:*',
  'tcp   LISTEN 0      511          0.0.0.0:443        0.0.0.0:*',
  'tcp   LISTEN 0      244        127.0.0.1:5432       0.0.0.0:*',
  'tcp   LISTEN 0      128             [::]:22            [::]:*',
  'tcp   LISTEN 0      128          0.0.0.0:22         0.0.0.0:*',
  M('packages'),
  'manager rpm',
  'count 5',
  'bash\t5.1.8-9.el9',
  'golang\t1.21.0^20230801-1.el9',
  'nginx\t1:1.20.1-16.el9',
  'openssl\t1:3.0.7-27.el9',
  'bad name\t1.0',
  M('end')
].join('\n')

/** An old server (CentOS 7 shapes), with tools missing and one section cut. */
const OLD = [
  M('system'),
  'NAME="CentOS Linux"',
  'VERSION_ID="7"',
  'kernel 3.10.0-1160.el7.x86_64',
  'arch x86_64',
  'host legacy01',
  'tz ',
  'cpus 2',
  M('sample1'),
  '100.00 150.00',
  'cpu  900 0 100 9000 0 0 0',
  net('eth0', 5000, 7000),
  M('sample2'),
  '100.00 150.00',
  'cpu  900 0 100 9000 0 0 0',
  net('eth0', 5000, 7000),
  M('blocks'),
  M('fstype'),
  M('inodes'),
  M('addr'),
  M('route'),
  M('dns'),
  M('ports'),
  'State      Recv-Q Send-Q Local Address:Port               Peer Address:Port',
  M('packages'),
  'manager dpkg',
  'count 0'
].join('\n')

describe('specsCommand', () => {
  const cmd = specsCommand()

  it('is one fixed sh -c script, the same every time', () => {
    expect(cmd.startsWith("sh -c '")).toBe(true)
    expect(specsCommand()).toBe(cmd)
    expect(cmd).toContain(`head -n ${SPECS_PACKAGES_MAX}`)
    // Debian keeps removed packages in its database: only the installed ones are listed.
    expect(cmd).toContain("${Status}")
    expect(cmd).toContain('ok installed')
  })

  it('never asks for more rights, and reads no process, environment or boot line', () => {
    for (const word of ['sudo', 'su -', 'doas', 'pkexec']) expect(cmd, word).not.toContain(word)
    for (const source of ['/proc/cmdline', '/environ', 'cmdline', 'ps ', 'pgrep', 'printenv', ' env', '/etc/shadow', '/etc/passwd', 'history']) {
      expect(cmd, source).not.toContain(source)
    }
    // Listening sockets without the owning process: -p would need root for other accounts.
    expect(cmd).toMatch(/ss -ltun\b/)
    expect(cmd).not.toMatch(/ss -\w*p/)
  })

  it('writes nothing on the server and changes nothing', () => {
    for (const verb of [' rm ', ' mv ', ' cp ', 'tee ', 'chmod', 'chown', 'systemctl', 'kill', 'yum ', 'dnf ', 'apt', ' > /', '>> ']) {
      expect(cmd, verb).not.toContain(verb)
    }
    // The only redirections are to /dev/null.
    for (const m of cmd.matchAll(/>\s*([^\s)";]+)/g)) expect(['/dev/null', '&1'], m[0]).toContain(m[1])
  })
})

describe('parseSpecs', () => {
  it('starts its answer on a line of its own', () => {
    expect(specsCommand().startsWith("sh -c 'echo\n")).toBe(true)
  })

  it('is null for an answer that is not this script\'s', () => {
    expect(parseSpecs('')).toBeNull()
    expect(parseSpecs('bash: sh: command not found')).toBeNull()
  })

  it('reads a recent server, a banner before the first marker included', () => {
    const s = parseSpecs(MODERN)!
    expect(s.complete).toBe(true)
    expect(s.system).toEqual({
      os: 'Rocky Linux 9.4 (Blue Onyx)',
      kernel: '5.14.0-427.el9.x86_64',
      arch: 'x86_64',
      hostname: 'web01.example.internal',
      virtualization: 'kvm',
      timezone: 'WET',
      cpuModel: 'Intel(R) Xeon(R) Gold 6248 CPU @ 2.50GHz',
      cpus: 8
    })
    // busy 1500 -> 1650 of total 10000 -> 10500: 150 of 500.
    expect(s.cpuPercent).toBeCloseTo(30, 5)
    expect(s.dns).toEqual(['10.0.0.53', '10.0.0.54'])
    expect(s.gateway).toBe('10.0.12.1 (eth0)')
  })

  it('gives rates for the real interfaces only, and none where a counter went backwards', () => {
    const s = parseSpecs(MODERN)!
    // lo and veth are left out; ens4's receive counter fell, so it has no rate.
    expect(s.net).toEqual([{ iface: 'eth0', rxBps: 300_000, txBps: 50_000 }])
    for (const r of s.net!) {
      expect(r.rxBps).toBeGreaterThanOrEqual(0)
      expect(r.txBps).toBeGreaterThanOrEqual(0)
    }
    for (const name of ['lo', 'veth0', 'docker0', 'br-12ab', 'virbr0', 'cni0', 'flannel.1', 'cali123']) expect(isVirtualInterface(name), name).toBe(true)
    for (const name of ['eth0', 'ens192', 'enp3s0', 'bond0', 'wg0', 'tun0']) expect(isVirtualInterface(name), name).toBe(false)
  })

  it('reads block devices, filesystems with their inodes, addresses and ports', () => {
    const s = parseSpecs(MODERN)!
    expect(s.blocks).toEqual([
      { name: 'sda', sizeBytes: 209715200 * 512, rotational: false, model: 'QEMU HARDDISK' },
      { name: 'sdb', sizeBytes: 1677721600 * 512, rotational: true, model: null },
      { name: 'nvme0n1', sizeBytes: 1000215216 * 512, rotational: null, model: 'Samsung SSD 980' }
    ])
    expect(s.mounts).toEqual([
      { filesystem: '/dev/sda2', type: 'xfs', mount: '/', inodesPercent: 2 },
      { filesystem: '/dev/sda1', type: 'xfs', mount: '/boot', inodesPercent: null },
      { filesystem: '/dev/sdb1', type: 'ext4', mount: '/data', inodesPercent: 18 }
    ])
    // No loopback, no link-local, no container bridge.
    expect(s.addresses).toEqual([
      { iface: 'eth0', family: 'inet', address: '10.0.12.21/24' },
      { iface: 'eth0', family: 'inet6', address: '2001:db8::21/64' }
    ])
    // Sorted by port, the repeated line once.
    expect(s.ports).toEqual([
      { proto: 'tcp', address: '0.0.0.0', port: 22 },
      { proto: 'tcp', address: '[::]', port: 22 },
      { proto: 'udp', address: '127.0.0.1', port: 323 },
      { proto: 'tcp', address: '0.0.0.0', port: 443 },
      { proto: 'tcp', address: '127.0.0.1', port: 5432 }
    ])
  })

  it('lists packages with the real count, and says when the list stops short', () => {
    const s = parseSpecs(MODERN)!
    expect(s.packages).toEqual({
      manager: 'rpm',
      count: 5,
      list: [
        { name: 'bash', version: '5.1.8-9.el9' },
        { name: 'golang', version: '1.21.0^20230801-1.el9' },
        { name: 'nginx', version: '1:1.20.1-16.el9' },
        { name: 'openssl', version: '1:3.0.7-27.el9' }
      ],
      // One row was left out for its name; nothing was cut by the cap.
      truncated: false
    })
  })

  it('reads an old server section by section: what is missing is null, never zero', () => {
    const s = parseSpecs(OLD)!
    expect(s.complete).toBe(false)
    expect(s.system).toMatchObject({ os: 'CentOS Linux 7', kernel: '3.10.0-1160.el7.x86_64', hostname: 'legacy01', timezone: null, virtualization: null, cpuModel: null, cpus: 2 })
    // The two samples are the same instant: no CPU figure and no rate, rather than 0.
    expect(s.cpuPercent).toBeNull()
    expect(s.net).toBeNull()
    expect(s.blocks).toBeNull()
    expect(s.mounts).toBeNull()
    expect(s.addresses).toBeNull()
    expect(s.gateway).toBeNull()
    expect(s.dns).toBeNull()
    // No header line of ss: the listing did not run, which is not "nothing listens".
    expect(s.ports).toBeNull()
    expect(s.packages).toBeNull()
  })

  it('reads "nothing listens" as an empty list when ss did answer', () => {
    const s = parseSpecs([M('ports'), 'Netid State Recv-Q Send-Q Local Address:Port Peer Address:Port', M('end')].join('\n'))!
    expect(s.ports).toEqual([])
  })

  it('keeps text from the server plain and short', () => {
    const s = parseSpecs([M('system'), `host we\u001b[31mb01${'x'.repeat(400)}`, `kernel \u0007`, M('end')].join('\n'))!
    expect(s.system.hostname).not.toMatch(/[\u0000-\u001f]/)
    expect(s.system.hostname!.length).toBeLessThanOrEqual(120)
    expect(s.system.kernel).toBeNull()
  })

  it('caps a huge listing', () => {
    const many = Array.from({ length: SPECS_PACKAGES_MAX + 50 }, (_, i) => `pkg${i}\t1.0`)
    const s = parseSpecs([M('packages'), 'manager dpkg', `count ${many.length}`, ...many, M('end')].join('\n'))!
    expect(s.packages!.list).toHaveLength(SPECS_PACKAGES_MAX)
    expect(s.packages!.count).toBe(many.length)
    expect(s.packages!.truncated).toBe(true)
  })
})

describe('SpecsStore', () => {
  it('keeps one reading per server, replaced each time', () => {
    const store = new SpecsStore<string>()
    expect(store.get('web01')).toBeUndefined()
    store.keep('web01', 'first', 1)
    store.keep('db02', 'other', 2)
    store.keep('web01', 'second', 3)
    expect(store.get('web01')).toEqual({ value: 'second', readAt: 3 })
    store.forget('web01')
    expect(store.get('web01')).toBeUndefined()
    expect(store.get('db02')).toEqual({ value: 'other', readAt: 2 })
  })

  it('shares one reading between two callers at once, per server', async () => {
    const store = new SpecsStore<string>()
    let runs = 0
    let release: (v: string) => void = () => {}
    const job = (): Promise<string> => {
      runs++
      return new Promise<string>((r) => (release = r))
    }
    const a = store.read('web01', job)
    const b = store.read('web01', job)
    const other = store.read('db02', async () => 'db')
    expect(runs).toBe(1)
    release('done')
    expect(await a).toBe('done')
    expect(await b).toBe('done')
    expect(await other).toBe('db')
    // Once it is over, the next request reads again.
    const c = store.read('web01', async () => 'again')
    expect(await c).toBe('again')
  })

  it('drops a reading that lands after its server was forgotten', async () => {
    const store = new SpecsStore<string>()
    const epoch = store.epoch('web01')
    let release: (v: string) => void = () => {}
    const under = store.read('web01', () => new Promise<string>((r) => (release = r)))
    // The server's address changed while the reading ran.
    store.forget('web01')
    // A request made now reads the server as it is, instead of joining the old one.
    expect(await store.read('web01', async () => 'new machine')).toBe('new machine')
    release('old machine')
    await under
    expect(store.keep('web01', 'old machine', 1, epoch)).toBeNull()
    expect(store.get('web01')).toBeUndefined()
    // A reading started after the forget is kept.
    expect(store.keep('web01', 'new machine', 2, store.epoch('web01'))).toEqual({ value: 'new machine', readAt: 2 })
    expect(store.get('web01')).toEqual({ value: 'new machine', readAt: 2 })
    // Another server is not touched by it.
    expect(store.keep('db02', 'db', 3, store.epoch('db02'))).not.toBeNull()
  })

  it('reads again after a reading that failed', async () => {
    const store = new SpecsStore<string>()
    await expect(store.read('web01', async () => Promise.reject(new Error('dropped')))).rejects.toThrow('dropped')
    expect(await store.read('web01', async () => 'ok')).toBe('ok')
  })
})
