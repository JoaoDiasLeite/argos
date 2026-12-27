// First, before anything reads userData: dev moves it aside. See dev-instance.ts.
import { isDevInstance } from './dev-instance'
import { app, dialog, globalShortcut, ipcMain, nativeTheme, powerMonitor } from 'electron'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import * as fs from 'fs'
import * as path from 'path'
import {
  loadAuthState,
  buildSubprocessEnv
} from './auth'
import { loadConfig, getConfig, reresolveUiPrefs, noteCliUpdateFailures } from './config'
import { buildModelsCatalog } from './models-catalog'
import { startPriceList } from './price-list'
import { runCliUpdates } from './cli-updates'
import { cliFailureNotice, failureSignature } from './cli-updates-pure'
import {
  listHosts
} from './ssh'
import {
  sftpDisconnectAll
} from './sftp'
import {
  remoteShellKillAll
} from './remote-shell'
import {
  stopAllForwards
} from './port-forwards'
import { stopOpsBridge } from './ops-bridge'
import { OPS_MCP_FLAG, runOpsRelay } from './ops-relay'
import {
  loadAccounts
} from './accounts'
import { repairClaudeCliIfBroken } from './claude-cli'
import { migrateUserDataDir } from './migrate-userdata'
import {
  loadProviderAccounts
} from './provider-accounts'
import {
  busyTerminals,
  waitingTerminals,
  listTerminals,
  killAllTerminals
} from './terminal'
import { toggleOverlay, registerOverlayShortcut, overlayShortcut } from './overlay'
import { warmToastWindow } from './toast'
import { createTray } from './tray'
import { companionStore } from './companion-store'
import { registerAssistantIpc, type AssistantIpcHandle } from './assistant-ipc'
import { createAssistantWindows } from './assistant-window'
import {
  companionShortcut,
  companionVoiceShortcut,
  isCompanionVisible,
  registerCompanionShortcut,
  registerVoiceShortcut,
  toggleCompanion
} from './companion-window'
import { disposeVoice, prepareVoice, transcribe } from './companion-voice'
import { currentLanguage, t } from './i18n'
import { initUpdater } from './updater'
import { liveRunServers, quitConfirmText, quitDecision } from './quit-guard-pure'
import { startPlanUsageWatcher } from './plan-usage'
import {
  syncExplorerContextMenu,
  extractLaunchAction,
  hasToggleFlag,
  LaunchAction
} from './shell-integration'
import { refreshJumpList } from './jumplist'
import { extendLinuxPath, setOpenAtLogin } from './linux-desktop'
import { extendDarwinEnv, extendLinuxEnv } from './shell-env'
import { tightenSecretFiles } from './secret-files'
import {
  PROTOCOL,
  SessionTarget,
  extractDeepLink,
  notifyHookMode,
  parseDeepLink
} from './notify-hook-pure'
import {
  notifyPayloadFrom,
  runNotifyRelay,
  runNotifyShow,
  showHookNotification
} from './notify-hook'
import {
  createWindow,
  getHasTray,
  getMainWindow,
  installApplicationMenu,
  mainWindowInactive,
  registerMainWindowIpc,
  sendToMainWindow,
  senderWindowKind,
  setHasTray,
  setQuitting,
  showMainWindow
} from './main-window'
import { serverWindowHost } from './server-window'
import { registerLocalIpc } from './local-ipc'
import { registerAppIpc } from './app-ipc'
import { registerCcIpc } from './cc-ipc'
import { broadcastUiPrefs, registerConfigIpc } from './config-ipc'
import { chatName, ensureDirs, registerSessionsIpc, sessionsDir, startSessionMigration } from './sessions-ipc'
import { pendingHostSecretRequests, registerSshIpc } from './ssh-ipc'
import { registerRemoteSessionIpc } from './remote-session-ipc'
import {
  pendingApprovals,
  pendingOperatorAsks,
  registerOpsPromptsIpc,
  requestOpsOperator,
  requestOpsSecret,
  requestToolApproval,
  withdrawToastApprovals
} from './ops-prompts'
import {
  abortOpsExecs,
  endAllTerminalOps,
  endTerminalOps,
  getOpsLedger,
  isOpsTerminal,
  liveOpsFor,
  opsOperator,
  registerOpsIpc,
  terminalOpsSessions
} from './ops-ipc'
import { busyProjectPaths, claudeSessionsByTerminal, registerTerminalIpc } from './terminal-ipc'
import {
  applyCompanionIntent,
  companionQuietUntil,
  companionSprintChanged,
  companionTerminalIdle,
  forgetTerminalAlert,
  installCompanionWindowHooks,
  registerCompanionIpc,
  setCompanionQuiet,
  showCompanionToday,
  showUsageView,
  startCompanion,
  stopCompanion,
  tellCompanionAboutHook,
  tellCompanionOpsWaiting,
  tellCompanionPlan
} from './companion-ipc'
import { installMicrophonePermission, registerVoiceIpc } from './voice-ipc'
import { applyPlannerIntent, registerPlannerIpc } from './planner-ipc'
import { registersIpc, startupRole } from './ipc-registration-pure'
import { guardRegistrar } from './window-trust-pure'
import { appLog, appLogPath, appLogToFile } from './app-log'
import { clearPromptFiles } from './prompt-files'

