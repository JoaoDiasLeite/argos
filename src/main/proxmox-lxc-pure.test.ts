import { execFileSync } from 'child_process'
import { describe, expect, it } from 'vitest'
import { knownListing, rememberListing } from './container-listings'
import { listContainersCommand, parseContainerListing } from './remote-containers-pure'
import { LXC_SCRIPT, PCT, lxcActionCommand, lxcShellCommand, mergeListings, parseLxcListing } from './proxmox-lxc-pure'

const MARK = '@@argos-containers'
const LXC = '@@argos-lxc'

const PCT_LIST = [
  'VMID       Status     Lock         Name                ',
  '101        stopped                 old                 ',
  '102        running                 web                 ',
  '103        stopped    backup       db                  '
].join('\n')

function merged(stdout: string) {
  const main = parseContainerListing(stdout)
  if (main.kind === 'garbled') throw new Error('garbled')
  return mergeListings(main, parseLxcListing(stdout))
}

describe('parseLxcListing', () => {
  it('reads pct list, running first, with the lock when there is one', () => {
    expect(parseLxcListing(`${MARK} none\n${LXC} ok\n${PCT_LIST}\n`)).toEqual({
      kind: 'list',
      sudo: false,
      containers: [
        { id: '102', name: 'web', image: 'LXC 102', status: 'running', running: true, lxc: true },
        { id: '103', name: 'db', image: 'LXC 103', status: 'stopped · backup', running: false, lxc: true },
        { id: '101', name: 'old', image: 'LXC 101', status: 'stopped', running: false, lxc: true }
      ]
    })
  })

  it('skips what is not a row, and takes CRLF', () => {
    const r = parseLxcListing(`${LXC} sudo\r\nperl: warning: Setting locale failed.\r\n7 running x\r\n102  running  web\r\n`)
    expect(r).toMatchObject({ kind: 'list', sudo: true, containers: [{ id: '102' }] })
  })

  it('tells a node with no containers, a refusal and a host without pct apart', () => {
    expect(parseLxcListing(`${LXC} ok\n\n`)).toEqual({ kind: 'list', sudo: false, containers: [] })
    expect(parseLxcListing(`${LXC} failed\nplease run as root\n`)).toEqual({ kind: 'failed', detail: 'please run as root' })
    expect(parseLxcListing(`${MARK} none\n`)).toEqual({ kind: 'none' })
  })
})

describe('both listings together', () => {
  const docker = `${MARK} docker\nabcdef012345|app|nginx|Up 1 hour\n`

  it('keeps docker rows and node rows apart, with a sudo each', () => {
    const m = merged(`${docker}${LXC} sudo\n${PCT_LIST}\n`)
    expect(m).toMatchObject({ runtime: 'docker', sudo: false, lxc: { sudo: true }, failures: [] })
    expect(m.containers.map((c) => c.id)).toEqual(['abcdef012345', '102', '103', '101'])
  })

  it('still lists one when the other refuses', () => {
    expect(merged(`${docker}${LXC} failed\nplease run as root\n`)).toMatchObject({
      runtime: 'docker',
      lxc: null,
      failures: [{ runtime: 'pct', detail: 'please run as root' }]
    })
    expect(merged(`${MARK} failed docker\npermission denied\n${LXC} ok\n${PCT_LIST}\n`)).toMatchObject({
      runtime: null,
      lxc: { sudo: false },
      failures: [{ runtime: 'docker', detail: 'permission denied' }]
    })
  })

  it('is remembered with the two kinds of id apart, and only docker counted as running', () => {
    rememberListing('pve', merged(`${MARK} none\n${LXC} ok\n${PCT_LIST}\n`))
    expect(knownListing('pve')).toMatchObject({ runtime: null, ids: [], running: 0, lxc: { sudo: false, ids: ['102', '103', '101'] } })
    rememberListing('pve', null)
  })
})

describe('the commands', () => {
  it('enters with pct, by its path', () => {
    expect(lxcShellCommand(false, '102')).toBe('/usr/sbin/pct enter 102')
    expect(lxcShellCommand(true, '102')).toBe('sudo /usr/sbin/pct enter 102')
  })

  it('stops and restarts cleanly, never with pct stop', () => {
    expect(lxcActionCommand(true, '102', 'start')).toBe('sudo -n /usr/sbin/pct start 102')
    expect(lxcActionCommand(false, '102', 'stop')).toBe('/usr/sbin/pct shutdown 102 --timeout 60')
    expect(lxcActionCommand(false, '102', 'restart')).toBe('/usr/sbin/pct reboot 102 --timeout 60')
  })

  it('refuses anything that is not a VMID or an action', () => {
    for (const id of ['99', '0102', '102; reboot', 'abcdef012345', '1234567890', 102, ['102'], null]) {
      expect(lxcShellCommand(false, id), String(id)).toBeNull()
      expect(lxcActionCommand(false, id, 'stop'), String(id)).toBeNull()
    }
    expect(lxcActionCommand(false, '102', 'destroy' as never)).toBeNull()
  })
})

// The script itself, in a real sh with pct, docker and sudo stood in for by functions.
describe.skipIf(process.platform === 'win32')('the listing script', () => {
  const run = (stubs: string) => {
    const script = LXC_SCRIPT.join('\n').replaceAll(`[ -x ${PCT} ]`, 'true').replaceAll(PCT, 'pct')
    return execFileSync('sh', ['-c', `${stubs}\n${script}`], { encoding: 'utf8' })
  }

  it('asks plainly, then with sudo, then says why not', () => {
    expect(parseLxcListing(run("pct() { echo '102 running web'; }"))).toMatchObject({ kind: 'list', sudo: false })
    expect(parseLxcListing(run("pct() { return 1; }\nsudo() { echo '102 running web'; }"))).toMatchObject({ kind: 'list', sudo: true })
    expect(parseLxcListing(run('pct() { echo please run as root; return 1; }\nsudo() { return 1; }'))).toEqual({
      kind: 'failed',
      detail: 'please run as root'
    })
  })

  it('is whole: a host with nothing still answers', () => {
    const out = execFileSync('/bin/sh', ['-c', listContainersCommand()], { encoding: 'utf8', env: { PATH: '/nonexistent:/bin' } })
    expect(parseContainerListing(out).kind).not.toBe('garbled')
  })
})
