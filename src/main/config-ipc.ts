/**
 * Settings: the app's config and models, the agent CLIs' switches and updates, the
 * appearance pushed to every window, labs, developer mode and Argos's switch, the system,
 * companion and ops prefs, and Claude Code's permissions and hooks (with the notify hook).
 * No state of its own; Argos's handle comes in as a getter.
 */
import { app, BrowserWindow, ipcMain } from 'electron'
import * as path from 'path'
import * as os from 'os'
import { is } from '@electron-toolkit/utils'
import { isProviderId } from '../shared/providers'
import { getConfig, setDefaultModel, setLimits, setUiPrefs, setSystemPrefs, setOpsPrefs, setCompanionPrefs, setLabs, setDevMode, setAssistant, setProviderEnabled, setUpdateClis, opsDirsView, getClaudeSettings, getClaudePermissions, setClaudePermissions, getClaudeHooks, setClaudeHooks, UsageLimits, UiPrefs, UiPrefsPatch, SystemPrefs, OpsPrefsPatch } from './config'
import { buildModelsCatalog, invalidateModelsCatalog } from './models-catalog'
import { awaitCliUpdates, cliUpdatesState, runCliUpdates } from './cli-updates'
import { currentLanguage } from './i18n'
import { reregisterOverlayShortcut, overlayShortcut } from './overlay'
import { refreshTrayMenu, updateTrayShortcutLabel } from './tray'
import { applyCompanionPrefs, companionShortcut, companionVoiceShortcut, registerVoiceShortcut, reregisterCompanionShortcut } from './companion-window'
import { syncExplorerContextMenu } from './shell-integration'
import { refreshJumpList } from './jumplist'
import { setOpenAtLogin } from './linux-desktop'
import { hookSettingsBlock, notifyHookCommand, notifyHookInstalled, withNotifyHook, wslHookCommand } from './notify-hook-pure'
import type { AssistantIpcHandle } from './assistant-ipc'
import { installApplicationMenu } from './main-window'

export interface ConfigIpcDeps {
  /** Argos's handle, read when a handler runs: index.ts creates it after this registers. */
  assistant: () => AssistantIpcHandle
}

/**
 * Push the resolved appearance to EVERY window, not just the main one.
 *
 * Unlike the other pushes in index.ts, this one cannot go through sendToMainWindow:
 * the overlay and the toast each paint themselves from the same
 * palette, and they read it exactly once when they mount. Before this, the only way
 * they picked up a theme change was by being recreated — which is fine for a change
 * the user just made in the main window's settings, and useless for the OS flipping
 * to dark at sunset while all three windows are alive.
 */
export function broadcastUiPrefs(ui: UiPrefs): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('config:ui', ui)
  }
}