// Before anything spawns a CLI: a desktop launcher hands Linux apps the session PATH,
// which often lacks where claude, codex and gemini are installed.
extendLinuxPath()

// This process was started by Claude Code's Notification hook, not by a user. It
// runs a few lines and exits — no windows, no tray — so every startup
// path below is guarded on it. See notify-hook.ts.
const notifyMode = notifyHookMode(process.argv)

// `argos --ops-mcp`: the ops MCP relay a terminal CLI started (ops-relay.ts), speaking MCP
// on stdio. Like the hook roles it opens nothing, takes no lock and starts no service.
// The configs Argos writes start the relay under ELECTRON_RUN_AS_NODE instead, which never
// reaches this file (see ops-mcp-config-pure.ts for why); this is the fallback for a hand
// launch.
const opsMcpMode = process.argv.includes(OPS_MCP_FLAG)

// macOS: the hook roles and the relay launch the whole app bundle, which would bounce a
// Dock icon on every Claude hook. They show no window, so they run as an accessory app
// (no Dock icon, no menu bar). Set before anything else can show; the icon may still
// flash briefly before this line runs, as the bundle launches as a regular app.
if ((notifyMode || opsMcpMode) && process.platform === 'darwin') {
  app.setActivationPolicy('accessory')
  app.dock?.hide()
}

if (opsMcpMode) void runOpsRelay({ exit: (code) => app.exit(code) })

// Second launches (e.g. clicking the exe while the app lives in the tray) focus
// the running instance instead of spawning a duplicate. The hook process does its
// own lock handling — it uses the result to find out whether Argos is running.
const gotLock = !notifyMode && !opsMcpMode && app.requestSingleInstanceLock()
const role = startupRole(notifyMode, opsMcpMode, gotLock)

// The app itself: an error that escapes every handler is written to logs/main.log instead
// of vanishing (or, for an exception, stopping everything behind a modal). Not in the hook
// roles or the relay, which keep Electron's own handling and must never show a dialog.
if (role === 'app') {
  process.on('uncaughtException', (err) => appLogToFile('error', '[main] uncaught exception:', err))
  process.on('unhandledRejection', (reason) => appLogToFile('error', '[main] unhandled rejection:', reason))
}

