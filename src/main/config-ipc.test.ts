/**
 * Settings as a window reaches them over IPC: the real handlers of config-ipc.ts and the real
 * config.ts, behind the app's trust guard (test-support/ipc-harness.ts), saving to a temp
 * folder. The home folder is a temp folder too, so Claude Code's settings.json is never the
 * user's own.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'

const { dir, home } = vi.hoisted(() => {
  const fs = require('fs') as typeof import('fs')
  const path = require('path') as typeof import('path')
  const os = require('os') as typeof import('os')
  return {
    dir: fs.mkdtempSync(path.join(os.tmpdir(), 'argos-config-ipc-')),
    home: fs.mkdtempSync(path.join(os.tmpdir(), 'argos-config-ipc-home-'))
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
// What a setting changes outside the config (menus, shortcuts, the system): not under test here.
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
import { from, invoke, openWindow, windows } from './test-support/ipc-harness'
import { REFUSED_MESSAGE } from './window-trust-pure'
import { loadConfig } from './config'
import { registerConfigIpc } from './config-ipc'

const configFile = path.join(dir, 'config.json')
const claudeSettings = path.join(home, '.claude', 'settings.json')
const onDisk = (): Record<string, Record<string, unknown>> => JSON.parse(fs.readFileSync(configFile, 'utf8'))
const syncWindows = vi.fn()

beforeAll(() => {
  // Never write to a real home: refuse to run if the redirect did not take.
  expect(os.homedir()).toBe(home)
  loadConfig()
  registerConfigIpc({ assistant: () => ({ syncWindows }) as never })
})

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(home, { recursive: true, force: true })
})

describe('ops folders', () => {
  it('refuses a folder that is not absolute and leaves the saved settings as they were', async () => {
    const reports = path.join(dir, 'reports')
    expect(await invoke('config:set-ops', { reportsDir: reports })).toMatchObject({ ok: true })
    const before = fs.readFileSync(configFile, 'utf8')

    const refused = (await invoke('config:set-ops', { reportsDir: 'relative/reports' })) as { ok: boolean; error?: string }
    expect(refused.ok).toBe(false)
    expect(typeof refused.error).toBe('string')
    expect(fs.readFileSync(configFile, 'utf8')).toBe(before)
    expect(((await invoke('config:ops-dirs')) as { reportsDir: string }).reportsDir).toBe(reports)
  })

  it('reads back what it saved, from the answer, the read handler and the file', async () => {
    const handovers = path.join(dir, 'handovers')
    const saved = (await invoke('config:set-ops', { handoversDir: handovers })) as { ok: boolean; dirs: { handoversDir: string } }
    expect(saved.ok).toBe(true)
    expect(saved.dirs.handoversDir).toBe(handovers)
    expect(((await invoke('config:ops-dirs')) as { handoversDir: string }).handoversDir).toBe(handovers)
    expect(onDisk().ops.handoversDir).toBe(handovers)

    // An empty value goes back to the default folder.
    await invoke('config:set-ops', { handoversDir: '' })
    expect(onDisk().ops.handoversDir).toBeUndefined()
    expect(((await invoke('config:ops-dirs')) as { handoversDir: string }).handoversDir).not.toBe(handovers)
  })
})

describe('appearance', () => {
  it('saves a change and pushes it to every open window, but not a closed one', async () => {
    const closed = openWindow()
    closed.destroyed = true
    const ui = (await invoke('config:set-ui', { density: 'compact' })) as { density: string }
    expect(ui.density).toBe('compact')
    expect(onDisk().ui.density).toBe('compact')
    for (const w of [windows.main, windows.toast, windows.other]) {
      expect(w.webContents.received('config:ui').at(-1)).toEqual(ui)
    }
    expect(closed.webContents.received('config:ui')).toEqual([])
  })

  it('ignores an unknown language and keeps the one saved', async () => {
    await invoke('config:set-ui', { language: 'pt-PT' })
    const ui = (await invoke('config:set-ui', { language: 'xx-YY' })) as { language?: string }
    expect(ui.language).toBe('pt-PT')
    expect(onDisk().ui.language).toBe('pt-PT')
    await invoke('config:set-ui', { language: 'en' })
  })
})

describe('values of the wrong type', () => {
  it('drops them from an appearance change, keeps the saved ones, and pushes nothing invalid', async () => {
    await invoke('config:set-ui', { density: 'compact', uiFontSize: 16 })
    const ui = (await invoke('config:set-ui', { density: 42, uiFontSize: 'big', fontSize: 'huge', bogus: true, showWeekPlanner: true })) as Record<string, unknown>
    expect(ui).toMatchObject({ density: 'compact', uiFontSize: 16, showWeekPlanner: true })
    expect(ui.fontSize).not.toBe('huge')
    expect('bogus' in ui).toBe(false)
    expect(onDisk().ui).toMatchObject({ density: 'compact', uiFontSize: 16 })
    expect('bogus' in onDisk().ui).toBe(false)
    for (const w of [windows.main, windows.toast, windows.other]) expect(w.webContents.received('config:ui').at(-1)).toEqual(ui)
  })

  it('keeps the valid limits of a change and the saved value of the rest', async () => {
    await invoke('config:set-limits', { hourUsd: 5, sessionUsd: 10, weekUsd: 50 })
    const limits = await invoke('config:set-limits', { hourUsd: 'lots', sessionUsd: -3, weekUsd: 80, other: { x: 1 } })
    expect(limits).toEqual({ hourUsd: 5, sessionUsd: 10, weekUsd: 80 })
    expect(onDisk().limits).toEqual({ hourUsd: 5, sessionUsd: 10, weekUsd: 80 })
  })

  it('keeps the saved default model when the new one is not a model id', async () => {
    expect(await invoke('config:set-default-model', 'claude-opus-5-5')).toEqual({ defaultModel: 'claude-opus-5-5' })
    expect(await invoke('config:set-default-model', { not: 'a string' })).toEqual({ defaultModel: 'claude-opus-5-5' })
    expect(await invoke('config:set-default-model', '')).toEqual({ defaultModel: 'claude-opus-5-5' })
    expect(onDisk().defaultModel).toBe('claude-opus-5-5')
  })

  it('leaves the default model and the limits to the main window', async () => {
    await invoke('config:set-default-model', 'claude-opus-5-5')
    await invoke('config:set-limits', { hourUsd: 5 })
    await expect(from(windows.other).invoke('config:set-default-model', 'gpt-5')).rejects.toThrow(REFUSED_MESSAGE)
    await expect(from(windows.toast).invoke('config:set-limits', { hourUsd: 1 })).rejects.toThrow(REFUSED_MESSAGE)
    expect(onDisk().defaultModel).toBe('claude-opus-5-5')
    expect(onDisk().limits.hourUsd).toBe(5)
  })
})

describe('switches', () => {
  it('stores only a real true, and every window hears the switch', async () => {
    expect(await invoke('config:set-labs', true)).toBe(true)
    expect(onDisk().labs).toBe(true)
    expect(await invoke('config:set-labs', 'yes')).toBe(false)
    expect(onDisk().labs).toBe(false)
    expect(windows.other.webContents.received('config:labs')).toEqual([true, false])
  })

  it('tells Argos to follow developer mode', async () => {
    syncWindows.mockClear()
    expect(await invoke('config:set-dev-mode', 1)).toBe(false)
    expect(syncWindows).toHaveBeenCalledTimes(1)
    expect(windows.main.webContents.received('config:dev-mode').at(-1)).toBe(false)
  })
})

describe("Claude Code's permissions", () => {
  it('are changed from the main window only', async () => {
    const perms = { allow: ['Bash(ls:*)'], deny: [], ask: [] }
    await expect(from(windows.toast).invoke('config:set-permissions', perms)).rejects.toThrow(REFUSED_MESSAGE)
    await expect(from(windows.other).invoke('config:set-permissions', perms)).rejects.toThrow(REFUSED_MESSAGE)
    expect(fs.existsSync(claudeSettings), 'a refused call writes nothing').toBe(false)

    expect(await invoke('config:set-permissions', perms)).toMatchObject({ ok: true, permissions: perms })
    expect(await from(windows.other).invoke('config:get-permissions')).toEqual(perms)
  })

  it('refuses a list that is not a list of strings and keeps the saved one', async () => {
    await invoke('config:set-permissions', { allow: ['Read'], deny: [], ask: [] })
    const before = fs.readFileSync(claudeSettings, 'utf8')
    expect(await invoke('config:set-permissions', { allow: [1] })).toMatchObject({ ok: false })
    expect(await invoke('config:set-permissions', { allow: 'Bash' })).toMatchObject({ ok: false })
    expect(fs.readFileSync(claudeSettings, 'utf8')).toBe(before)
  })

  it('says why a list or hook was refused in plain words, with no error class in front', async () => {
    const perms = (await invoke('config:set-permissions', { allow: 'Bash' })) as { ok: boolean; error: string }
    const hooks = (await invoke('config:set-hooks', 'not hooks')) as { ok: boolean; error: string }
    for (const r of [perms, hooks]) {
      expect(r.ok).toBe(false)
      expect(r.error).not.toMatch(/^\w*Error:/)
      expect(r.error.length).toBeGreaterThan(0)
    }
  })
})
