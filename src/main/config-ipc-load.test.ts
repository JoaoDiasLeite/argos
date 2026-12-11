/**
 * A config.json with values of the wrong type (an older or broken write), read at startup
 * and then reached over IPC: the defaults stand in for what is wrong, the rest is kept, and
 * no window is handed the wrong values. Temp folders only (test-support/ipc-harness.ts).
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'

const { dir, home } = vi.hoisted(() => {
  const fs = require('fs') as typeof import('fs')
  const path = require('path') as typeof import('path')
  const os = require('os') as typeof import('os')
  return {
    dir: fs.mkdtempSync(path.join(os.tmpdir(), 'argos-config-load-')),
    home: fs.mkdtempSync(path.join(os.tmpdir(), 'argos-config-load-home-'))
  }
})

vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>()
  const homedir = (): string => home
  return { ...actual, homedir, default: { ...actual, homedir } }
})
vi.mock('electron', async () => (await import('./test-support/ipc-harness')).fakeElectron({ userData: dir }))
vi.mock('./main-window', async () => (await import('./test-support/ipc-harness')).fakeMainWindow())
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('./models-catalog', () => ({ buildModelsCatalog: () => [], invalidateModelsCatalog: () => undefined }))
vi.mock('./cli-updates', () => ({ awaitCliUpdates: () => undefined, cliUpdatesState: () => ({}), runCliUpdates: () => undefined }))
vi.mock('./overlay', () => ({ reregisterOverlayShortcut: (s: string) => s, overlayShortcut: () => '' }))
vi.mock('./tray', () => ({ refreshTrayMenu: () => undefined, updateTrayShortcutLabel: () => undefined }))
vi.mock('./companion-window', () => ({
  applyCompanionPrefs: () => undefined,
  companionShortcut: () => '',
  companionVoiceShortcut: () => '',
  registerVoiceShortcut: () => undefined,
  reregisterCompanionShortcut: () => undefined
}))
vi.mock('./shell-integration', () => ({ syncExplorerContextMenu: async () => undefined }))
vi.mock('./jumplist', () => ({ refreshJumpList: () => undefined }))
vi.mock('./linux-desktop', () => ({ setOpenAtLogin: () => undefined }))

import * as os from 'os'
import { invoke, windows } from './test-support/ipc-harness'
import { loadConfig } from './config'
import { registerConfigIpc } from './config-ipc'

const configFile = path.join(dir, 'config.json')

beforeAll(() => {
  expect(os.homedir()).toBe(home)
  fs.writeFileSync(
    configFile,
    JSON.stringify({
      defaultModel: { not: 'a string' },
      limits: { hourUsd: 'lots', sessionUsd: 12, weekUsd: -1, monthUsd: 40 },
      ui: { density: 42, fontSize: 'lg', uiFontSize: 'big', palette: 'nord', bogus: true, dark: { accent: 'red', contrast: 300 } }
    })
  )
  loadConfig()
  registerConfigIpc({ assistant: () => ({ syncWindows: () => undefined }) as never })
})

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(home, { recursive: true, force: true })
})

describe('a config.json with values of the wrong type', () => {
  it('loads, with the default for each wrong value and the valid ones kept', async () => {
    const config = (await invoke('config:get')) as { defaultModel: string; limits: Record<string, unknown>; ui: Record<string, unknown> }
    expect(config.defaultModel).toBe('claude-sonnet-5-5')
    expect(config.limits).toEqual({ hourUsd: 0, sessionUsd: 12, weekUsd: 0 })
    expect(config.ui).toMatchObject({ density: 'comfortable', fontSize: 'lg', palette: 'nord' })
    expect(config.ui.uiFontSize).toBeUndefined()
    expect('bogus' in config.ui).toBe(false)
    expect(config.ui.dark).toEqual({ palette: 'nord', contrast: 100 })
  })

  it('pushes no wrong value to the windows on the next change', async () => {
    const ui = (await invoke('config:set-ui', { onboarded: true })) as Record<string, unknown>
    const pushed = windows.other.webContents.received('config:ui').at(-1) as Record<string, unknown>
    expect(pushed).toEqual(ui)
    expect(pushed.density).toBe('comfortable')
    expect('bogus' in pushed).toBe(false)
    expect(pushed.uiFontSize).toBeUndefined()
  })

  it('keeps on disk a limit a newer build wrote, without reading it', async () => {
    await invoke('config:set-limits', { hourUsd: 3 })
    const saved = JSON.parse(fs.readFileSync(configFile, 'utf8')) as { limits: Record<string, unknown> }
    expect(saved.limits).toMatchObject({ hourUsd: 3, sessionUsd: 12, monthUsd: 40 })
    expect(await invoke('config:set-limits', {})).toEqual({ hourUsd: 3, sessionUsd: 12, weekUsd: 0 })
  })
})