if (!notifyMode && !opsMcpMode) {
  if (!gotLock) {
    // Otherwise a second `npm run dev` just returns to the prompt, under a screen of
    // Chromium cache errors from the directory the running instance holds.
    if (isDevInstance) {
      console.log('[dev] Argos dev is already running (focused its window); this launch exits.')
    }
    app.quit()
  } else {
    // macOS and Linux: start reading the user's shell environment now, so it overlaps
    // startup; whenReady awaits the same promises. A no-op on Windows.
    void extendDarwinEnv()
    void extendLinuxEnv()
    app.on('second-instance', (_e, commandLine, _cwd, additionalData) => {
      // A notification relayed by a hook process: show it where the app already is.
      // Emphatically without showMainWindow() — a session on another desktop asking
      // for attention is not a reason to throw a window in front of what you are
      // doing. That is what the click is for.
      const relayed = notifyPayloadFrom(additionalData)
      if (relayed) {
        // With Argos on screen he says it in his bubble; otherwise the toast, as before.
        if (!tellCompanionAboutHook(relayed)) showHookNotification(relayed, () => openDeepLink(relayed.link))
        return
      }
      // Windows delivers `argos://` through a second launch's argv.
      const target = extractDeepLink(commandLine)
      if (target) {
        openSessionTarget(target)
        return
      }
      // `--toggle` (a hotkey launching the exe): a window already in front of you goes
      // away; one hidden in the tray, minimized or behind another window comes forward.
      if (hasToggleFlag(commandLine) && getMainWindow() && !mainWindowInactive()) {
        getMainWindow()!.minimize()
        return
      }
      showMainWindow()
      routeLaunchAction(extractLaunchAction(commandLine))
    })
  }
  // macOS hands protocol activations to the running app as an event rather than on
  // a second launch's argv, so both routes have to exist.
  app.on('open-url', (event, url) => {
    event.preventDefault()
    const target = parseDeepLink(url)
    if (target) openSessionTarget(target)
  })
}

/** Focus the window on a conversation a notification (or any `argos://` link) named. */
function openSessionTarget(target: SessionTarget): void {
  showMainWindow()
  sendToMainWindow('app:open-cc-session', target)
}

function openDeepLink(link: string): void {
  const target = link ? parseDeepLink(link) : null
  if (target) openSessionTarget(target)
  else showMainWindow()
}

// Turn a --folder / --new-chat launch (from the Explorer menu, Jump List, or CLI)
// into a new chat in the renderer. A folder path only rides along if it still exists;
// otherwise fall through to a plain new chat. sendToMainWindow tolerates a still-
// loading renderer, so this is safe to call before the window has finished loading.
function routeLaunchAction(action: LaunchAction | null): void {
  if (!action) return
  showMainWindow()
  if (action.type === 'folder' && fs.existsSync(action.path)) {
    sendToMainWindow('app:new-chat', action.path)
  } else {
    sendToMainWindow('app:new-chat')
  }
}

/**
 * The startup below threw. The hook roles exit; the app logs it and makes sure there is a
 * window to come back to (a failure before the tray existed would otherwise leave it holding
 * the lock with nothing on screen). If even that fails, say so and quit, which frees the lock.
 */
function startupFailed(err: unknown): void {
  appLog('error', `[main] startup failed (${role}):`, err)
  if (role !== 'app') {
    app.exit(1)
    return
  }
  try {
    const win = getMainWindow()
    if (!win || win.isDestroyed() || !getHasTray()) showMainWindow()
  } catch (e) {
    appLog('error', '[main] no window after the failed startup:', e)
    dialog.showErrorBox(t('main.startupFailed.title'), t('main.startupFailed.body', { path: appLogPath() }))
    app.exit(1)
  }
}

/** How long after the main window's page is ready the approvals toast is created. */
const TOAST_WARMUP_MS = 2000

