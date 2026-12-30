/**
 * The app around the chats: the updater, the dev instance's copy of prod, the profile
 * export and import, the API key and the agent CLI accounts with their usage badges. No
 * state of its own; a quit goes through the quit guard index.ts passes in.
 */
import { app, ipcMain, shell } from 'electron'
import * as fs from 'fs'
import { isDevInstance, syncDevFromProd } from './dev-instance'
import { listExportCandidates, exportProfile, previewImport, applyImport } from './profile-transfer'
import type { ExportRequest, ImportRequest } from '../shared/profile-transfer'
import { loadAuthState, setMode, setApiKey, getApiKey, getAuthStatus, AuthMode } from './auth'
import { loadConfig } from './config'
import { reloadStore } from './store'
import { loadAccounts, listAccountStatus, addAccount, renameAccount, removeAccount, setDefaultAccount, loginAccount } from './accounts'
import {
  loadProviderAccounts,
  listProviderAccountStatus,
  addProviderAccount,
  renameProviderAccount,
  removeProviderAccount,
  setDefaultProviderAccount,
  loginProviderAccount,
  AgentProvider
} from './provider-accounts'
import { getUpdaterState, checkNow, installQuits, quitAndInstall } from './updater'
import { openProblemIssue, problemDetails } from './problem-report'
import { getEurRate } from './eur-rate'
import { getCodexAccountsUsage, getCodexLimits, getCodexHistory } from './codex-usage'
import { getAgyCost } from './agy-cost'
import { getAgyAccountsUsage, getAgyLimits } from './agy-usage'
import { getMainWindow, setQuitting } from './main-window'

export interface AppIpcDeps {
  /** index.ts's quit guard: asks first when a run would be cut off, and ends the runs. */
  guardedQuit: (doQuit: () => void, opts?: { confirmed?: boolean }) => Promise<boolean>
}

