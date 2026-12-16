/**
 * The IPC harness itself, and the one thing it takes on trust from index.ts: that the app
 * installs the window guard before any module registers a handler, as the harness does.
 */
import { describe, it, expect, vi } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'

vi.mock('electron', async () => (await import('./ipc-harness')).fakeElectron({ userData: '' }))

import { ipcMain } from 'electron'
import { from, handledChannels, invoke, windows } from './ipc-harness'
import { REFUSED_MESSAGE } from '../window-trust-pure'

const HERE = path.dirname(fileURLToPath(import.meta.url))

describe('the IPC harness', () => {
  it('answers an invoke with a copy of what the handler returned', async () => {
    const kept = { n: 1 }
    ipcMain.handle('test:kept', () => kept)
    const got = (await invoke('test:kept')) as { n: number }
    expect(got).toEqual({ n: 1 })
    got.n = 2
    expect(kept.n).toBe(1)
    expect(handledChannels()).toContain('test:kept')
  })

  it('rejects like Electron: no handler, a handler that throws, an answer that cannot cross', async () => {
    await expect(invoke('test:none')).rejects.toThrow(/No handler/)
    ipcMain.handle('test:throws', () => {
      throw new Error('boom')
    })
    await expect(invoke('test:throws')).rejects.toThrow('boom')
    ipcMain.handle('test:fn', () => ({ f: () => 1 }))
    await expect(invoke('test:fn')).rejects.toThrow()
    expect(() => ipcMain.handle('test:fn', () => 1)).toThrow(/second handler/)
  })

  it('puts a guarded channel behind the app guard', async () => {
    ipcMain.handle('fs:delete', () => 'deleted')
    await expect(from(windows.toast).invoke('fs:delete')).rejects.toThrow(REFUSED_MESSAGE)
    await expect(from(windows.other).invoke('fs:delete')).rejects.toThrow(REFUSED_MESSAGE)
    expect(await invoke('fs:delete')).toBe('deleted')
  })

  it('drops a guarded send from a window that may not use it', () => {
    const got: unknown[] = []
    ipcMain.on('ssh:secret-response', (_e, v) => {
      got.push(v)
    })
    from(windows.other).send('ssh:secret-response', 'a')
    from(windows.main).send('ssh:secret-response', 'b')
    expect(got).toEqual(['b'])
  })
})

describe('the guard in the app', () => {
  it('is installed on ipcMain before the first module registers its handlers', () => {
    const src = fs
      .readFileSync(path.join(HERE, '..', 'index.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1')
    // From the function's opening brace, so its own name does not count as a registration.
    const start = src.indexOf('function registerAllIpc(')
    const body = src.slice(src.indexOf('{', start))
    const guard = body.indexOf('guardRegistrar(ipcMain, senderWindowKind, serverWindowHost)')
    const firstRegister = body.search(/\bregister\w+Ipc\(/)
    expect(guard, 'registerAllIpc installs the guard').toBeGreaterThan(-1)
    expect(firstRegister).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(firstRegister)
    // Handlers registered outside registerAllIpc, before it, would skip the guard.
    const before = src.slice(0, src.indexOf('function registerAllIpc('))
    expect(before).not.toMatch(/ipcMain\.(handle|on)\(/)
  })
})
