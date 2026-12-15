import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The ssh chat terminal with a pty that is a plain object: what the tests feed it is all it
// ever prints, and what reaches `write` is all that was typed. No ssh runs.
const fake = vi.hoisted(() => {
  const state = {
    written: [] as string[],
    emit: (_d: string) => {},
    labs: false,
    host: {
      id: 'h1',
      host: 'web01.example.test',
      port: 22,
      username: 'ana',
      authType: 'key',
      privateKeyPath: '/keys/id_ed25519',
      passphrase: undefined as string | undefined
    }
  }
  return state
})

vi.mock('electron', () => ({
  app: { getPath: () => process.cwd(), getVersion: () => '0.0.0', isPackaged: false, getLocale: () => 'en' },
  safeStorage: { isEncryptionAvailable: () => false },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => {}, on: () => {} }
}))
vi.mock('node-pty', () => ({
  spawn: () => ({
    pid: 1,
    onData: (cb: (d: string) => void) => {
      fake.emit = cb
      return { dispose: () => {} }
    },
    onExit: () => ({ dispose: () => {} }),
    write: (d: string) => {
      fake.written.push(d)
    },
    resize: () => {},
    kill: () => {}
  })
}))
vi.mock('./ssh', () => ({
  getSshTerminalCommand: async () => ({ shell: 'ssh', args: ['-t', 'ana@web01.example.test'] }),
  getJumpFor: () => ({ ok: true })
}))
vi.mock('./sftp', () => ({ getHostWithSessionSecrets: () => fake.host }))
vi.mock('./labs', () => ({ isLabsOn: () => fake.labs }))

import { createTerminal, killTerminal, startCliInTerminal, writeTerminal } from './terminal'
import { LAUNCH_LAST_RESORT_MS, LAUNCH_QUIET_MS, LAUNCH_SHELL_QUIET_MS, LOGIN_WINDOW_MS } from './secret-prompt-pure'

const ASK = "Enter passphrase for key '/keys/id_ed25519': "
let n = 0
let id = ''

async function open(): Promise<void> {
  id = `ssh-launch-${++n}`
  fake.written = []
  const res = await createTerminal(id, { remoteHostId: 'h1', cols: 80, rows: 24 } as never, () => {}, () => {}, () => {}, () => {})
  expect(res.ok).toBe(true)
  expect(res.shell).toBe('ssh')
}
const launchLines = (): string[] => fake.written.filter((w) => w.includes('claude'))

describe('the launch line of a chat on a server', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    fake.labs = false
    fake.host.passphrase = undefined
  })
  afterEach(() => {
    killTerminal(id)
    vi.useRealTimers()
  })

  it('waits while ssh asks for the passphrase, and the keys typed go straight through', async () => {
    await open()
    fake.emit(ASK)
    expect(startCliInTerminal(id, 'claude').ok).toBe(true)
    vi.advanceTimersByTime(LAUNCH_QUIET_MS * 4)
    expect(fake.written).toEqual([])
    writeTerminal(id, 'secret')
    writeTerminal(id, '\r')
    expect(fake.written).toEqual(['secret', '\r'])
    // Nothing follows the answer by itself: not at once, not after ssh's bare line break.
    vi.advanceTimersByTime(1)
    fake.emit('\r\n')
    vi.advanceTimersByTime(LAUNCH_QUIET_MS * 3)
    expect(fake.written).toEqual(['secret', '\r'])
    fake.emit('Last login: Mon\r\n[ana@web01 ~]$ ')
    vi.advanceTimersByTime(LAUNCH_SHELL_QUIET_MS - 1)
    expect(launchLines()).toEqual([])
    vi.advanceTimersByTime(1)
    expect(launchLines()).toHaveLength(1)
    expect(fake.written[fake.written.length - 1]).toBe(launchLines()[0])
  })

  it('goes out at once when the shell announces itself, with or without a line waiting', async () => {
    await open()
    startCliInTerminal(id, 'claude')
    expect(fake.written).toEqual([])
    fake.emit('\x1b[?2004h[ana@web01 ~]$ ')
    expect(launchLines()).toHaveLength(1)

    await open()
    fake.emit('\x1b[?2004h[ana@web01 ~]$ ')
    startCliInTerminal(id, 'claude')
    expect(launchLines()).toHaveLength(1)
  })

  it('is typed once, however long the terminal lives', async () => {
    await open()
    startCliInTerminal(id, 'claude')
    fake.emit('[ana@web01 ~]$ ')
    vi.advanceTimersByTime(LAUNCH_SHELL_QUIET_MS)
    fake.emit('more output\r\n$ ')
    vi.advanceTimersByTime(LOGIN_WINDOW_MS * 2)
    expect(launchLines()).toHaveLength(1)
  })

  it('goes out when the login window ends with nothing asked', async () => {
    await open()
    startCliInTerminal(id, 'claude')
    vi.advanceTimersByTime(LOGIN_WINDOW_MS - 1)
    expect(fake.written).toEqual([])
    vi.advanceTimersByTime(1)
    expect(launchLines()).toHaveLength(1)
  })

  it('stays held past every window while a passphrase is still being asked', async () => {
    await open()
    startCliInTerminal(id, 'claude')
    fake.emit(ASK)
    vi.advanceTimersByTime(LAUNCH_LAST_RESORT_MS * 2)
    expect(fake.written).toEqual([])
  })

  it('stays held through the login window at a question it does not know, then goes at the last resort', async () => {
    await open()
    startCliInTerminal(id, 'claude')
    fake.emit('Verification code: ')
    vi.advanceTimersByTime(LAUNCH_LAST_RESORT_MS - 1)
    expect(fake.written).toEqual([])
    vi.advanceTimersByTime(1)
    expect(launchLines()).toHaveLength(1)
  })

  it('does not follow a refused password with the line', async () => {
    await open()
    startCliInTerminal(id, 'claude')
    fake.emit("ana@web01.example.test's password: ")
    vi.advanceTimersByTime(4000)
    writeTerminal(id, 'wrong\r')
    vi.advanceTimersByTime(20)
    fake.emit('\r\n')
    vi.advanceTimersByTime(3500)
    fake.emit('Permission denied, please try again.\r\n')
    vi.advanceTimersByTime(10)
    fake.emit("ana@web01.example.test's password: ")
    vi.advanceTimersByTime(LAUNCH_QUIET_MS * 4)
    expect(launchLines()).toEqual([])
  })

  it('never answers the question itself with the experiments off, even with a saved passphrase', async () => {
    fake.host.passphrase = 'saved-passphrase'
    await open()
    startCliInTerminal(id, 'claude')
    fake.emit(ASK)
    vi.advanceTimersByTime(LOGIN_WINDOW_MS * 2)
    expect(fake.written).toEqual([])
  })

  it('still answers and holds as before with the experiments on and a saved passphrase', async () => {
    fake.labs = true
    fake.host.passphrase = 'saved-passphrase'
    await open()
    startCliInTerminal(id, 'claude')
    fake.emit(ASK)
    expect(fake.written).toEqual(['saved-passphrase\r'])
    fake.emit('\r\n')
    fake.emit('Last login: Mon\r\n[ana@web01 ~]$ ')
    expect(launchLines()).toHaveLength(1)
  })
})