app.whenReady().then(async () => {
  // The ops relay runs on its own from the top of this file; nothing here is for it.
  if (role === 'ops-relay') return
  // A second launch handed its argv to the running app and is quitting: nothing below is
  // for it (it would write the same userData, registry and ledger as the running one).
  if (role === 'duplicate') return
  // The hook roles end here. Nothing below this block runs in them: they must not
  // migrate userData, repair the CLI, or open a window.
  if (notifyMode) {
    // Matches build.appId — on Windows a toast is routed by it, so a hook process
    // that skipped this would post a notification the OS attributes to nothing.
    if (process.platform !== 'darwin') electronApp.setAppUserModelId('com.argos.app')
    if (notifyMode.kind === 'relay') {
      await runNotifyRelay()
      app.exit(0)
      return
    }
    if (notifyMode.kind === 'show') {
      runNotifyShow(notifyMode.payload)
      return
    }
    app.exit(0)
    return
  }
  // macOS: a Finder/Dock launch gets launchd's bare environment, so PATH lacks Homebrew,
  // nvm and the rest of what the user's shell sets up. Read it from the login shell
  // (started early, above) before anything resolves or spawns a CLI. Linux: the same for
  // what ~/.bashrc or ~/.zshrc add (nvm, fnm, volta, asdf). No-op on Windows.
  await Promise.all([extendDarwinEnv(), extendLinuxEnv()])
  // Must run before anything touches userData (ensureDirs and the load* calls below): the app
  // was previously named claude-gui, so Electron now points at a fresh, empty directory. See
  // migrate-userdata.ts — it's a copy, and it no-ops once the marker is in place.
  const dataImport = migrateUserDataDir(
    // The literal former name, not the current one — this is the directory we're importing FROM.
    path.join(app.getPath('appData'), 'claude-gui'),
    app.getPath('userData')
  )
  if (dataImport.detail) console.log(`[userdata] ${dataImport.detail}`)
  // Matches build.appId. Windows ties toast notifications and jumplist entries to this id, so
  // a value that disagrees with the installed app's identity silently misroutes both.
  if (process.platform !== 'darwin') electronApp.setAppUserModelId('com.argos.app')
  // `argos://session?…` — what a notification click follows. Registering it here (on
  // every launch, it is idempotent) is what lets a click start the app when it is
  // closed, which is the case the hook exists for. Not in dev: the registration is
  // machine-wide, and a dev launch taking it would send the installed app's
  // notification clicks to this checkout's electron.exe.
  if (!is.dev) app.setAsDefaultProtocolClient(PROTOCOL)
  ensureDirs()
  // Files an older version wrote with the default mode stop being readable by other local users.
  tightenSecretFiles(app.getPath('userData'))
  // The long prompts the last session wrote for its chats: their CLIs are gone.
  void clearPromptFiles()
  startSessionMigration()
  loadAuthState()
  loadAccounts()
  loadProviderAccounts()
  loadConfig()
  // Argos's saved conversations past their retention go now, whatever the switches say.
  assistantIpc.pruneOnStart()
  // Follow the OS's light/dark for `ui.mode === 'system'`. nativeTheme fires 'updated'
  // for more than that (accent colour, high-contrast), and it fires regardless of the
  // user's mode, so reresolveUiPrefs decides whether anything actually moved and only
  // then does this write to disk and repaint the windows.
  nativeTheme.on('updated', () => {
    const { ui, changed } = reresolveUiPrefs()
    if (changed) broadcastUiPrefs(ui)
  })
  // Bring the agent CLIs up to date when that is switched on (Settings, General). A few
  // seconds in, so it does not compete with the window coming up.
  // Only this run tells the user when something failed: after "Update now" the Settings row
  // is already on screen. The click opens Settings, General, where the reason is shown.
  if (getConfig().updateClis === true) {
    setTimeout(() => {
      void runCliUpdates().then(({ results }) => {
        // Announced once per set of failures: an install that needs sudo fails the same
        // way at every launch, and saying so each time is noise.
        const isNews = noteCliUpdateFailures(failureSignature(results))
        const notice = cliFailureNotice(results)
        if (!notice || !isNews) return
        showHookNotification(
          { title: t('main.cliUpdates.failed.title'), body: t(`main.${notice.key}`, notice.params), link: '', urgent: false },
          () => {
            showMainWindow()
            sendToMainWindow('app:open-view', 'settings/general')
          }
        )
      })
    }, 5000)
  }
  app.on('browser-window-created', (_, window) => optimizer.watchWindowShortcuts(window))
  // Before any window exists, so the default menu's clipboard accelerators never get a chance
  // to bind (see installApplicationMenu for why that matters to the terminals).
  installApplicationMenu()
  // Before the window, so no run of this session has started when it looks. Only the
  // instance that holds the lock writes the ledger.
  if (app.hasSingleInstanceLock()) closeInterruptedOpsRuns()
  // macOS and Linux announce a shutdown: end the live runs and quit without asking, before
  // a dialog could hold the shutdown up. (Windows sends no before-quit then: see session-end.)
  powerMonitor.on('shutdown', (e?: { preventDefault?: () => void }) => {
    noteSystemShutdown()
    if (terminalOpsSessions().size === 0) return
    e?.preventDefault?.()
    void guardedQuit(() => app.quit())
  })
  // Before any page loads, so none of them is ever answered by Electron's grant-all default.
  installMicrophonePermission()
  createWindow()
  // A Claude Code self-update that renamed the CLI but never wrote the replacement leaves every
  // launch failing with a raw shell error (most visibly in a chat terminal). Put it back before
  // anything tries to run it: right after createWindow, in the same synchronous stretch, so
  // the window's page starts loading first but nothing that starts a CLI (the page's IPC, the
  // timers and services set up below) can run before the repair is done.
  const cliRepair = repairClaudeCliIfBroken()
  if (cliRepair.detail) console.log(`[claude-cli] ${cliRepair.detail}`)
  // Fire and forget: builds the merged model catalog (bundled + models.json +
  // live discovery) and publishes it to config.ts, so pricing for a model we
  // only learn about at runtime is in place before the first turn is costed. The page's
  // own first read joins this pass rather than starting a second one.
  startPriceList()
  buildModelsCatalog().catch(() => {})
  // A click that started the app (rather than focusing a running one) arrives here,
  // on this launch's own argv. sendToMainWindow tolerates a renderer that is still
  // loading, so this is safe before the window has finished painting.
  const launchTarget = extractDeepLink(process.argv)
  if (launchTarget) openSessionTarget(launchTarget)
  // The approvals toast is created ahead of its first use, but after the main window's page
  // is ready rather than alongside it. ready-to-show, not show: a launch that starts hidden
  // in the tray is the one that needs the toast most. A request before then creates it
  // itself (toast.ts). The quick launcher is created on its first summon (overlay.ts).
  getMainWindow()?.once('ready-to-show', () => setTimeout(warmToastWindow, TOAST_WARMUP_MS))
  // No-op in dev (see updater.ts) — schedules its own delayed first check + interval.
  // The "update ready" click opens Settings, where the install button is; it never quits.
  initUpdater(sendToMainWindow, () => {
    showMainWindow()
    sendToMainWindow('app:open-view', 'settings/about')
  })
  const shortcut = registerOverlayShortcut(getConfig().system.overlayShortcut)
  setHasTray(!!createTray(
    {
      onShowMain: showMainWindow,
      onNewChat: () => {
        showMainWindow()
        sendToMainWindow('app:new-chat')
      },
      onToggleOverlay: toggleOverlay,
      onToggleCompanion: toggleCompanion,
      isCompanionVisible,
      onCompanionToday: showCompanionToday,
      onCompanionQuiet: setCompanionQuiet,
      companionQuietUntil,
      onQuit: () =>
        void guardedQuit(() => {
          setQuitting(true)
          app.quit()
        })
    },
    shortcut
  ))
  // Live plan usage: refresh in the background (initial fetch ~30s in, then every 10
  // minutes), push updates to the renderer, keep the tray tooltip current, and fire
  // threshold notifications from the main process so they surface while tray-resident.
  startPlanUsageWatcher({
    broadcast: (r) => sendToMainWindow('plan:update', r),
    showMain: showUsageView,
    tell: (a) =>
      tellCompanionPlan({ key: `plan:${a.accountKey}:${a.windowKey}`, account: a.account, pct: a.pct, detail: a.body })
  })
  // The companion: its windows are created on first show; the summon shortcut and the
  // reminder timer start now, and "stay on screen" puts the pet up straight away.
  installCompanionWindowHooks()
  registerCompanionShortcut(getConfig().companion.shortcut)
  registerVoiceShortcut(getConfig().companion.voice, getConfig().companion.voiceShortcut)
  // After the app's own shortcuts, so Argos's summon key never takes one of theirs.
  assistantIpc.syncWindows()
  startCompanion()
  // Keep the "run at login" entry (Windows registry, or the XDG autostart file on
  // Linux) in sync with config on every startup (covers the case where it was
  // changed outside this app, or the app was reinstalled or updated to a new
  // path). Skipped in dev — electron as the login target would register a path
  // that's meaningless outside this checkout.
  if (!is.dev) {
    setOpenAtLogin(getConfig().system.openAtLogin, ['--hidden'])
  }
  // Safety net: if startup visibility logic above skipped show() but the tray
  // failed to materialize (or is still spinning up), never strand the user with
  // no window and no tray to bring one back.
  setTimeout(() => {
    const mainWindow = getMainWindow()
    if (!getHasTray() && mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      mainWindow.show()
    }
  }, 1500)
  app.on('activate', () => showMainWindow())

  // Explorer context menu: re-register on every launch when enabled so the stored
  // exe path stays fresh across updates, and, independent of the toggle, clear the
  // entries left behind under the app's former name — one reg.exe run for both. Skip in
  // dev — electron.exe as the target would leave a checkout-specific command in the
  // user's registry.
  // Windows only (reg.exe): nothing to register or clean up on macOS.
  if (!is.dev && process.platform !== 'darwin') {
    void syncExplorerContextMenu(getConfig().system.explorerContextMenu ? true : undefined, {
      removeLegacy: true
    })
  }

  // Windows Jump List (recent projects + New terminal), refreshed on save below.
  if (process.platform !== 'darwin') refreshJumpList()

  // A --folder / --new-chat first launch (Explorer menu or Jump List while the app
  // wasn't already running): route it once the window exists. sendToMainWindow defers
  // until the renderer has loaded.
  routeLaunchAction(extractLaunchAction(process.argv))
}).catch(startupFailed)

