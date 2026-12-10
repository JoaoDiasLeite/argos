import { afterEach, describe, it, expect, vi } from 'vitest'
import { allowsClipboardWrite, decodeOsc52, registerOsc52Copy, terminalKindOf, type TerminalKind } from './osc52'

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64')

describe('decodeOsc52', () => {
  it('decodes the clipboard selection', () => {
    expect(decodeOsc52(`c;${b64('Interrupted')}`)).toBe('Interrupted')
  })

  it('keeps UTF-8 intact', () => {
    expect(decodeOsc52(`c;${b64('ação — café 🎉')}`)).toBe('ação — café 🎉')
  })

  it('accepts the other selection names, and an empty one', () => {
    expect(decodeOsc52(`p;${b64('primary')}`)).toBe('primary')
    expect(decodeOsc52(`;${b64('default')}`)).toBe('default')
  })

  it('refuses to answer a read', () => {
    expect(decodeOsc52('c;?')).toBeNull()
  })

  it('ignores a clear, a malformed payload and a missing separator', () => {
    expect(decodeOsc52('c;')).toBeNull()
    expect(decodeOsc52('c;not base64!!')).toBeNull()
    expect(decodeOsc52('c')).toBeNull()
  })
})

describe('allowsClipboardWrite', () => {
  it('allows local and WSL, refuses ssh', () => {
    const kinds: Record<TerminalKind, boolean> = { local: true, wsl: true, ssh: false }
    for (const [k, want] of Object.entries(kinds)) expect(allowsClipboardWrite(k as TerminalKind)).toBe(want)
  })
})

describe('terminalKindOf', () => {
  it('lets a remote host win over a distro', () => {
    expect(terminalKindOf({})).toBe('local')
    expect(terminalKindOf({ wslDistro: 'Ubuntu' })).toBe('wsl')
    expect(terminalKindOf({ remoteHostId: 'h1' })).toBe('ssh')
    expect(terminalKindOf({ remoteHostId: 'h1', wslDistro: 'Ubuntu' })).toBe('ssh')
  })
})

describe('registerOsc52Copy', () => {
  function setup(kind: TerminalKind) {
    let handler: ((data: string) => boolean) | undefined
    const term = { parser: { registerOscHandler: (code: number, fn: (d: string) => boolean) => {
      expect(code).toBe(52)
      handler = fn
      return { dispose() {} }
    } } }
    const clipboardWrite = vi.fn()
    vi.stubGlobal('window', { electronAPI: { clipboardWrite } })
    registerOsc52Copy(term as never, kind)
    return { run: (d: string) => handler!(d), clipboardWrite }
  }

  afterEach(() => vi.unstubAllGlobals())

  it('writes the clipboard for a local terminal and a WSL one', () => {
    for (const kind of ['local', 'wsl'] as const) {
      const t = setup(kind)
      expect(t.run(`c;${b64('copied')}`)).toBe(true)
      expect(t.clipboardWrite).toHaveBeenCalledWith('copied')
    }
  })

  it('swallows a write over ssh without touching the clipboard', () => {
    const t = setup('ssh')
    expect(t.run(`c;${b64('rm -rf ~')}`)).toBe(true)
    expect(t.clipboardWrite).not.toHaveBeenCalled()
  })

  it('never answers a read, for any kind', () => {
    for (const kind of ['local', 'wsl', 'ssh'] as const) {
      const t = setup(kind)
      expect(t.run('c;?')).toBe(true)
      expect(t.clipboardWrite).not.toHaveBeenCalled()
    }
  })
})