/** Registers the handlers; called once, from index.ts as it loads. */
export function registerAppIpc(deps: AppIpcDeps): void {
  // ─── Auto-update ────────────────────────────────────────────────────────────

  ipcMain.handle('updater:state', () => getUpdaterState())
  ipcMain.handle('updater:check', () => checkNow())
  // Asked before quitAndInstall: electron-updater starts the installer first and quits after,
  // so a "stay" in before-quit could no longer take the install back.
  ipcMain.handle('updater:install', async () => {
    if (installQuits()) await deps.guardedQuit(() => quitAndInstall())
    else quitAndInstall()
  })

  // ─── Report a problem ───────────────────────────────────────────────────────

  ipcMain.handle('report:details', () => problemDetails())
  ipcMain.handle('report:open', (_, what: unknown, details: unknown) => openProblemIssue(what, details))

  // ─── Dev instance ───────────────────────────────────────────────────────────

  ipcMain.handle('dev:is-dev', () => isDevInstance)
  // Re-copies prod's data over dev's (see dev-instance.ts), reloads the modules that keep
  // it in memory, then reloads the window so the renderer reads it all again.
  ipcMain.handle('dev:sync-from-prod', () => {
    const result = syncDevFromProd()
    if (!result.migrated) {
      const error = result.detail ?? 'nothing was copied'
      console.error(`[dev-sync] ${error}`)
      return { ok: false, error }
    }
    loadAuthState()
    loadAccounts()
    loadProviderAccounts()
    loadConfig()
    reloadStore()
    if (result.detail) console.log(`[dev-userdata] ${result.detail}`)
    setTimeout(() => getMainWindow()?.webContents.reload(), 50)
    return { ok: true }
  })

  // ─── Profile export / import ────────────────────────────────────────────────

  // One `.argos` file with the profile and the chosen projects' chats (see
  // profile-transfer.ts). Both dialogs are shown from here, so a path never comes from
  // the renderer except the one the import preview itself handed back.
  ipcMain.handle('profile:export-candidates', () => listExportCandidates())
  ipcMain.handle('profile:export', (_, req: ExportRequest) => exportProfile(getMainWindow(), req))
  ipcMain.handle('profile:import-preview', () => previewImport(getMainWindow()))
  // Relaunch on the merged profile, through the same clean quit as the tray's Quit:
  // terminals, ops runs and ssh sessions are closed by before-quit. The delay lets the
  // IPC reply reach the renderer first.
  function relaunchAfterImport(): void {
    setTimeout(() => {
      // Not asked: the import is already on disk, and staying would leave the old state in
      // memory to be saved over it. The live runs are still ended properly first.
      void deps.guardedQuit(
        () => {
          app.relaunch()
          setQuitting(true)
          app.quit()
        },
        { confirmed: true }
      )
    }, 300)
  }
  ipcMain.handle('profile:import', async (_, req: ImportRequest) => {
    const result = await applyImport(req)
    // With skips the app stays up so the renderer can list them; it relaunches through
    // profile:relaunch once the user has read them.
    if (result.ok && result.skipped.length === 0) relaunchAfterImport()
    return result
  })
  ipcMain.handle('profile:relaunch', () => relaunchAfterImport())
  ipcMain.handle('profile:show-file', (_, filePath: string) => {
    if (typeof filePath === 'string' && filePath && fs.existsSync(filePath)) shell.showItemInFolder(filePath)
  })

  // ─── Auth IPC ───────────────────────────────────────────────────────────────

  ipcMain.handle('auth:status', () => getAuthStatus())
  ipcMain.handle('auth:set-mode', (_, mode: AuthMode) => {
    setMode(mode)
    return getAuthStatus()
  })
  ipcMain.handle('auth:set-api-key', (_, key: string) => {
    setApiKey(key)
    return getAuthStatus()
  })
  ipcMain.handle('auth:has-api-key', () => getApiKey() !== null)

  // ─── Accounts (multiple Claude Code logins) ──────────────────────────────────

  ipcMain.handle('accounts:list', () => listAccountStatus())
  ipcMain.handle('accounts:add', (_, name: string) => addAccount(name))
  ipcMain.handle('accounts:rename', (_, id: string, name: string) => {
    renameAccount(id, name)
    return listAccountStatus()
  })
  ipcMain.handle('accounts:remove', (_, id: string) => removeAccount(id))
  ipcMain.handle('accounts:set-default', (_, id: string) => setDefaultAccount(id))
  ipcMain.handle('accounts:login', (_, id: string) => loginAccount(id))

  // ─── Provider accounts (multiple Codex / Gemini logins) ─────────────────────

  ipcMain.handle('provider-accounts:list', (_, provider: AgentProvider) => listProviderAccountStatus(provider))
  ipcMain.handle('provider-accounts:add', (_, provider: AgentProvider, name: string) => addProviderAccount(provider, name))
  ipcMain.handle('provider-accounts:rename', (_, provider: AgentProvider, id: string, name: string) => {
    renameProviderAccount(provider, id, name)
    return listProviderAccountStatus(provider)
  })
  ipcMain.handle('provider-accounts:remove', (_, provider: AgentProvider, id: string) => {
    removeProviderAccount(provider, id)
    return listProviderAccountStatus(provider)
  })
  ipcMain.handle('provider-accounts:set-default', (_, provider: AgentProvider, id: string) => {
    setDefaultProviderAccount(provider, id)
    return listProviderAccountStatus(provider)
  })
  ipcMain.handle('provider-accounts:login', (_, provider: AgentProvider, id: string) => loginProviderAccount(provider, id))

  // Codex plan-usage badge — the Codex analog of 'cc:plan-usage' above, one entry
  // per Codex account keyed by account id (see codex-usage.ts).
  ipcMain.handle('codex-usage:get', (_, force?: boolean) => getCodexAccountsUsage(!!force))
  // The same badge for Antigravity's one account, from `agy usage --json` (agy-usage.ts).
  ipcMain.handle('agy-usage:get', (_, force?: boolean) => getAgyAccountsUsage(!!force))
  // Every limit window of those two, for the Usage view, from the badges' own caches.
  ipcMain.handle('limits:get', (_, provider: AgentProvider, force?: boolean) =>
    provider === 'codex' ? getCodexLimits(!!force) : getAgyLimits(!!force)
  )
  // What those two used over time.
  ipcMain.handle('eur-rate:get', () => getEurRate())
  ipcMain.handle('tool-usage:get', (_, provider: AgentProvider, force?: boolean) =>
    provider === 'codex' ? getCodexHistory(!!force) : getAgyCost()
  )
}