app.on('window-all-closed', () => {
  killAllTerminals()
  endAllTerminalOps('the terminals were closed')
  remoteShellKillAll()
  stopAllForwards()
  sftpDisconnectAll()
  if (!getHasTray() && process.platform !== 'darwin') app.quit()
})

app.on('before-quit', (e) => {
  // Cmd+Q, the app menu, a second instance's quit: anything that did not come through
  // guardedQuit is stopped here and asked the same way, then quits again.
  if (quitNeedsGuard()) {
    e.preventDefault()
    void guardedQuit(() => app.quit())
    return
  }
  quitCleared = false
  setQuitting(true)
  killAllTerminals()
  remoteShellKillAll()
  // Before the ssh sessions go: an ops exec ended by the disconnect would otherwise read
  // as a dropped connection rather than an abort.
  abortOpsExecs('app quit')
  endAllTerminalOps('app quit')
  void stopOpsBridge()
  stopAllForwards()
  sftpDisconnectAll()
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  stopCompanion()
  disposeVoice()
})

// ─── Quit guard ──────────────────────────────────────────────
//
// A quit with an intervention live (or a chat working) asks first, and a confirmed one ends
// the runs properly (abort, run.end, the upload sweep) before the terminals and SSH sessions
// go, instead of leaving that to race the exit. Every quit path calls guardedQuit;
// before-quit catches the ones that do not (Cmd+Q, the app menu).