/** Registers the handlers; called once, from index.ts as it loads. */
export function registerConfigIpc(deps: ConfigIpcDeps): void {
  // ─── Config / Models ──────────────────────────────────────────────────────────

  ipcMain.handle('config:get', () => ({
    ...getConfig(),
    claudeSettings: getClaudeSettings()
  }))
  ipcMain.handle('config:models', () => buildModelsCatalog())
  ipcMain.handle('config:set-default-model', (_, modelId: string) => {
    setDefaultModel(modelId)
    return { defaultModel: getConfig().defaultModel }
  })
  // Turning an agent CLI on or off (Settings, General). Answers with the switches as they
  // now stand and the default model, which moves when its own CLI was the one turned off.
  ipcMain.handle('config:set-provider-enabled', (_, id: unknown, on: unknown) => {
    if (!isProviderId(id)) throw new Error('Unknown agent CLI')
    // A catalog built while this CLI was off skipped its discovery, so the next read
    // has to probe it again rather than serve that one from the TTL cache.
    if (on === true) invalidateModelsCatalog()
    return setProviderEnabled(id, on === true)
  })
  // Keeping the agent CLIs current (cli-updates.ts): the switch, what the last run did, and
  // a run on demand. A run answers when it has finished.
  ipcMain.handle('cli-updates:state', () => cliUpdatesState())
  ipcMain.handle('cli-updates:set-auto', (_, on: unknown) => {
    setUpdateClis(on === true)
    return cliUpdatesState()
  })
  ipcMain.handle('cli-updates:run', () => runCliUpdates())
  ipcMain.handle('cli-updates:wait', () => awaitCliUpdates())
  ipcMain.handle('config:set-limits', (_, limits: Partial<UsageLimits>) => setLimits(limits))
  ipcMain.handle('config:set-ui', (_, prefs: UiPrefsPatch) => {
    const prevLanguage = currentLanguage()
    const ui = setUiPrefs(prefs)
    broadcastUiPrefs(ui)
    // Menus are built once with their labels baked in; rebuild them in the new language.
    if (currentLanguage() !== prevLanguage) {
      installApplicationMenu()
      refreshTrayMenu()
      if (process.platform !== 'darwin') refreshJumpList()
    }
    return ui
  })
  // Whether the system reports an assistive technology: the terminals turn screen-reader
  // mode on from it. A read-only boolean, so every window with a terminal may ask.
  ipcMain.handle('accessibility:support', () => app.accessibilitySupportEnabled)
  app.on('accessibility-support-changed', (_event, enabled) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('accessibility:support-changed', enabled)
    }
  })
  // The hidden "experimental features" switch. Every window hears it, so the UI it gates
  // appears or goes without a restart; main reads it at use time (labs.ts). Turning it off
  // leaves every saved host, credential, group, gateway, VPN and tunnel as it is.
  ipcMain.handle('config:set-labs', (_, on: unknown) => {
    const labs = setLabs(on === true)
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('config:labs', labs)
    }
    return labs
  })
  // Developer mode: unlocked by seven taps on the version, locked again from the Alpha menu.
  // Locking turns every experiment off at once (labs.ts, mayAskAssistant) but keeps their
  // switches, so unlocking again brings back what was on.
  ipcMain.handle('config:set-dev-mode', (_, on: unknown) => {
    const devMode = setDevMode(on === true)
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('config:dev-mode', devMode)
    }
    // Argos's gate is developer mode and its own switch: its shortcut and windows follow.
    deps.assistant().syncWindows()
    return devMode
  })
  // Argos's own switch, beside labs in the Alpha menu. Every window hears it; off, its question
  // in flight stops and its shortcut and windows outside the main one go (assistant-ipc.ts);
  // on again, they come back as the settings say.
  ipcMain.handle('config:set-assistant', (_, on: unknown) => {
    const assistant = setAssistant(on === true)
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('config:assistant', assistant)
    }
    deps.assistant().syncWindows()
    return assistant
  })

  ipcMain.handle('config:set-system', (_, prefs: Partial<SystemPrefs>) => {
    const prevOpenAtLogin = getConfig().system.openAtLogin
    const prevShortcut = getConfig().system.overlayShortcut
    const prevExplorerMenu = getConfig().system.explorerContextMenu
    const system = setSystemPrefs(prefs)

    // Add/remove the Explorer folder context-menu entries when the toggle changed.
    // Skipped in dev (electron.exe path is meaningless outside this checkout).
    if (
      !is.dev &&
      prefs.explorerContextMenu !== undefined &&
      prefs.explorerContextMenu !== prevExplorerMenu
    ) {
      if (process.platform !== 'darwin') void syncExplorerContextMenu(system.explorerContextMenu)
    }

    // Only touch the login entry when the pref actually changed, and never in dev (see
    // the startup call for why: electron.exe isn't a meaningful login target there).
    if (!is.dev && prefs.openAtLogin !== undefined && prefs.openAtLogin !== prevOpenAtLogin) {
      setOpenAtLogin(system.openAtLogin, ['--hidden'])
    }

    // Re-register the global shortcut only when it changed, and reflect the winner
    // (which may differ from what was requested, e.g. if it's already taken) in
    // both the tray menu label and the response so the UI can show the truth.
    if (prefs.overlayShortcut !== undefined && prefs.overlayShortcut !== prevShortcut) {
      const registered = reregisterOverlayShortcut(system.overlayShortcut)
      updateTrayShortcutLabel(registered)
      // Argos's summon key steps aside from a key the overlay now holds.
      deps.assistant().syncWindows()
    }

    return { system, registeredShortcut: overlayShortcut() }
  })
  // The companion's prefs: cleaned in config.ts, applied to the live windows, and the
  // summon shortcut re-registered when it changed. Returns the accelerator that won.
  ipcMain.handle('config:set-companion', (_, patch: unknown) => {
    const prev = getConfig().companion
    const companion = setCompanionPrefs(patch)
    applyCompanionPrefs(companion)
    if (companion.shortcut !== prev.shortcut) reregisterCompanionShortcut(companion.shortcut)
    if (companion.shortcut !== prev.shortcut || companion.voice !== prev.voice || companion.voiceShortcut !== prev.voiceShortcut) {
      registerVoiceShortcut(companion.voice, companion.voiceShortcut)
    }
    // Argos's summon key steps aside from a key the companion now holds.
    deps.assistant().syncWindows()
    return { companion, registeredShortcut: companionShortcut(), registeredVoiceShortcut: companionVoiceShortcut() }
  })
  // The ops folders (reports, handovers, runbooks) and the loose runbooks: null or '' resets
  // a folder to its default (no runbooks folder), null empties the loose list. Returns the
  // stored prefs and the effective folders, so Settings can show the default it fell back to.
  ipcMain.handle('config:set-ops', (_, patch: OpsPrefsPatch) => {
    const r = setOpsPrefs(patch)
    return r.ok ? { ...r, dirs: opsDirsView() } : r
  })
  ipcMain.handle('config:ops-dirs', () => opsDirsView())
  ipcMain.handle('config:get-permissions', () => getClaudePermissions())
  ipcMain.handle('config:set-permissions', (_, perms: unknown) => setClaudePermissions(perms))
  /**
   * Everything the Notifications panel needs to tell the user what to paste.
   *
   * It hands back text, and only text. `~/.claude/settings.json` is the user's file —
   * it holds their permissions, their own hooks, their env — and a merge written by
   * us is a merge we would have to get right every time against a schema that is not
   * ours. The block goes on the clipboard; the edit is theirs.
   */
  ipcMain.handle('notify-hook:info', () => {
    const command = notifyHookCommand(process.execPath, app.isPackaged ? '' : app.getAppPath())
    const wsl = process.platform === 'win32' ? wslHookCommand(process.execPath) : null
    return {
      command,
      block: hookSettingsBlock(command),
      wslCommand: wsl,
      wslBlock: wsl ? hookSettingsBlock(wsl) : null,
      installed: notifyHookInstalled(getClaudeHooks()),
      settingsPath: path.join(os.homedir(), '.claude', 'settings.json')
    }
  })

  /**
   * Wires the hook in, through the same validating writer the Permissions and Hooks
   * panels already use — `setClaudeHooks` merges by event key (unknown events, and any
   * other `Notification` entries the user wrote, are carried through untouched) and
   * refuses to touch a settings.json it can't parse. `withNotifyHook` is what decides
   * *what* to merge: add if missing, update in place if the exe path moved.
   */
  ipcMain.handle('notify-hook:install', () => {
    const command = notifyHookCommand(process.execPath, app.isPackaged ? '' : app.getAppPath())
    const wsl = process.platform === 'win32' ? wslHookCommand(process.execPath) : null
    const result = setClaudeHooks(withNotifyHook(getClaudeHooks(), command))
    return {
      ok: result.ok,
      error: result.error,
      command,
      block: hookSettingsBlock(command),
      wslCommand: wsl,
      wslBlock: wsl ? hookSettingsBlock(wsl) : null,
      installed: notifyHookInstalled(result.ok ? (result.hooks ?? {}) : getClaudeHooks()),
      settingsPath: path.join(os.homedir(), '.claude', 'settings.json')
    }
  })

  ipcMain.handle('config:get-hooks', () => getClaudeHooks())
  ipcMain.handle('config:set-hooks', (_, hooks: unknown) => setClaudeHooks(hooks))
}