// The operator said quit (or nothing needed asking) and the runs were ended: the before-quit
// that follows goes ahead and takes it. Dropped after a while in case that quit never came
// (an update that could not install), so a later quit asks again.
let quitCleared = false
// A confirm or a drain in progress: a second Quit meanwhile is not a second dialog.
let quitGuardBusy = false
// The OS is shutting down or logging off: never ask then, only end the runs.
let systemShuttingDown = false
/** How long a quit waits for live runs to log run.end and sweep their uploads. */
const QUIT_DRAIN_MS = 5000

/** The OS said it is shutting down. Forgotten after a minute: another app may cancel it. */
function noteSystemShutdown(): void {
  systemShuttingDown = true
  setTimeout(() => (systemShuttingDown = false), 60_000)
}

/** Each live ops run's servers, as the confirm names them. */
function quitLiveRuns(): string[][] {
  return [...terminalOpsSessions().values()]
    .filter((s) => !s.ctx.ended)
    .map((s) =>
      liveRunServers({
        runbook: s.ctx.runbook.ref.name,
        hosts: [...s.ctx.hosts.byId.values()].map((h) => h.host),
        ...(s.ctx.scope?.kind === 'host' ? { scopeHostId: s.ctx.scope.hostId } : {}),
        approvedHostIds: [...s.ctx.approvedHosts]
      })
    )
}

/** Chat terminals whose CLI is working; an intervention's terminal is counted as its run. */
function quitBusyChats(): number {
  return busyTerminals().filter((id) => !terminalOpsSessions().has(id)).length
}

function quitNeedsGuard(): boolean {
  return (
    quitDecision({
      liveRuns: quitLiveRuns().length,
      busyChats: quitBusyChats(),
      confirmed: quitCleared,
      systemShutdown: systemShuttingDown
    }) !== 'proceed'
  )
}

/**
 * End every live ops run as aborted and wait, at most QUIT_DRAIN_MS, for each to log run.end
 * and sweep its uploads. Before the SSH sessions go: the sweep needs them, and an exec ended
 * by a disconnect would read as a dropped connection rather than an abort.
 */
async function drainTerminalOps(reason: string): Promise<void> {
  abortOpsExecs(reason)
  const ends = [...terminalOpsSessions().keys()].map((id) => endTerminalOps(id, { ok: false, aborted: true, error: reason }))
  let timer: NodeJS.Timeout | undefined
  await Promise.race([Promise.allSettled(ends), new Promise((resolve) => (timer = setTimeout(resolve, QUIT_DRAIN_MS)))])
  clearTimeout(timer)
}

/**
 * Quit through `doQuit`, asking first when an intervention or a working chat would be cut
 * off (a native confirm, "stay" the default) and ending the live runs before. False when
 * the operator chose to stay, or a confirm was already open. `confirmed`: the operator
 * already chose this quit elsewhere, so only the runs are ended.
 */
async function guardedQuit(doQuit: () => void, opts: { confirmed?: boolean } = {}): Promise<boolean> {
  if (quitGuardBusy) return false
  quitGuardBusy = true
  try {
    const runs = quitLiveRuns()
    const chats = quitBusyChats()
    const decision = quitDecision({
      liveRuns: runs.length,
      busyChats: chats,
      confirmed: quitCleared || opts.confirmed === true,
      systemShutdown: systemShuttingDown
    })
    if (decision === 'ask') {
      const text = quitConfirmText(t, runs, chats)
      const box = {
        type: 'warning' as const,
        title: text.title,
        message: text.message,
        detail: text.detail,
        buttons: text.buttons,
        defaultId: 0,
        cancelId: 0,
        noLink: true
      }
      // Not parented to a window in the tray or minimized: a sheet on it would not be seen.
      const mainWindow = getMainWindow()
      const win = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized() ? mainWindow : null
      const { response } = win ? await dialog.showMessageBox(win, box) : await dialog.showMessageBox(box)
      if (response !== 1) {
        // Whatever set it on the way here (a closing window, the tray), this is no quit.
        setQuitting(false)
        return false
      }
    }
    if (decision !== 'proceed') await drainTerminalOps('app quit')
  } finally {
    quitGuardBusy = false
  }
  // Outside the busy window: app.quit() emits before-quit at once, which must see it clear.
  quitCleared = true
  setTimeout(() => (quitCleared = false), 10_000)
  doQuit()
  return true
}

/**
 * At startup, close the runs the app left open when it last quit, crashed or was killed:
 * each gets a run.end as interrupted, so history and resume see it ended rather than
 * running forever. Before the window exists, so no run of this process has
 * started yet; the live check stays as a guard all the same.
 */
function closeInterruptedOpsRuns(): void {
  const isLive = (runId: string): boolean => [...terminalOpsSessions().values()].some((s) => s.runId === runId)
  void getOpsLedger()
    .closeInterruptedRuns(isLive)
    .then((r) => {
      if (!r.ok) console.warn(`[ops] could not close interrupted runs: ${r.error}`)
      else if (r.closed.length) console.log(`[ops] closed ${r.closed.length} run(s) left open by the last session`)
    })
}

// ─── IPC: every handler main answers, registered once ────────────────

// Set by registerAllIpc; read only after it ran: in whenReady, and through the getters below.
let assistantIpc: AssistantIpcHandle

/**
 * Every module's handlers and the sinks set with them, in the order they always
 * registered. Called once, as this file finishes loading, so before whenReady; never in the
 * hook roles or the ops relay (ipc-registration-pure.ts), which open no window.
 */
function registerAllIpc(): void {
  // First: the handlers below that serve the main window only (window-trust-pure.ts) check
  // who calls them, whichever module registers them.
  guardRegistrar(ipcMain, senderWindowKind, serverWindowHost)

  // ─── The main window (main-window.ts) ───────────────────────────────────────────

  // Its own chrome's handlers (overlay, toast, pop-outs, title bar), and what its close and
  // focus need from the quit guard and the approvals toast, which stay here.
  registerMainWindowIpc({
    onFocus: withdrawToastApprovals,
    quitNeedsGuard,
    guardedQuit,
    noteSystemShutdown,
    drainTerminalOps
  })

  // ─── Companion IPC (companion-ipc.ts) ──────────────────────────────────────────

  registerCompanionIpc({ isOpsTerminal, claudeSessionsByTerminal, openDeepLink, chatName })

  // ─── Companion dictation and the microphone (voice-ipc.ts) ─────────────────────

  // A getter: assistantIpc is created below, and the handlers only ask for it once they run.
  registerVoiceIpc({ assistant: () => assistantIpc })

  // ─── Updater, dev instance, profile, auth and accounts (app-ipc.ts) ─────────────

  registerAppIpc({ guardedQuit })

  // ─── Ops runs, their ledger and reports, and ops from the terminal (ops-ipc.ts) ──

  registerOpsIpc({ requestToolApproval, requestOpsSecret, requestOpsOperator })

  // ─── Approvals, sudo passwords and asks of ops runs (ops-prompts.ts) ───────────

  registerOpsPromptsIpc({ tellCompanionOpsWaiting, pendingHostSecretRequests })

  // ─── SSH hosts, credentials, groups, tunnels, VPNs and host keys (ssh-ipc.ts) ───

  registerSshIpc({ getOpsLedger, opsOperator })

  // ─── A Remote Session's files, containers and shell (remote-session-ipc.ts) ──────

  registerRemoteSessionIpc()

  // ─── WSL, project names, git, files and the clipboard (local-ipc.ts) ──────────

  registerLocalIpc()

  // ─── Config, the agent CLIs' updates and the notify hook (config-ipc.ts) ───────

  // A getter: assistantIpc is created below, and the handlers only ask for it once they run.
  registerConfigIpc({ assistant: () => assistantIpc })

  // ─── Argos, the assistant (labs) ──────────────────────────────────────────────
  // Its questions, its stop and its settings: assistant-ipc.ts, fed what main holds.
  assistantIpc = registerAssistantIpc({
    assistantDir: () => path.join(app.getPath('userData'), 'assistant'),
    getOpsLedger,
    sessionsDir: sessionsDir(),
    listTerminals,
    busyTerminals,
    waitingTerminals,
    pendingApprovals,
    pendingOperatorAsks,
    listHosts,
    companionStore,
    currentLanguage,
    buildSubprocessEnv,
    isMainWindow: (sender) => {
      const mainWindow = getMainWindow()
      return !!mainWindow && !mainWindow.isDestroyed() && sender === mainWindow.webContents
    },
    showMainOnAssistant: () => {
      showMainWindow()
      sendToMainWindow('app:open-view', 'assistant')
    },
    openIntentInMain: (intent) => {
      showMainWindow()
      sendToMainWindow('assistant:intent', intent)
    },
    applyCompanionIntent,
    applyPlannerIntent,
    takenShortcuts: () => [overlayShortcut(), companionShortcut(), companionVoiceShortcut()],
    // The summon window (4.5) and the mini orb (4.6): nothing is made until the gate and the
    // prefs ask for it. The orb keeps its place in userData/assistant/window.json.
    windows: createAssistantWindows({ assistantDir: () => path.join(app.getPath('userData'), 'assistant') }),
    // Push-to-talk (phase 6) transcribes with the companion's dictation, on this computer.
    voice: { transcribe, prepare: prepareVoice }
  })

  // ─── Claude Code data, chats' threads, tags and MCP (cc-ipc.ts) ────────────────

  registerCcIpc({ busyProjectPaths })

  // ─── Terminal (embedded PTY) (terminal-ipc.ts) ──────────────────────────────

  registerTerminalIpc({ endTerminalOps, liveOpsFor, forgetTerminalAlert, companionTerminalIdle, sessionsDir })

  // ─── Planner, sprints, standups and the backlog backfill (planner-ipc.ts) ───────

  registerPlannerIpc({ companionSprintChanged })

  // ─── Sessions: the app's chat records (sessions-ipc.ts) ─────────────────────────

  registerSessionsIpc()
}

if (registersIpc(notifyMode, opsMcpMode)) registerAllIpc()
