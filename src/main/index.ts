// First, before anything reads userData: dev moves it aside. See dev-instance.ts.
import { isDevInstance } from './dev-instance'
import { app, ipcMain, dialog, Notification, globalShortcut, Menu, MenuItemConstructorOptions, clipboard, nativeTheme, powerMonitor, session, shell, systemPreferences } from 'electron'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { resolvePolicy } from './ai-policy'
import { getEngine } from './providers/registry'
import { collectText } from './providers/collect'
import { buildPrompt } from './headless-prompt'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { randomUUID } from 'crypto'
import {
  loadAuthState,
  buildSubprocessEnv
} from './auth'
import { loadConfig, getConfig, reresolveUiPrefs, noteCliUpdateFailures, opsDir, opsDirsView, providerFor } from './config'
import { buildModelsCatalog } from './models-catalog'
import { runCliUpdates } from './cli-updates'
import { cliFailureNotice, failureSignature } from './cli-updates-pure'
import {
  localTranscriptExists
} from './claude-data'
import {
  listMcpServers,
  mcpServersForProject
} from './mcp'
import { getWeek, saveWeek, WeekPlan } from './planner'
import { listSprints, loadSprints, saveSprint, deleteSprint, Sprint } from './sprints'
import {
  BackfillKind,
  buildBacklogBackfillPrompt,
  buildProjectProbePrompt,
  filterBackfillRows
} from './sprint-backfill-pure'
import {
  BACKFILL_TIMEOUT_MS,
  PLANNER_ASSIST_TIMEOUT_MS,
  STANDUP_TIMEOUT_MS,
  backfillRunRequest,
  forgeReadToolNames,
  forgeServerConfig,
  remoteForPrompt,
  withTimeout,
  wslBackfillCwd
} from './sprint-backfill-run-pure'
import { Forge, forgeFromRemote, pickForgeServer } from './forge-pure'
import {
  getLog,
  getRemoteUrl
} from './git'
import {
  listHosts
} from './ssh'
import { isLabsOn } from './labs'
import { labsActionAllowed } from './labs-pure'
import {
  sftpDisconnectAll
} from './sftp'
import {
  remoteShellKillAll
} from './remote-shell'
import {
  stopAllForwards
} from './port-forwards'
import { runWslOneShot, uncToWslPath } from './wsl'
import { createLedger, RUN_LIST_MAX, type OpsLedger, type OpsReportKind } from './ops-audit'
import { earlierRunsInScope } from './ops-tools'
import { handoverFileName } from './ops-handover-pure'
import { reportFileName } from './ops-report-pure'
import { writeClientFileAtRunEnd, writeNewReportFile } from './ops-report-file'
import { foldNotes } from './ops-notes-pure'
import { createExecutor, createSshBackend, type OpsExecutor } from './ops-exec'
import { createFakeBackend } from './ops-backend-fake'
import { loadRunbook, loadRunbookOnBase, readScript, scanRunbookLibrary } from './ops-runbook'
import { builtinRunbookDir } from './ops-builtin'
import { baseProposal, issueUrl, type BaseProposal } from './ops-proposal-pure'
import { summarizePolicy } from './ops-policy-pure'
import { interventionPrompt, referenceLine } from './ops-scope-pure'
import {
  bridgeSessionFor,
  finishOpsRun,
  listOperatorScripts,
  openOpsSession,
  type ApprovalOpsContext,
  type OpsRunContext,
  type OpsSession
} from './ops-session'
import { newOpsToken, registerToken, revokeToken, startOpsBridge, stopOpsBridge } from './ops-bridge'
import { anySignal } from './ops-exec-pure'
import { removeOpsMcpConfig, writeOpsMcpConfig } from './ops-mcp-config'
import { opsRelayCommand, type OpsCli } from './ops-mcp-config-pure'
import { OPS_MCP_FLAG, runOpsRelay } from './ops-relay'
import { OPS_MAX_TIMEOUT_MS } from './ops-types'
import {
  loadAccounts,
  accountConfigDir
} from './accounts'
import { repairClaudeCliIfBroken } from './claude-cli'
import { migrateUserDataDir } from './migrate-userdata'
import {
  loadProviderAccounts,
  providerAccountEnv
} from './provider-accounts'
import {
  busyTerminals,
  waitingTerminals,
  createTerminal,
  writeTerminal,
  resizeTerminal,
  killTerminal,
  listTerminals,
  startCliInTerminal,
  agyModeForTerminal,
  killAllTerminals,
  setTerminalSecretHintSink,
  terminalSendSecret
} from './terminal'
import { createOverlayWindow, toggleOverlay, registerOverlayShortcut, overlayShortcut } from './overlay'
import { createToastWindow, showToast, hideToast, sendToToast } from './toast'
import { refreshPopoutTitle } from './chat-popout'
import { noteTerminalBusy } from './run-indicators-pure'
import { createTray, quietUntilLabel, refreshTrayMenu } from './tray'
import { companionStore, normalizeTodo } from './companion-store'
import { registerAssistantIpc } from './assistant-ipc'
import type { CompanionIntent, PlannerIntent } from './assistant-proposals-pure'
import { moveSprintItem, plannerDayIndex, withPlannerTask } from '../shared/assistant-planner'
import { remindAtFor, todoFromAdd, withReminder } from './assistant-todo-pure'
import { createAssistantWindows } from './assistant-window'
import { exportNote, removeExport, vaultInfo } from './companion-obsidian'
import { startCompanionScheduler, type CompanionScheduler } from './companion-scheduler'
import { snooze, type DueReminder, type SnoozeOption } from './companion-schedule-pure'
import { parseCapture, remindersForWhen } from './companion-nlu-pure'
import { nextTodo } from './companion-repeat-pure'
import {
  TERMINAL_ALERT_MS,
  TERMINAL_STALE_MS,
  chatSessionId,
  hookKey,
  isEmbeddedKey,
  shouldTell,
  terminalKey
} from './companion-terminal-pure'
import { buildWhenPrompt, MODEL_TIMEOUT_MS, needsModel, parsedFromModel } from './companion-nlu-gate-pure'
import { buildExplainPrompt, cleanExplanation, explainArgv, explainCacheKey, type OpsExplainLanguage } from './ops-explain-pure'
import { listForView, planCapture, todayQuery } from './companion-capture-pure'
import { isQuiet, parseQuietCommand, tomorrowAt } from './companion-quiet-pure'
import { isSaveThisCommand, parseSpanCommand } from './companion-focus-pure'
import { weekSummary, weekSummaryDue } from './companion-week-pure'
import { QUNS, userNotificationState } from './companion-win32'
import { activeSprint, activeSprintView, linkedItem, promote, sprintLinks, unlink, withSprintDone } from './companion-promote-pure'
import {
  closeBubble,
  companionShortcut,
  companionVoiceShortcut,
  currentBubble,
  currentPetFacing,
  currentPetState,
  endPetDrag,
  hideCompanion,
  isCompanionBubble,
  isCompanionVisible,
  isSystemQuiet,
  openBubble,
  setSystemQuiet,
  petThePet,
  popupPetMenu,
  registerCompanionShortcut,
  registerVoiceShortcut,
  sendToBubble,
  setBubbleSize,
  setCaptureThinking,
  setCompanionWindowHooks,
  setPetState,
  setVoicePhase,
  showCompanion,
  startPetDrag,
  throwBall,
  toggleCompanion
} from './companion-window'
import type { CompanionCaptureResult, CompanionList, CompanionPrefs, CompanionPromoteResult, CompanionPlanAlert, CompanionTerminalAlert, CompanionTodo, CompanionStateView, CompanionVoicePhase, CompanionWeekSummary, ParsedCapture } from './companion-types'
import { MAX_CLIP_BYTES } from './companion-voice-pure'
import { micAllowedFor, type MicSurface } from './assistant-speech-pure'
import { cancelVoiceInstall, disposeVoice, installVoiceModels, prepareVoice, setVoiceProgressListener, transcribe, voiceStatus } from './companion-voice'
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
  microphoneAccessFromStatus,
  microphoneSettingsUrl,
  type MicrophoneAccess
} from './main-window-pure'
import { readJsonFile } from './json-file'
import {
  PROTOCOL,
  SessionTarget,
  type NotifyPayload,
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
  chatInView,
  createWindow,
  flagAttention,
  getHasTray,
  getMainWindow,
  installApplicationMenu,
  mainWindowInactive,
  notifyCompanion,
  registerMainWindowIpc,
  send,
  sendToMainWindow,
  setHasTray,
  setQuitting,
  showMainWindow,
  updateRunIndicators
} from './main-window'
import { registerLocalIpc } from './local-ipc'
import { registerAppIpc } from './app-ipc'
import { registerCcIpc } from './cc-ipc'
import { broadcastUiPrefs, registerConfigIpc } from './config-ipc'
import { chatName, ensureDirs, registerSessionsIpc, sessionsDir, startSessionMigration } from './sessions-ipc'
import { pendingHostSecretRequests, registerSshIpc } from './ssh-ipc'
import { registerRemoteSessionIpc } from './remote-session-ipc'
import { buildAssistPrompt, buildStandupPrompt, extractJson, type PlannerAssistMode } from './planner-ai-pure'
import { isBuiltinRunbookPath, isRunId, parseIntervention, type OpsIntervention } from './ops-intervention-pure'

// Before anything spawns a CLI: a desktop launcher hands Linux apps the session PATH,
// which often lacks where claude, codex and gemini are installed.
extendLinuxPath()

// The companion's reminder timer; started after ready, stopped on will-quit.
let companionScheduler: CompanionScheduler | null = null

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
if (!notifyMode && !opsMcpMode) {
  if (!app.requestSingleInstanceLock()) {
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

// Terminals whose CLI is working right now, fed from terminal:create's onBusy (plan H5).
// They drive the out-of-window indicators: taskbar progress and the attention
// badge. (Not `busyTerminals`: that is terminal.ts's own list, which the renderer
// seeds itself from.)
const busyTerminalSet = new Set<string>()

/** What the taskbar progress bar counts. */
function runsInFlight(): number {
  return busyTerminalSet.size
}

// Pending toast approvals by id, so the toast stays up until the last one clears.
const toastApprovals = new Set<string>()

// Resolve an approval everywhere: prune the toast's pending set, tell BOTH windows
// to drop it (whichever UI didn't answer), and hide the toast once none remain.
function resolveApprovalEverywhere(approvalId: string): void {
  toastApprovals.delete(approvalId)
  sendToMainWindow('approval:resolved', approvalId)
  sendToToast('approval:resolved', approvalId)
  if (toastApprovals.size === 0) hideToast()
}

// The user came back to the main window, which already holds every pending approval (its
// modal or plan sheet got each request when it was made). A toast over the app asking the
// same thing is noise: withdraw it, from the toast only, and leave the requests pending.
function withdrawToastApprovals(): void {
  if (toastApprovals.size === 0) return
  for (const id of toastApprovals) sendToToast('approval:resolved', id)
  toastApprovals.clear()
  hideToast()
}

app.whenReady().then(async () => {
  // The ops relay runs on its own from the top of this file; nothing here is for it.
  if (opsMcpMode) return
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
  startSessionMigration()
  loadAuthState()
  // A Claude Code self-update that renamed the CLI but never wrote the replacement leaves every
  // launch failing with a raw shell error (most visibly in a chat terminal). Put it back before
  // anything tries to run it.
  const cliRepair = repairClaudeCliIfBroken()
  if (cliRepair.detail) console.log(`[claude-cli] ${cliRepair.detail}`)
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
  // Fire and forget: builds the merged model catalog (bundled + models.json +
  // live discovery) and publishes it to config.ts, so pricing for a model we
  // only learn about at runtime is in place before the first turn is costed.
  buildModelsCatalog().catch(() => {})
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
    if (terminalOps.size === 0) return
    e?.preventDefault?.()
    void guardedQuit(() => app.quit())
  })
  createWindow()
  // A click that started the app (rather than focusing a running one) arrives here,
  // on this launch's own argv. sendToMainWindow tolerates a renderer that is still
  // loading, so this is safe before the window has finished painting.
  const launchTarget = extractDeepLink(process.argv)
  if (launchTarget) openSessionTarget(launchTarget)
  createOverlayWindow()
  createToastWindow()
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
  setCompanionWindowHooks({
    onVisibilityChanged: refreshTrayMenu,
    onBubbleClosed: showNextCompanionAlert,
    hasPendingAlerts: () => companionAlerts.length > 0
  })
  registerCompanionShortcut(getConfig().companion.shortcut)
  registerVoiceShortcut(getConfig().companion.voice, getConfig().companion.voiceShortcut)
  // After the app's own shortcuts, so Argos's summon key never takes one of theirs.
  assistantIpc.syncWindows()
  installMicrophonePermission()
  // Still muted from before the restart: he comes up with the crescent.
  if (companionQuietUntil() !== null) setPetState('shh')
  if (getConfig().companion.stayOnScreen) showCompanion()
  companionScheduler = startCompanionScheduler({
    store: companionStore(),
    deliver: (items) => queueCompanionAlerts(items.map((reminder) => ({ mode: 'reminder', reminder }))),
    deliverCatchUp: (reminders, reason) => queueCompanionAlerts([{ mode: 'catchup', reminders, reason }]),
    // Ran out (or was switched off): he sits up, and the tray and panel stop saying "quiet".
    // What it held back is delivered right after, in the same tick.
    onDndLifted: () => {
      if (currentPetState() === 'shh') setPetState('idle')
      refreshTrayMenu()
      companionChanged()
      showNextCompanionAlert()
    }
  })
  // Friday from five on (plan §13.3, T1): the week in one line, once.
  setInterval(checkWeekSummary, 60_000)
  checkWeekSummary()
  startSystemQuietWatcher()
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
})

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
  opsExecutor?.abortAll('app quit')
  endAllTerminalOps('app quit')
  void stopOpsBridge()
  stopAllForwards()
  sftpDisconnectAll()
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  companionScheduler?.stop()
  disposeVoice()
})

// ─── Quit guard (PROD-13, ARCH-01) ──────────────────────────────────────────────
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
  return [...terminalOps.values()]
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
  return busyTerminals().filter((id) => !terminalOps.has(id)).length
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
  opsExecutor?.abortAll(reason)
  const ends = [...terminalOps.keys()].map((id) => endTerminalOps(id, { ok: false, aborted: true, error: reason }))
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
 * running forever (ARCH-01). Before the window exists, so no run of this process has
 * started yet; the live check stays as a guard all the same.
 */
function closeInterruptedOpsRuns(): void {
  const isLive = (runId: string): boolean => [...terminalOps.values()].some((s) => s.runId === runId)
  void getOpsLedger()
    .closeInterruptedRuns(isLive)
    .then((r) => {
      if (!r.ok) console.warn(`[ops] could not close interrupted runs: ${r.error}`)
      else if (r.closed.length) console.log(`[ops] closed ${r.closed.length} run(s) left open by the last session`)
    })
}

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

// ─── Companion IPC (companion-window.ts) ────────────────────────────────────────

/** What the pet has to say, one bubble at a time; a bubble already open is never cut off. */
type CompanionAlert =
  | { mode: 'reminder'; reminder: DueReminder }
  | { mode: 'catchup'; reminders: DueReminder[]; reason: 'launch' | 'dnd' }
  /** `at`: when it was queued, so one that waited behind reminders too long is dropped. */
  | { mode: 'terminal'; alert: CompanionTerminalAlert; at: number }
  | { mode: 'plan'; alert: CompanionPlanAlert }
  | { mode: 'week'; summary: CompanionWeekSummary }
const companionAlerts: CompanionAlert[] = []
/** The todo whose reminder bubble is up, so done/snooze/dismiss on it moves the queue on. */
let companionReminderId: string | null = null

function queueCompanionAlerts(alerts: CompanionAlert[]): void {
  // Reminders go ahead of every queued terminal alert; those keep their order behind.
  for (const a of alerts) {
    const firstTerminal = a.mode === 'terminal' ? -1 : companionAlerts.findIndex((q) => q.mode === 'terminal')
    if (firstTerminal >= 0) companionAlerts.splice(firstTerminal, 0, a)
    else companionAlerts.push(a)
  }
  try {
    // A reminder does not wait behind word of a terminal: that bubble gives way, and the
    // bubble-closed hook puts the reminder up.
    if (alerts.some((a) => a.mode !== 'terminal') && currentBubble()?.mode === 'terminal') closeBubble()
    showNextCompanionAlert()
  } catch (e) {
    // No pet window (it failed to create): fall back to plain notifications.
    console.error('[companion] could not show the bubble:', e)
    notifyQueuedAlerts()
  }
}

// ─── Terminal alerts (companion-terminal-pure.ts, plan §7 item 3) ───────────────

/** Per embedded terminal, the Claude session it runs, so a hook about it lands on its key. */
const terminalClaudeSessions = new Map<string, string>()
/** What the pet already said about each chat this turn; cleared when it gets busy again. */
const toldTerminals = new Map<string, CompanionTerminalAlert['kind']>()
/** What "Abrir" does, per alert key. */
const terminalOpeners = new Map<string, () => void>()
let terminalAlertTimer: ReturnType<typeof setTimeout> | null = null

/** On, the pet up and not quiet. Hidden or quiet, he does not pop up for a terminal. */
function companionTakesTerminalAlerts(): boolean {
  return getConfig().companion.terminalAlerts && isCompanionVisible() && companionQuietUntil() === null && !isSystemQuiet()
}

// ─── Windows' own quiet (plan §13.3, V) ─────────────────────────────────────────

const SYSTEM_QUIET_POLL_MS = 5000
/** Focus Assist's quiet hours, a busy app, a full-screen game or a presentation. */
const QUIET_STATES = new Set<number>([QUNS.BUSY, QUNS.RUNNING_D3D_FULL_SCREEN, QUNS.PRESENTATION_MODE, QUNS.QUIET_TIME, QUNS.APP])
/** The screen is full: a bubble would be over a game or a slide, so reminders go as notifications. */
const FULL_SCREEN_STATES = new Set<number>([QUNS.RUNNING_D3D_FULL_SCREEN, QUNS.PRESENTATION_MODE, QUNS.APP])
let screenIsFull = false

/** Every few seconds, Windows' word on notifications; with the preference off, nothing is asked. */
function startSystemQuietWatcher(): void {
  const tick = (): void => {
    if (!getConfig().companion.focusAssist) {
      screenIsFull = false
      setSystemQuiet(false)
      return
    }
    const state = userNotificationState()
    const quiet = state !== null && QUIET_STATES.has(state)
    screenIsFull = state !== null && FULL_SCREEN_STATES.has(state)
    const was = isSystemQuiet()
    setSystemQuiet(quiet)
    // Lifted: what waited comes out.
    if (was && !quiet) showNextCompanionAlert()
  }
  setInterval(tick, SYSTEM_QUIET_POLL_MS)
  tick()
}

/** Queued reminders, catch-ups, plan and week alerts as plain notifications (the pet cannot say them). */
function notifyQueuedAlerts(): void {
  for (const a of companionAlerts.splice(0)) {
    if (a.mode === 'terminal') continue
    if (a.mode === 'plan') {
      notifyCompanion(a.alert.account, a.alert.detail)
      continue
    }
    if (a.mode === 'week') {
      const { done, late, open } = a.summary
      notifyCompanion(t('main.companion.week.title'), t('main.companion.week.body', { done, late, open }))
      continue
    }
    for (const r of a.mode === 'reminder' ? [a.reminder] : a.reminders) notifyCompanion(r.title, '')
  }
}

/**
 * Have the pet say a terminal alert. False when he is not taking them, so the caller does
 * what it did before (the toast). True also when it was skipped as already said.
 */
function tellCompanionTerminal(alert: CompanionTerminalAlert, open: () => void): boolean {
  if (!companionTakesTerminalAlerts()) return false
  // Only an embedded chat is deduped: nothing ever clears what was said about one outside
  // Argos, so it would go quiet for good after its first word.
  if (isEmbeddedKey(alert.key)) {
    if (!shouldTell(toldTerminals.get(alert.key), alert.kind)) return true
    toldTerminals.set(alert.key, alert.kind)
  }
  terminalOpeners.set(alert.key, open)
  const up = currentBubble()
  if (up?.mode === 'terminal' && up.payload.alert.key === alert.key) {
    showTerminalBubble(alert)
    return true
  }
  const entry: CompanionAlert = { mode: 'terminal', alert, at: Date.now() }
  const i = companionAlerts.findIndex((a) => a.mode === 'terminal' && a.alert.key === alert.key)
  if (i >= 0) companionAlerts[i] = entry
  else companionAlerts.push(entry)
  showNextCompanionAlert()
  return true
}

/** Up without focus, and gone on its own after TERMINAL_ALERT_MS if nobody answers. */
function showTerminalBubble(alert: CompanionTerminalAlert): void {
  setPetState('alert')
  openBubble({ mode: 'terminal', payload: { alert } })
  if (terminalAlertTimer) clearTimeout(terminalAlertTimer)
  terminalAlertTimer = setTimeout(() => {
    terminalAlertTimer = null
    const up = currentBubble()
    if (up?.mode === 'terminal' && up.payload.alert.key === alert.key) closeBubble()
  }, TERMINAL_ALERT_MS)
}

/** The chat got busy again (you answered it): what was said about its last turn is stale. */
function forgetTerminalAlert(key: string): void {
  toldTerminals.delete(key)
  terminalOpeners.delete(key)
  for (let i = companionAlerts.length - 1; i >= 0; i--) {
    const a = companionAlerts[i]
    if (a.mode === 'terminal' && a.alert.key === key) companionAlerts.splice(i, 1)
  }
  const up = currentBubble()
  if (up?.mode === 'terminal' && up.payload.alert.key === key) closeBubble()
}

// ─── Plan alerts (plan-alerts-pure.ts decides the 85 % / 95 % thresholds) ───────

/** On, the pet up and not quiet. Otherwise the plan watcher shows its notification. */
function companionTakesPlanAlerts(): boolean {
  return getConfig().companion.planAlerts && isCompanionVisible() && companionQuietUntil() === null
}

/**
 * Have the pet say a plan threshold alert. False when he is not taking them, so the watcher
 * shows the notification. It waits ahead of terminal alerts, is never stale, and stays up
 * until answered (it matters, like a reminder).
 */
function tellCompanionPlan(alert: CompanionPlanAlert): boolean {
  if (!companionTakesPlanAlerts()) return false
  const up = currentBubble()
  if (up?.mode === 'plan' && up.payload.alert.key === alert.key) {
    openBubble({ mode: 'plan', payload: { alert } })
    return true
  }
  // The same window crossing again (85 % then 95 %): the newer number replaces the queued one.
  const i = companionAlerts.findIndex((a) => a.mode === 'plan' && a.alert.key === alert.key)
  if (i >= 0) {
    companionAlerts[i] = { mode: 'plan', alert }
    showNextCompanionAlert()
  } else {
    queueCompanionAlerts([{ mode: 'plan', alert }])
  }
  return true
}

/** The main window on the usage view: a plan notification's click and the bubble's "Abrir". */
function showUsageView(): void {
  showMainWindow()
  sendToMainWindow('app:open-view', 'usage')
}

function openChat(sessionId: string): void {
  showMainWindow()
  sendToMainWindow('app:open-session', sessionId)
}

/**
 * An embedded chat finished its turn, or its CLI asked for you (OSC 9). Said only while
 * the main window is away: looking at Argos, you see the chat's own dot.
 */
function companionTerminalIdle(terminalId: string, kind: CompanionTerminalAlert['kind']): void {
  const sessionId = chatSessionId(terminalId)
  // A chat in view, in the main window or its own pop-out, shows its own dot.
  if (!sessionId || chatInView(terminalId)) return
  tellCompanionTerminal({ key: terminalKey(terminalId), kind, title: chatName(sessionId), detail: '', ops: isOpsTerminal(terminalId) }, () =>
    openChat(sessionId)
  )
}

/** A terminal running an ops intervention right now (plan §13.3, T3). */
function isOpsTerminal(terminalId: string): boolean {
  const ops = terminalOps.get(terminalId)
  return !!ops && !ops.ctx.ended
}

/**
 * An ops run asked for the operator (a secret, a command to run by hand): with the main
 * window away, the pet says the intervention needs you. The ops session id is the
 * terminal's id (openTerminalOps), so the alert lands on that chat's key.
 */
function tellCompanionOpsWaiting(terminalId: string, detail: string): void {
  const sessionId = chatSessionId(terminalId)
  if (!sessionId || !mainWindowInactive()) return
  tellCompanionTerminal({ key: terminalKey(terminalId), kind: 'waiting', title: chatName(sessionId), detail, ops: true }, () => openChat(sessionId))
}

/** A Claude Code hook notification, for the pet to say. False: show the toast as before. */
function tellCompanionAboutHook(p: NotifyPayload): boolean {
  const target = p.link ? parseDeepLink(p.link) : null
  const key = hookKey(target?.sessionId ?? null, terminalClaudeSessions, p.title)
  const sessionId = key.startsWith('term:') ? chatSessionId(key.slice('term:'.length)) : null
  // An embedded chat while you are looking at Argos: the toast does what it always did.
  // The chat's own pop-out in front counts too, but only for that chat.
  if (sessionId && chatInView(key.slice('term:'.length))) return false
  return tellCompanionTerminal({ key, kind: p.urgent ? 'waiting' : 'finished', title: p.title, detail: p.body }, () =>
    sessionId ? openChat(sessionId) : openDeepLink(p.link)
  )
}

/**
 * Put up the next queued alert, if the bubble is free. Also the bubble-closed hook. While
 * quiet, what was already queued waits too (the scheduler holds back anything newer), and
 * comes out when it lifts.
 */
function showNextCompanionAlert(): void {
  // A bubble still up keeps its reminder id, so settleCompanionReminder can close it.
  if (currentBubble()) return
  companionReminderId = null
  // The screen is full (plan §13.3, V2): a reminder is a notification, not a bubble over a game.
  if (screenIsFull) {
    notifyQueuedAlerts()
    return
  }
  if (companionQuietUntil() !== null || isSystemQuiet()) return
  let next = companionAlerts.shift()
  // Word of a terminal that waited too long behind reminders is old news.
  while (next?.mode === 'terminal' && Date.now() - next.at > TERMINAL_STALE_MS) next = companionAlerts.shift()
  if (!next) return
  if (next.mode === 'terminal') {
    showTerminalBubble(next.alert)
    return
  }
  setPetState('alert')
  if (next.mode === 'plan') {
    openBubble({ mode: 'plan', payload: { alert: next.alert } })
  } else if (next.mode === 'week') {
    openBubble({ mode: 'week', payload: { summary: next.summary } })
  } else if (next.mode === 'reminder') {
    companionReminderId = next.reminder.todoId
    const queued = companionAlerts.filter((a) => a.mode === 'reminder').length
    openBubble({ mode: 'reminder', payload: { reminder: next.reminder, queued } })
  } else {
    openBubble({ mode: 'catchup', payload: { reminders: next.reminders, reason: next.reason } })
  }
}

/**
 * The week in one line (plan §13.3, T1): on Friday from five, once a week, with the pet
 * up it goes in his bubble (with Copy for the standup); hidden or quiet, as a notification.
 */
function checkWeekSummary(): void {
  try {
    const store = companionStore()
    const now = Date.now()
    if (!weekSummaryDue(now, store.getState().lastWeekSummaryAt)) return
    store.setState({ lastWeekSummaryAt: now })
    const summary = weekSummary(store.listTodos(), now)
    if (isCompanionVisible() && companionQuietUntil() === null) {
      queueCompanionAlerts([{ mode: 'week', summary }])
    } else if (Notification.isSupported()) {
      const { done, late, open } = summary
      new Notification({ title: t('main.companion.week.title'), body: t('main.companion.week.body', { done, late, open }) }).show()
    }
  } catch (e) {
    console.error('[companion] week summary failed:', e)
  }
}

/** A todo was answered or removed: drop its queued reminders and, if it is up, move on. */
function settleCompanionReminder(todoId: string): void {
  for (let i = companionAlerts.length - 1; i >= 0; i--) {
    const a = companionAlerts[i]
    if (a.mode === 'reminder' && a.reminder.todoId === todoId) companionAlerts.splice(i, 1)
  }
  if (companionReminderId === todoId && currentBubble()?.mode === 'reminder') closeBubble()
}

function companionList(): CompanionList {
  const store = companionStore()
  const now = Date.now()
  const sprints = listSprints()
  const todos = store.listTodos()
  // A promoted todo reads `done` through from its sprint item (plan §6.1).
  const view = listForView(withSprintDone(todos, sprints, now), store.listNotes(), now)
  return {
    ...view,
    sprintLinks: sprintLinks(todos, sprints),
    activeSprint: activeSprintView(activeSprint(sprints, now)),
    dndUntil: companionQuietUntil()
  }
}

/** When quiet mode ends, or null when it is off (or already ran out). */
function companionQuietUntil(): number | null {
  try {
    const until = companionStore().getState().dndUntil
    return isQuiet(until, Date.now()) ? until! : null
  } catch {
    return null
  }
}

/**
 * Quiet mode on until `untilMs`, or off with null (plan §3.3): the one path for the
 * bubble's `shh`, the tray, the pet's menu and `companion:dnd`. On: the scheduler holds
 * reminders back and he lies down with the crescent. Off: the end is set to now and the
 * scheduler lifts it on the poke, so whatever waited comes out the same way as when it
 * runs out on its own (one catch-up for two or more); its onDndLifted sits him up.
 */
function setCompanionQuiet(untilMs: number | null): number | null {
  const now = Date.now()
  const dndUntil = untilMs !== null && untilMs > now ? untilMs : null
  const store = companionStore()
  const wasOn = isQuiet(store.getState().dndUntil, now)
  if (dndUntil !== null) {
    store.setState({ dndUntil })
    setPetState('shh')
  } else if (wasOn && companionScheduler) {
    store.setState({ dndUntil: now })
  } else {
    store.setState({ dndUntil: null })
    if (currentPetState() === 'shh') setPetState('idle')
  }
  companionScheduler?.poke()
  refreshTrayMenu()
  companionChanged()
  return dndUntil
}

/** "O que tenho hoje" (tray, pet menu): the pet up, its bubble answering for today, ready to type. */
function showCompanionToday(): void {
  // A reminder or catch-up that is up stays until it is answered.
  const open = currentBubble()
  if (open && open.mode !== 'input' && open.mode !== 'confirm') {
    showCompanion()
    return
  }
  openBubble({ mode: 'input', payload: { query: todayQuery(companionStore().listTodos(), Date.now()) } })
}

/** The right-click menu on the dog (plan §3.3), built fresh each time. */
function companionPetMenuTemplate(): MenuItemConstructorOptions[] {
  const until = companionQuietUntil()
  const quietItems: MenuItemConstructorOptions[] =
    until !== null
      ? [{ label: t('main.companion.quietOff', { until: quietUntilLabel(until) }), click: () => setCompanionQuiet(null) }]
      : [
          { label: t('main.companion.quietHour'), click: () => setCompanionQuiet(Date.now() + 60 * 60_000) },
          {
            label: t('main.companion.quietTomorrow'),
            click: () => setCompanionQuiet(tomorrowAt(Date.now(), getConfig().companion.morningHour))
          }
        ]
  return [
    { label: t('main.companion.today'), click: showCompanionToday },
    { label: t('main.companion.ball'), click: throwBall },
    { type: 'separator' },
    ...quietItems,
    { type: 'separator' },
    { label: t('main.companion.openPanel'), click: openCompanionPanel },
    // With "stay on screen" on, until the next summon or reminder brings him back.
    { label: t('main.companion.hide'), click: hideCompanion },
    { label: t('main.companion.settings'), click: openCompanionSettings }
  ]
}

/** "Abrir" / "Ver todos" / the pet's menu: the list in the main window (CompanionView). */
function openCompanionPanel(): void {
  closeBubble()
  showMainWindow()
  sendToMainWindow('app:open-view', 'companion')
}

/** Settings, on its Companheiro section, in the main window. */
function openCompanionSettings(): void {
  closeBubble()
  showMainWindow()
  sendToMainWindow('app:open-view', 'settings/companion')
}

/** A sprint changed: promoted todos read their status through it, and the active sprint may differ. */
function companionSprintChanged(): void {
  try {
    companionChanged()
  } catch (e) {
    console.error('[companion] could not refresh after a sprint change:', e)
  }
}

/** A promoted todo still pointing at a live sprint item: the sprint owns its `done`. */
function isSprintOwned(todo: CompanionTodo): boolean {
  return !!todo.sprintItemId && linkedItem(todo, listSprints()) !== null
}

/** After any change: the main window's panel and the bubble refresh from this. */
function companionChanged(): void {
  const list = companionList()
  sendToMainWindow('companion:changed', list)
  sendToBubble('companion:changed', list)
}

const isId = (v: unknown): v is string => typeof v === 'string' && v !== '' && v.length <= 200
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** The parse of a line that was a command, not a capture (quiet, focus, timer). */
const EMPTY_PARSED: ParsedCapture = { intent: 'todo', title: '', when: null, remindAt: [], isExplicitReminder: false, confidence: 1, matchedSpan: null }

ipcMain.handle('companion:list', () => companionList())
/** Captures waiting on the model for their date, by the bubble's capture id, so Esc can cancel one. */
const companionModelCaptures = new Map<string, AbortController>()

ipcMain.handle('companion:capture', async (e, payload: unknown): Promise<CompanionCaptureResult | null> => {
  const p = payload as { text?: unknown; source?: unknown; id?: unknown } | null
  if (!p || typeof p.text !== 'string' || !p.text.trim() || p.text.length > 2000) return null
  let text = p.text
  const source = p.source === 'voice' ? 'voice' : 'text'
  const prefs = getConfig().companion
  // "shh 1h", "silêncio até amanhã", "acorda": the whole line is a quiet command (plan §3.3).
  const quiet = parseQuietCommand(text, { now: Date.now(), morningHour: prefs.morningHour })
  if (quiet) {
    const quietUntil = setCompanionQuiet('off' in quiet ? null : quiet.untilMs)
    return { kind: 'quiet', quietUntil, parsed: EMPTY_PARSED }
  }
  // "foca 25" / "timer 5 min" (plan §13.3, T2 and T5): a reminder that many minutes out,
  // and for a focus, quiet until just before it, so it arrives as a plain reminder.
  const span = parseSpanCommand(text)
  if (span) {
    const now = Date.now()
    const endsAt = now + span.ms
    const minutes = Math.round(span.ms / 60_000)
    const todo: CompanionTodo = {
      id: randomUUID(),
      title: t(span.kind === 'focus' ? 'main.companion.focusTitle' : 'main.companion.timerTitle', { n: minutes }),
      dueAt: endsAt,
      duePrecision: 'minute',
      remindAt: [endsAt],
      done: false,
      createdAt: now,
      source
    }
    companionStore().saveTodo(todo)
    companionScheduler?.poke()
    companionChanged()
    if (span.kind === 'timer') return { kind: 'todo', todo, parsed: EMPTY_PARSED }
    const quietUntil = setCompanionQuiet(endsAt - 1000)
    return { kind: 'focus', todo, quietUntil, parsed: EMPTY_PARSED }
  }
  // "guarda isto" (plan §13.3, T4): what is on the clipboard, as a note. Nothing there: nothing saved.
  if (isSaveThisCommand(text)) {
    const clip = clipboard.readText().trim()
    if (!clip) return null
    text = `nota: ${clip.slice(0, 2000)}`
  }
  let parsed = parseCapture(text, { now: Date.now(), leadMinutes: prefs.leadMinutes, morningHour: prefs.morningHour })
  // Layer 2 (plan §5.1): the grammar is unsure, so this one line goes to the model — only
  // with "Perguntar ao modelo" on. Never longer than MODEL_TIMEOUT_MS; any failure keeps
  // the local parse. Esc in the bubble cancels, and then nothing is saved. Only from the
  // bubble, which shows the wait; the panel's quick add stays instant.
  if (prefs.askModel && isCompanionBubble(e.sender) && needsModel(text, parsed)) {
    const id = isId(p.id) ? p.id : randomUUID()
    const abort = new AbortController()
    companionModelCaptures.set(id, abort)
    sendToBubble('companion:capture-thinking', id)
    setCaptureThinking(true)
    try {
      const answer = await askModelForWhen(text, Date.now(), prefs, parsed, abort)
      if (abort.signal.reason === 'cancelled') return { kind: 'cancelled', parsed }
      if (answer) parsed = answer
    } finally {
      companionModelCaptures.delete(id)
      setCaptureThinking(false)
    }
  }
  const now = Date.now()
  const store = companionStore()
  const plan = planCapture({ text, source, parsed, todos: store.listTodos(), now, newId: randomUUID })
  if (plan.kind === 'note') {
    store.saveNote(plan.note)
    // Also into the Obsidian vault when one is set (plan §6.2); a failure leaves the note
    // in notes.json only, and "Exportar as que faltam" in Settings picks it up later.
    const obsidianPath = exportNote(plan.note, prefs)
    if (obsidianPath) {
      plan.note = { ...plan.note, obsidianPath }
      store.saveNote(plan.note)
    }
  }
  if (plan.kind === 'todo') {
    store.saveTodo(plan.todo)
    companionScheduler?.poke()
  }
  if (plan.kind === 'note' || plan.kind === 'todo') companionChanged()
  return plan
})
// Esc while the model reads a capture's date: the capture never happens.
ipcMain.handle('companion:capture-cancel', (_, id: unknown) => {
  if (!isId(id)) return false
  const abort = companionModelCaptures.get(id)
  if (!abort) return false
  abort.abort('cancelled')
  return true
})
// Ctrl+Z on the receipt card (plan §5.4): the capture never happened.
ipcMain.handle('companion:undo', (_, id: unknown, kind: unknown) => {
  if (!isId(id) || (kind !== 'todo' && kind !== 'note')) return false
  const store = companionStore()
  const note = kind === 'note' ? store.listNotes().find((n) => n.id === id) : undefined
  const removed = kind === 'todo' ? store.deleteTodo(id) : store.deleteNote(id)
  if (removed && note) removeExport(note)
  if (removed) {
    if (kind === 'todo') {
      settleCompanionReminder(id)
      companionScheduler?.poke()
    }
    companionChanged()
  }
  return removed
})
/** `companion:update`: a todo saved as given, its sprint link kept as only promote and
 *  unlink set it. Also what a confirmed todo card of Argos saves through. */
function companionSaveTodo(raw: unknown): CompanionTodo | null {
  let todo = normalizeTodo(raw)
  if (!todo || !isId(todo.id)) return null
  const stored = companionStore().listTodos().find((x) => x.id === todo!.id)
  // The link is only set by promote and cleared by unlink; the list's read-through
  // `done` of a promoted todo is a view, never written back.
  if (stored?.sprintItemId) {
    todo = { ...todo, sprintId: stored.sprintId, sprintItemId: stored.sprintItemId, done: stored.done, doneAt: stored.doneAt ?? null }
  } else {
    todo = { ...todo, sprintId: null, sprintItemId: null }
  }
  companionStore().saveTodo(todo)
  companionScheduler?.poke()
  companionChanged()
  return todo
}
ipcMain.handle('companion:update', (_, raw: unknown) => companionSaveTodo(raw))
ipcMain.handle('companion:delete', (_, id: unknown) => {
  if (!isId(id)) return false
  const store = companionStore()
  const removed = store.deleteTodo(id) || store.deleteNote(id)
  if (removed) {
    settleCompanionReminder(id)
    companionScheduler?.poke()
    companionChanged()
  }
  return removed
})
// Settings' Obsidian row: whether the picked folder is a vault, and a catch-up export of
// every note not written yet (made before the export was on, or while the vault was away).
ipcMain.handle('companion:obsidian-info', (_, dir: unknown) => vaultInfo(typeof dir === 'string' ? dir : ''))
ipcMain.handle('companion:obsidian-export', () => {
  const prefs = getConfig().companion
  if (!prefs.obsidianVault) return { exported: 0, failed: 0 }
  const store = companionStore()
  let exported = 0
  let failed = 0
  for (const note of store.listNotes()) {
    if (note.obsidianPath) continue
    const obsidianPath = exportNote(note, prefs)
    if (obsidianPath) {
      store.saveNote({ ...note, obsidianPath })
      exported++
    } else {
      failed++
    }
  }
  if (exported) companionChanged()
  return { exported, failed }
})
/** `companion:done`: ticked or un-ticked, with a repeat's next occurrence. Also what a
 *  confirmed "mark done" card of Argos runs. */
function companionSetDone(id: unknown, done: unknown): CompanionTodo | null {
  if (!isId(id) || typeof done !== 'boolean') return null
  const store = companionStore()
  const todo = store.listTodos().find((t) => t.id === id)
  if (!todo) return null
  // Promoted: the sprint item owns `done`; it is ticked in the Sprint view.
  if (isSprintOwned(todo)) return null
  const now = Date.now()
  const next: CompanionTodo = { ...todo, done, doneAt: done ? now : null }
  // A repeating todo: ticked, the next occurrence is added (once); un-ticked, it goes
  // again, unless it was already ticked or promoted on its own.
  if (done && !todo.done && todo.repeat && !todo.repeatNextId) {
    const prefs = getConfig().companion
    const spawned = nextTodo(todo, now, randomUUID(), (when, explicit) =>
      remindersForWhen(when, explicit, { now, leadMinutes: prefs.leadMinutes, morningHour: prefs.morningHour })
    )
    if (spawned) {
      store.saveTodo(spawned)
      next.repeatNextId = spawned.id
    }
  } else if (!done && todo.repeatNextId) {
    const spawned = store.listTodos().find((t) => t.id === todo.repeatNextId)
    if (spawned && !spawned.done && !spawned.sprintItemId) {
      store.deleteTodo(spawned.id)
      settleCompanionReminder(spawned.id)
    }
    // The link is kept while the spawned one lives on (ticked or promoted), so ticking this
    // one again does not add a second copy of it.
    if (!spawned || (!spawned.done && !spawned.sprintItemId)) next.repeatNextId = null
  }
  store.saveTodo(next)
  companionScheduler?.poke()
  if (done) {
    setPetState('happy')
    settleCompanionReminder(id)
  }
  companionChanged()
  return next
}
ipcMain.handle('companion:done', (_, id: unknown, done: unknown) => companionSetDone(id, done))

/**
 * A todo card of Argos the user confirmed (assistant-ipc.ts), run through the same paths as
 * the Companion view's own controls: a new todo and a new reminder are saved as
 * `companion:update` saves, a todo is ticked as `companion:done` ticks it. The dates are
 * worked out now, from the Companion's prefs (assistant-todo-pure.ts).
 */
function applyCompanionIntent(intent: CompanionIntent): boolean {
  const prefs = getConfig().companion
  const clock = { now: Date.now(), morningHour: prefs.morningHour, leadMinutes: prefs.leadMinutes }
  switch (intent.kind) {
    case 'todo-add': {
      const todo = todoFromAdd(intent, clock, randomUUID())
      return !!todo && companionSaveTodo(todo) !== null
    }
    case 'todo-done': {
      const todo = companionStore().listTodos().find((t) => t.id === intent.todoId)
      if (!todo || todo.done) return false
      return companionSetDone(todo.id, true) !== null
    }
    case 'todo-remind': {
      const todo = companionStore().listTodos().find((t) => t.id === intent.todoId)
      const next = todo ? withReminder(todo, remindAtFor(intent.offset, clock)) : null
      return !!next && companionSaveTodo(next) !== null
    }
  }
}
ipcMain.handle('companion:snooze', (_, id: unknown, option: unknown) => {
  if (!isId(id)) return null
  const o = option as { minutes?: unknown; tomorrowMorning?: unknown; at?: unknown } | null
  let snoozeOption: SnoozeOption | null = null
  if (o && isFiniteNumber(o.minutes) && o.minutes > 0 && o.minutes <= 7 * 24 * 60) {
    snoozeOption = { minutes: o.minutes }
  } else if (o && o.tomorrowMorning === true) {
    snoozeOption = { tomorrowMorning: true, morningHour: getConfig().companion.morningHour }
  } else if (o && isFiniteNumber(o.at) && o.at > Date.now()) {
    snoozeOption = { at: o.at }
  }
  if (!snoozeOption) return null
  const store = companionStore()
  const todo = store.listTodos().find((t) => t.id === id)
  if (!todo) return null
  const next = snooze(todo, Date.now(), snoozeOption)
  store.saveTodo(next)
  companionScheduler?.poke()
  settleCompanionReminder(id)
  companionChanged()
  return next
})
// "Promover para o sprint" (plan §6.1): one way, once. The new item goes in through the
// same saveSprint as `sprint:save`; the Sprint view reads the folder each time it mounts,
// and it cannot be open while the panel is, so it shows the item on the next visit.
ipcMain.handle('companion:promote', (_, id: unknown): CompanionPromoteResult => {
  if (!isId(id)) return { ok: false, reason: 'not-found' }
  const store = companionStore()
  const todo = store.listTodos().find((x) => x.id === id)
  if (!todo) return { ok: false, reason: 'not-found' }
  const now = Date.now()
  const sprints = listSprints()
  if (linkedItem(todo, sprints)) return { ok: false, reason: 'already' }
  const sprint = activeSprint(sprints, now)
  if (!sprint) return { ok: false, reason: 'no-active-sprint' }
  const result = promote(todo, sprint, now, randomUUID, { dueLabel: t('companion.promote.dueLabel') })
  if (!result.changed) return { ok: false, reason: 'already' }
  // The sprint first: a todo pointing at an item that was never written would read 'missing'.
  saveSprint(result.sprint)
  store.saveTodo(result.todo)
  // The sprint speaks for it now: no reminder pops for it, queued or showing.
  settleCompanionReminder(todo.id)
  for (let i = companionAlerts.length - 1; i >= 0; i--) {
    const a = companionAlerts[i]
    if (a.mode !== 'catchup') continue
    a.reminders = a.reminders.filter((r) => r.todoId !== todo.id)
    if (a.reminders.length === 0) companionAlerts.splice(i, 1)
  }
  companionScheduler?.poke()
  companionChanged()
  return { ok: true, sprintId: sprint.id, sprintItemId: result.todo.sprintItemId!, sprintName: sprint.name }
})
// "Desligar": the sprint item was deleted, so the todo goes back to being a plain one.
ipcMain.handle('companion:unlink', (_, id: unknown) => {
  if (!isId(id)) return null
  const store = companionStore()
  const todo = store.listTodos().find((x) => x.id === id)
  if (!todo || !todo.sprintItemId || isSprintOwned(todo)) return null
  const next = unlink(todo, Date.now())
  store.saveTodo(next)
  companionScheduler?.poke()
  companionChanged()
  return next
})
// The reminder bubble's close: it stays fired, the next one comes up.
ipcMain.handle('companion:dismiss', (_, id: unknown) => {
  if (!isId(id)) return false
  settleCompanionReminder(id)
  return true
})
ipcMain.handle('companion:dnd', (_, untilMs: unknown) => {
  if (untilMs !== null && !isFiniteNumber(untilMs)) return null
  return setCompanionQuiet(untilMs)
})
// The page zoom a companion window inherited from the main window's UI size: Chromium
// zooms every window of one origin together. The companion page cancels it (main.tsx).
ipcMain.handle('companion:zoom', (e) => e.sender.getZoomFactor())

ipcMain.handle('companion:state', (): CompanionStateView => ({
  dndUntil: companionStore().getState().dndUntil ?? null,
  shortcut: companionShortcut(),
  voiceShortcut: companionVoiceShortcut(),
  prefs: getConfig().companion,
  petState: currentPetState(),
  petFacing: currentPetFacing(),
  bubble: currentBubble()
}))
ipcMain.on('companion:bubble-size', (_, size: unknown) => {
  const s = size as { width?: unknown; height?: unknown } | null
  if (s && isFiniteNumber(s.width) && isFiniteNumber(s.height)) setBubbleSize({ width: s.width, height: s.height })
})
ipcMain.on('companion:bubble-close', () => closeBubble())
ipcMain.on('companion:drag-start', () => startPetDrag())
ipcMain.on('companion:drag-end', () => endPetDrag())
// A click on the dog: open the bubble for typing, or close it if it already is. A
// reminder or catch-up that is up stays until it is answered.
ipcMain.on('companion:summon', () => {
  const open = currentBubble()
  if (!open) showCompanion({ focusInput: true })
  else if (open.mode === 'input') closeBubble()
})
// A long press on the dog: a wag, and nothing opens.
ipcMain.on('companion:pet', () => petThePet())
ipcMain.on('companion:open-main', () => openCompanionPanel())
// "Abrir" on a terminal bubble: that chat in the main window.
ipcMain.on('companion:terminal-open', (_, key: unknown) => {
  if (typeof key !== 'string' || !key || key.length > 1000) return
  const open = terminalOpeners.get(key)
  closeBubble()
  open?.()
})
// "Abrir" on a plan alert bubble: the usage view in the main window.
ipcMain.on('companion:plan-open', () => {
  closeBubble()
  showUsageView()
})
// A right-click on the dog: the native menu at the cursor (the pet window never takes focus).
ipcMain.on('companion:pet-menu', () => popupPetMenu(Menu.buildFromTemplate(companionPetMenuTemplate())))

// ─── Companion dictation (companion-voice.ts, plan §4.2) ────────────────────────

const VOICE_PHASES: readonly CompanionVoicePhase[] = ['idle', 'recording', 'transcribing']

setVoiceProgressListener((status) => {
  sendToBubble('companion:voice-progress', status)
  sendToMainWindow('companion:voice-progress', status)
})
ipcMain.handle('companion:voice-status', () => voiceStatus())
ipcMain.handle('companion:voice-install', () => installVoiceModels())
ipcMain.handle('companion:voice-cancel-install', () => cancelVoiceInstall())
ipcMain.handle('companion:voice-transcribe', async (e, clip: unknown) => {
  // Only the bubble records; only it may ask, and only with voice on.
  if (!isCompanionBubble(e.sender) || !getConfig().companion.voice) return { ok: false, error: 'unavailable' }
  const bytes =
    clip instanceof ArrayBuffer ? new Uint8Array(clip) : clip instanceof Uint8Array ? clip : null
  if (!bytes) return { ok: false, error: 'invalid' }
  if (bytes.byteLength > MAX_CLIP_BYTES) return { ok: false, error: 'too-long' }
  return transcribe(bytes)
})
// Recording started: load the recognizer meanwhile, so the first dictation does not wait.
ipcMain.on('companion:voice-prepare', (e) => {
  if (isCompanionBubble(e.sender) && getConfig().companion.voice) prepareVoice()
})
ipcMain.on('companion:voice-phase', (e, phase: unknown) => {
  if (!isCompanionBubble(e.sender) || !VOICE_PHASES.includes(phase as CompanionVoicePhase)) return
  setVoicePhase(phase as CompanionVoicePhase)
})

/**
 * The microphone, audio only, for two uses (assistant-speech-pure.ts micAllowedFor): the
 * companion's bubble with dictation on (plan §8), and Argos's push-to-talk in the main
 * window or the summon window with its gate and voice in on (never the orb). Every other
 * permission keeps Electron's default answer, as it had before any handler existed — the
 * terminals' clipboard writes depend on it. The check handler is set too:
 * navigator.permissions and some getUserMedia paths consult it, not the request handler.
 */
function installMicrophonePermission(): void {
  const ses = session.defaultSession
  const micAllowed = (contents: Electron.WebContents | null): boolean => {
    if (!contents) return false
    const surface: MicSurface = isCompanionBubble(contents) ? 'bubble' : assistantIpc.micSurfaceOf(contents)
    return micAllowedFor(surface, {
      companionVoice: getConfig().companion.voice,
      assistantGate: assistantIpc.gateOn(),
      voiceIn: getConfig().assistantPrefs.voiceIn
    })
  }
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (permission !== 'media') return callback(true)
    const types = (details as Electron.MediaAccessPermissionRequest).mediaTypes ?? []
    callback(micAllowed(contents) && types.length > 0 && types.every((t) => t === 'audio'))
  })
  ses.setPermissionCheckHandler((contents, permission, _origin, details) => {
    if (permission !== 'media') return true
    return micAllowed(contents) && (details as { mediaType?: string }).mediaType !== 'video'
  })
}

// macOS gates the microphone per app (TCC) on top of the session handlers above: until
// the user answers the system prompt, getUserMedia gets silence or an error. The renderer
// asks here before it starts recording. Elsewhere there is no app-level gate to ask.
ipcMain.handle('mic:ensure-access', async (): Promise<MicrophoneAccess> => {
  if (process.platform !== 'darwin') return 'granted'
  try {
    const known = microphoneAccessFromStatus(systemPreferences.getMediaAccessStatus('microphone'))
    if (known) return known
    return (await systemPreferences.askForMediaAccess('microphone')) ? 'granted' : 'denied'
  } catch {
    return 'unsupported'
  }
})
// The OS page where the microphone is granted to apps, for a user who said no once.
ipcMain.handle('mic:open-settings', async () => {
  const url = microphoneSettingsUrl(process.platform)
  if (url) await shell.openExternal(url).catch(() => {})
})

// ─── Updater, dev instance, profile, auth and accounts (app-ipc.ts) ─────────────

registerAppIpc({ guardedQuit })

// ─── Ops runs (docs/OPS_AGENT_PLAN.md) ──────────────────────────────────────

// One ledger and one executor for the whole app, created on first use so a user who never
// opens an ops chat never gets an ops-audit folder. One executor matters: its per-host
// queue is what keeps two ops chats from running on the same host at once.
let opsLedger: OpsLedger | null = null
let opsExecutor: OpsExecutor | null = null

function getOpsLedger(): OpsLedger {
  if (!opsLedger) opsLedger = createLedger(path.join(app.getPath('userData'), 'ops-audit'), t)
  return opsLedger
}

function getOpsExecutor(): OpsExecutor {
  // ARGOS_OPS_FAKE=1 runs the whole gate + ledger path against the in-memory backend, so
  // screenshots and demos need no server (plan §9 Phase 3).
  // ARGOS_OPS_FAKE_OUT: a text file whose contents the fake returns as stdout of every command.
  if (!opsExecutor) {
    const fakeOut = process.env.ARGOS_OPS_FAKE_OUT
    const fake = () => createFakeBackend(fakeOut ? { exec: () => ({ stdout: fs.readFileSync(fakeOut, 'utf-8') }) } : {})
    opsExecutor = createExecutor(process.env.ARGOS_OPS_FAKE === '1' ? fake() : createSshBackend())
  }
  return opsExecutor
}

/** Stored hosts as the gate and the reports see them: no secrets, no auth fields. */
function opsHostRefs(): { id: string; name: string; host: string }[] {
  return listHosts().map((h) => ({ id: h.id, name: h.name, host: h.host }))
}

/** `user@host:port` for the approval modal's header. */
/** The operator named in each host's syslog line: the OS account running Argos. */
function opsOperator(): string {
  try {
    return os.userInfo().username
  } catch {
    return 'unknown'
  }
}

function opsHostAddress(hostId: string): string {
  const h = listHosts().find((x) => x.id === hostId)
  return h ? `${h.username}@${h.host}:${h.port}` : hostId
}

// The runbooks shipped with Argos: the read-only despiste (`path`, the default way to start
// an intervention) and the base intervention (`intervention`, docs/BASE_INTERVENTION_PLAN.md).
ipcMain.handle('ops:builtin-runbook', () => ({ path: builtinRunbookDir('diagnosis'), intervention: builtinRunbookDir('intervention') }))

// `onBase`: load the runbook added to the base intervention, as the run would see it.
ipcMain.handle('ops:load-runbook', async (_, dir: string, opts?: { onBase?: boolean }) => {
  if (typeof dir !== 'string' || dir.trim() === '') return { ok: false, error: t('main.ipc.ops.noRunbookFolder') }
  const onBase = !!(opts && typeof opts === 'object' && opts.onBase === true) && !isBuiltinRunbookPath(dir, builtinRunbookDir)
  const r = onBase ? await loadRunbookOnBase(dir, builtinRunbookDir('intervention')) : await loadRunbook(dir)
  if (!r.ok) return { ok: false, error: r.error, ...(r.errors ? { errors: r.errors } : {}) }
  const rb = r.runbook
  // The start screen describes the runbook picked, not the base it is added to: its own
  // RUNBOOK.md, after the base's in the merged guidelines, gives the paragraph.
  const own = onBase ? await loadRunbook(dir) : null
  const guidelines = own?.ok ? own.runbook.guidelines : rb.guidelines
  return {
    ok: true,
    name: rb.ref.name,
    path: rb.ref.path,
    hosts: rb.hosts.map((h) => ({ id: h.host.id, name: h.host.name, host: h.host.host, groups: h.groups })),
    warnings: rb.warnings,
    ...(rb.ref.platform ? { platform: rb.ref.platform } : {}),
    strict: rb.policy.strict,
    summary: summarizePolicy(rb.policy, guidelines)
  }
})

// "Open RUNBOOK.md" / "Open policy.json" on the start screen. Only a folder that loads as
// a runbook, and only those two names, so this cannot be pointed at an arbitrary file.
// The runbooks folder of Settings, listed: its direct subfolders that look like runbooks,
// each then loaded by the renderer with ops:load-runbook. No folder set is an empty list.
ipcMain.handle('ops:scan-runbooks', async () => {
  const dir = opsDirsView().runbooksDir
  if (!dir) return { ok: true, dir: null, entries: [] }
  const r = await scanRunbookLibrary(dir)
  return r.ok ? { ok: true, dir, entries: r.entries } : r
})

ipcMain.handle('ops:open-runbook-file', async (_, dir: string, which: string) => {
  if (typeof dir !== 'string' || dir.trim() === '') return { ok: false, error: t('main.ipc.ops.noRunbookFolder') }
  if (which !== 'RUNBOOK.md' && which !== 'policy.json') return { ok: false, error: t('main.ipc.ops.notRunbookFile', { name: String(which) }) }
  const r = await loadRunbook(dir)
  if (!r.ok) return { ok: false, error: r.error }
  const error = await shell.openPath(path.join(r.runbook.ref.path, which))
  return error ? { ok: false, error } : { ok: true }
})

// The start screen's "Earlier on <server>": run summaries from the ledger, newest first.
ipcMain.handle('ops:runs', async (_, opts?: { hostId?: string; limit?: number }) => {
  const o = opts && typeof opts === 'object' ? opts : {}
  return getOpsLedger().listRuns({
    ...(typeof o.hostId === 'string' && o.hostId !== '' ? { hostId: o.hostId } : {}),
    ...(typeof o.limit === 'number' ? { limit: o.limit } : {})
  })
})

/**
 * "Add to Argos" (docs/BASE_INTERVENTION_PLAN.md §6): what an ended run's own runbook
 * allows that the base intervention does not. Null for a built-in runbook, a run that
 * has not ended or made no call, or a runbook that adds nothing. Everything comes from the
 * ledger and the folders on disk; the renderer only names the run.
 */
async function baseProposalFor(runId: string): Promise<{ ok: true; proposal: BaseProposal | null } | { ok: false; error: string }> {
  const r = await getOpsLedger().readRun(runId)
  if (!r.ok) return { ok: false, error: r.error }
  const events = r.lines.map((l) => l.event)
  const start = events.find((e) => e.kind === 'run.start')
  const end = events.find((e) => e.kind === 'run.end')
  if (start?.kind !== 'run.start' || end?.kind !== 'run.end') return { ok: true, proposal: null }
  const decided = events.flatMap((e) => (e.kind === 'call.decided' ? [e] : []))
  if (decided.length === 0 || isBuiltinRunbookPath(start.runbook.path, builtinRunbookDir)) return { ok: true, proposal: null }
  const [own, base] = await Promise.all([loadRunbook(start.runbook.path), loadRunbook(builtinRunbookDir('intervention'))])
  if (!own.ok) return { ok: false, error: own.error }
  if (!base.ok) return { ok: false, error: t('runbook.load.baseFailed', { error: base.error }) }
  const proposal = baseProposal({
    base: base.runbook.policy,
    runbook: own.runbook.policy,
    runbookName: own.runbook.ref.name,
    usedRules: decided.flatMap((e) => (e.rule ? [e.rule] : [])),
    outcome: end.aborted ? 'aborted' : end.ok ? 'ok' : 'failed',
    argosVersion: app.getVersion(),
    hostWords: listHosts().flatMap((h) => [h.name, h.host])
  })
  return { ok: true, proposal }
}

ipcMain.handle('ops:base-proposal', async (_, runId: string) => {
  if (!isRunId(runId)) return { ok: false, error: t('main.ipc.ops.invalidRunId') }
  const r = await baseProposalFor(runId)
  if (!r.ok || !r.proposal) return r.ok ? { ok: true, proposal: null } : r
  const p = r.proposal
  return {
    ok: true,
    proposal: { rules: p.rules.length, scripts: p.scripts.length, used: [...p.rules, ...p.scripts].filter((x) => x.used).length }
  }
})

// Opens the prefilled GitHub issue in the browser. The URL is built here from the ledger,
// never taken from the renderer; a body too long for a URL goes to the clipboard.
ipcMain.handle('ops:open-base-issue', async (_, runId: string) => {
  if (!isRunId(runId)) return { ok: false, error: t('main.ipc.ops.invalidRunId') }
  const r = await baseProposalFor(runId)
  if (!r.ok) return r
  if (!r.proposal) return { ok: false, error: t('main.ipc.ops.nothingToPropose') }
  // The issue is in English like the rest of its body, whatever the UI language.
  const { url, viaClipboard } = issueUrl(r.proposal, 'The proposal was too long for the link: Argos copied it to the clipboard, paste it here.')
  if (viaClipboard) clipboard.writeText(r.proposal.body)
  await shell.openExternal(url)
  return { ok: true, viaClipboard }
})

const isReportKind = (k: unknown): k is OpsReportKind => k === 'internal' || k === 'client' || k === 'handover'

ipcMain.handle('ops:report', async (_, runId: string, kind: OpsReportKind, runbookPath?: string) => {
  if (typeof runId !== 'string' || runId === '') return { ok: false, error: t('main.ipc.ops.noRunId') }
  if (!isReportKind(kind)) return { ok: false, error: t('main.ipc.ops.unknownReportKind', { kind: String(kind) }) }
  // The ledger has no policy, so the host roles of the client report ("servidor de base
  // de dados") come from the runbook when the caller names it.
  const extraWarnings: string[] = []
  let opts: { hostGroups: Record<string, string[]>; hosts: { id: string; name: string; host: string }[] } | undefined
  if (typeof runbookPath === 'string' && runbookPath !== '') {
    const rb = await loadRunbook(runbookPath)
    if (rb.ok) opts = { hostGroups: rb.runbook.policy.hosts, hosts: opsHostRefs() }
    else if (kind === 'client') extraWarnings.push(t('main.ipc.ops.reportHostsAnonymised', { error: rb.error }))
  }
  const r = await getOpsLedger().report(runId, kind, opts)
  return r.ok ? { ...r, warnings: [...extraWarnings, ...r.warnings] } : r
})

// Saves a rendered report as a new file in the configured folders (Settings, `config.ops`):
// the internal report in the reports folder (default `~/argos/reports`) as
// `<YYYY-MM-DD>-<runId>.md`, the handover in the interventions folder (default
// `~/argos/interventions`) as `INC-<YYYY-MM-DD>-<cliente>-<tema>.md`, like the operator's
// own files. The client report is not saved from here: Argos leaves it on its own when an
// intervention closes (leaveClientFile). Argos never writes under a runbook folder, the
// built-in one or any other. It only ever creates a file: `wx` refuses an existing one
// rather than editing it, and a taken handover name gets `-2`, `-3`… instead.
ipcMain.handle('ops:save-report', async (_, runId: string, kind: OpsReportKind, runbookPath?: string) => {
  if (typeof runId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(runId)) return { ok: false, error: t('main.ipc.ops.invalidRunId') }
  if (!isReportKind(kind) || kind === 'client') return { ok: false, error: t('main.ipc.ops.unknownReportKind', { kind: String(kind) }) }
  // The runbook only supplies the host roles; nothing is written under it. Without one the
  // report is saved as rendered.
  let opts: { hostGroups: Record<string, string[]>; hosts: { id: string; name: string; host: string }[] } | undefined
  if (typeof runbookPath === 'string' && runbookPath !== '') {
    const rb = await loadRunbook(runbookPath)
    if (!rb.ok) return { ok: false, error: t('main.ipc.ops.saveRunbookUnloadable', { error: rb.error }) }
    opts = { hostGroups: rb.runbook.policy.hosts, hosts: opsHostRefs() }
  }
  const ledger = getOpsLedger()
  const r = await ledger.report(runId, kind, opts)
  if (!r.ok) return r
  // Date the file by the run's start, so a report saved days later still sorts by the run.
  const lines = await ledger.readRun(runId)
  const start = lines.ok ? lines.lines.find((l) => l.event.kind === 'run.start') : undefined
  const startAt = start?.at
  const dir = opsDir(kind === 'handover' ? 'handoversDir' : 'reportsDir')
  let names: string[]
  if (kind === 'handover') {
    const ev = start?.event.kind === 'run.start' ? start.event : undefined
    // The server the run was scoped to, or its only one: it names a file without a client.
    const scoped = ev?.scope?.kind === 'host' ? ev.scope.hostId : undefined
    const host = scoped ? ev?.hosts.find((h) => h.id === scoped) : ev?.hosts.length === 1 ? ev.hosts[0] : undefined
    const summary = lines.ok ? foldNotes(lines.lines, runId).summary : undefined
    const base = handoverFileName({
      startedAt: startAt ?? new Date().toISOString(),
      runbook: ev?.runbook.name ?? '',
      ...(ev?.client !== undefined ? { client: ev.client } : {}),
      ...(ev?.task !== undefined ? { task: ev.task } : {}),
      ...(host?.name ? { host: host.name } : {}),
      ...(summary ? { summary } : {})
    }).replace(/\.md$/, '')
    names = [`${base}.md`, ...Array.from({ length: 98 }, (_, i) => `${base}-${i + 2}.md`)]
  } else {
    names = [reportFileName(runId, 'internal', startAt, new Date()) ?? '']
  }
  const saved = await writeNewReportFile(dir, names, r.markdown)
  if (saved.ok) return saved
  return saved.code === 'exists'
    ? { ok: false, error: t('main.ipc.ops.reportExists', { file: saved.path }) }
    : { ok: false, error: t('main.ipc.ops.reportSaveFailed', { error: saved.error }) }
})

// "Abrir pasta" for the ops folders of Settings: only those, by name, so this cannot
// open an arbitrary path. The reports and handovers folders are created first, so a fresh
// install can open them; the runbooks folder is someone's repo, opened only when set.
ipcMain.handle('ops:open-folder', async (_, which: string) => {
  if (which === 'runbooks') {
    const dir = opsDirsView().runbooksDir
    if (!dir) return { ok: false, error: t('main.ipc.ops.noRunbooksFolder') }
    const error = await shell.openPath(dir)
    return error ? { ok: false, error } : { ok: true, path: dir }
  }
  // The audit ledger's own folder: already there (the ledger creates it), never chosen.
  if (which === 'audit') {
    const { dir } = await getOpsLedger().info()
    const error = await shell.openPath(dir)
    return error ? { ok: false, error } : { ok: true, path: dir }
  }
  if (which !== 'reports' && which !== 'handovers') return { ok: false, error: t('main.ipc.ops.unknownFolder', { which: String(which) }) }
  const dir = opsDir(which === 'reports' ? 'reportsDir' : 'handoversDir')
  try {
    await fs.promises.mkdir(dir, { recursive: true })
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
  const error = await shell.openPath(dir)
  return error ? { ok: false, error } : { ok: true, path: dir }
})

ipcMain.handle('ops:verify', (_, date: string, runId?: string) => getOpsLedger().verify(date, typeof runId === 'string' ? runId : undefined))
ipcMain.handle('ops:ledger-info', () => getOpsLedger().info())

// The "?" on an ops approval (ops-explain-pure.ts): one command, explained by a separate
// one-shot call that sees only its words. Same policy and provider as standup:generate;
// no run, host or task goes with it. Answers are kept per words and language for the
// app's life, and a second click while one is on its way waits for that one.
const OPS_EXPLAIN_TIMEOUT_MS = 45_000
const OPS_EXPLAIN_CACHE_MAX = 200
const opsExplainCache = new Map<string, string>()
const opsExplainInFlight = new Map<string, Promise<{ ok: true; text: string } | { ok: false; error: string }>>()

async function explainOpsCommand(argv: string[], language: OpsExplainLanguage): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const abort = new AbortController()
  const env = buildSubprocessEnv()
  // No claude.ai connectors: the policy is strict, and this stops them connecting at all.
  env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false'
  const policy = resolvePolicy({ profile: 'headless-reasoning' })
  const providerId = providerFor(policy.model)
  if (providerId !== 'claude') Object.assign(env, providerAccountEnv(providerId))
  const timer = setTimeout(() => abort.abort('timeout'), OPS_EXPLAIN_TIMEOUT_MS)
  const aborted = new Promise<null>((resolve) => abort.signal.addEventListener('abort', () => resolve(null), { once: true }))
  try {
    const stream = getEngine(providerId).run({
      prompt: buildPrompt(buildExplainPrompt(argv, language), undefined, undefined, '') as string,
      ...policy,
      cwd: os.homedir(),
      env,
      abortController: abort,
      permissionMode: 'bypassPermissions'
    })
    const collected = collectText(stream)
    collected.catch(() => {})
    const out = await Promise.race([collected, aborted])
    if (!out) return { ok: false, error: t('main.ipc.ops.explainTimeout') }
    if (out.isError) return { ok: false, error: out.errorText || t('main.ipc.ops.explainFailed') }
    const text = cleanExplanation(out.text)
    return text ? { ok: true, text } : { ok: false, error: t('main.ipc.ops.explainFailed') }
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  } finally {
    clearTimeout(timer)
  }
}

ipcMain.handle('ops:explain-command', async (_, argvIn: unknown) => {
  const checked = explainArgv(argvIn)
  if (!checked.ok) return { ok: false, error: checked.error }
  const language: OpsExplainLanguage = currentLanguage() === 'pt-PT' ? 'pt-PT' : 'en'
  const key = explainCacheKey(checked.argv, language)
  const cached = opsExplainCache.get(key)
  if (cached !== undefined) return { ok: true, text: cached }
  let pending = opsExplainInFlight.get(key)
  if (!pending) {
    pending = explainOpsCommand(checked.argv, language).finally(() => opsExplainInFlight.delete(key))
    opsExplainInFlight.set(key, pending)
  }
  const r = await pending
  if (r.ok) {
    if (opsExplainCache.size >= OPS_EXPLAIN_CACHE_MAX) opsExplainCache.delete(opsExplainCache.keys().next().value as string)
    opsExplainCache.set(key, r.text)
  }
  return r
})

// A reopened ops chat's timeline: every ledger line of its runs, shaped like the live
// `ops:event` so the renderer folds both the same way.
ipcMain.handle('ops:session-events', async (_, appSessionId: string) => {
  if (typeof appSessionId !== 'string' || appSessionId === '') return { ok: false, error: t('main.ipc.ops.noSessionId') }
  const r = await getOpsLedger().readSession(appSessionId)
  if (!r.ok) return r
  return { ok: true, events: r.lines.map((line) => ({ appSessionId, runId: line.event.runId, line })) }
})

// ─── Ops from the terminal (docs/OPS_AGENT_PLAN.md §9 Phase 5) ────────────────

// One ops session per terminal id: a run that starts here, before the CLI is launched,
// and ends when the pty exits or the terminal is closed. The CLI reaches it through the
// `ops` MCP relay, which connects to the bridge with this session's token.
interface TerminalOpsSession {
  runId: string
  runbookPath: string
  /** The intervention as asked for, so a remount with the same one reattaches. */
  interventionKey: string
  initialPrompt: string
  /** The Claude session the CLI continues (a resume whose transcript is on disk) or
   *  creates under; exactly one is set. Logged as run.start.cliSessionId. */
  resumeSessionId?: string
  pinSessionId?: string
  /** A resume only: the first message for the chain's create step, should --resume fail. */
  resumeFallbackPrompt?: string
  provider: OpsCli
  /** The runbook runs added to the base intervention: the CLI gets the base's folder. */
  onBase: boolean
  token: string
  endpoint: string
  mcpConfigPath: string
  /** userData/ops-mcp/<terminalId>/<runId>: the config, removed with the token. */
  dir: string
  guarantee: 'tools-and-local-shell' | 'tools-only'
  ctx: OpsRunContext
  /** The gate and tool handlers, so the operator can run a runbook script from the UI. */
  session: OpsSession
  abort: AbortController
}
const terminalOps = new Map<string, TerminalOpsSession>()
// A second request for the same terminal while the first is still checking hosts gets
// the first one's answer rather than a second run.
const terminalOpsOpening = new Map<string, Promise<TerminalOpsResult>>()

type TerminalOpsResult =
  | {
      ok: true
      runId: string
      env: Record<string, string>
      mcpConfigPath: string
      guarantee: 'tools-and-local-shell' | 'tools-only'
      /** The CLI's first message, for the renderer to pass to the terminal (initialPrompt). */
      initialPrompt: string
      /** Exactly one of these: the Claude session to continue, or the new id to create
       *  under. The renderer passes it to the terminal as is. */
      resumeSessionId?: string
      pinSessionId?: string
    }
  | { ok: false; error: string }

function terminalOpsReply(s: TerminalOpsSession): TerminalOpsResult {
  return {
    ok: true,
    runId: s.runId,
    // MCP_TOOL_TIMEOUT: Claude Code gives an MCP call far less than a modal wait plus a
    // ten-minute exec by default; the other CLIs take their timeouts from the config file.
    env: { ARGOS_OPS_PIPE: s.endpoint, ARGOS_OPS_TOKEN: s.token, MCP_TOOL_TIMEOUT: String(3 * OPS_MAX_TIMEOUT_MS) },
    mcpConfigPath: s.mcpConfigPath,
    guarantee: s.guarantee,
    initialPrompt: s.initialPrompt,
    ...(s.resumeSessionId ? { resumeSessionId: s.resumeSessionId } : {}),
    ...(s.pinSessionId ? { pinSessionId: s.pinSessionId } : {})
  }
}

/**
 * The Claude session of a new ops run (INTERVENTION_HISTORY_PLAN §2): resuming a run whose
 * session id is logged and whose transcript is still on disk continues that conversation;
 * anything else creates under a new pinned id. Undefined when the run to resume is not in
 * the ledger: a resume of a run this machine never saw is refused, not guessed at.
 */
async function opsSessionFor(
  intervention: OpsIntervention
): Promise<{ ok: true; resumeSessionId?: string; pinSessionId?: string } | { ok: false; error: string }> {
  const { resumesRunId, runbookPath } = intervention
  if (!resumesRunId) return { ok: true, pinSessionId: randomUUID() }
  const r = await getOpsLedger().readRun(resumesRunId)
  if (!r.ok) return { ok: false, error: t('main.ipc.ops.ledgerUnreadable', { error: r.error }) }
  const start = r.lines.find((l) => l.event.kind === 'run.start')
  if (start?.event.kind !== 'run.start') return { ok: false, error: t('main.ipc.ops.resumeRunUnknown', { runId: resumesRunId }) }
  const sid = start.event.cliSessionId
  // The terminal runs in the runbook folder under the default Claude config (no account).
  if (sid && localTranscriptExists(runbookPath, sid)) return { ok: true, resumeSessionId: sid }
  return { ok: true, pinSessionId: randomUUID() }
}

/** Log run.end for a terminal's ops session (once), revoke its token and remove its config. */
async function endTerminalOps(terminalId: string, r: { ok: boolean; error?: string; aborted?: boolean }): Promise<void> {
  const s = terminalOps.get(terminalId)
  if (!s) return
  terminalOps.delete(terminalId)
  revokeToken(s.token)
  // Ends a pending approval or sudo prompt and any exec still running on a host.
  s.abort.abort()
  removeOpsMcpConfig(s.dir)
  await finishOpsRun(s.ctx, { ok: r.ok, costUsd: 0, ...(r.aborted ? { aborted: true } : {}), ...(r.error ? { error: r.error } : {}) })
  leaveClientFile(s.ctx)
}

/**
 * Once run.end is in the ledger, leave the sanitised client report in the reports folder
 * for the report skill to convert (see clientFileAtRunEnd for which runs get one). Not
 * awaited, and a failure is only logged: the run has already closed.
 */
function leaveClientFile(ctx: OpsRunContext): void {
  void (async () => {
    try {
      const r = await writeClientFileAtRunEnd(getOpsLedger(), ctx.runId, opsDir('reportsDir'), {
        hostGroups: ctx.runbook.policy.hosts,
        hosts: opsHostRefs()
      })
      if (!r.ok) console.error(`[ops] could not leave the client file for run ${ctx.runId}: ${r.error}`)
    } catch (e) {
      console.error(`[ops] could not leave the client file for run ${ctx.runId}: ${e instanceof Error ? e.message : String(e)}`)
    }
  })()
}

function endAllTerminalOps(reason: string): void {
  for (const id of [...terminalOps.keys()]) void endTerminalOps(id, { ok: false, aborted: true, error: reason })
}

/**
 * "Hand over to a runbook": log run.handover in the diagnosis an intervention follows, then
 * end that diagnosis as finished (run.end ok, not aborted like a Stop). Called once the
 * intervention's run has opened, so the line names it, and before its CLI starts. A
 * diagnosis still live in a terminal logs through its own session (its timeline sees the
 * line) and the renderer closes its CLI after; one already ended gets the line appended
 * to the ledger after its run.end, which readers fold by run id like any other line. A
 * diagnosis already handed over (a Restart of the intervention) is left as it is.
 */
async function handOverParent(parentRunId: string, childRunId: string, runbook: string, childTerminalId: string): Promise<void> {
  const event = { kind: 'run.handover' as const, runId: parentRunId, childRunId, runbook }
  const live = [...terminalOps.entries()].find(([id, s]) => id !== childTerminalId && s.runId === parentRunId && !s.ctx.ended)
  if (live) {
    await live[1].ctx.log(event)
    await endTerminalOps(live[0], { ok: true })
    return
  }
  const ledger = getOpsLedger()
  const lines = await ledger.readRun(parentRunId)
  if (!lines.ok) return
  const start = lines.lines.find((l) => l.event.kind === 'run.start')
  if (start?.event.kind !== 'run.start' || lines.lines.some((l) => l.event.kind === 'run.handover')) return
  const r = await ledger.append(event)
  if (!r.ok) return
  try {
    send('ops:event', { appSessionId: start.event.appSessionId, runId: parentRunId, line: JSON.parse(r.raw) })
  } catch {
    // The timeline is a view; the ledger line is already on disk.
  }
}

async function openTerminalOps(terminalId: string, intervention: OpsIntervention): Promise<TerminalOpsResult> {
  // Claude Code only (39badc7): the one CLI whose own shell and file tools can be switched off.
  const provider: OpsCli = 'claude'
  const { runbookPath, scope, task, ticket, client, parentRunId, resumesRunId, relatedRunIds, onBase } = intervention
  const interventionKey = JSON.stringify([
    runbookPath,
    scope,
    task,
    ticket ?? '',
    client ?? '',
    parentRunId ?? '',
    resumesRunId ?? '',
    relatedRunIds ?? [],
    !!onBase
  ])
  const existing = terminalOps.get(terminalId)
  if (existing && !existing.ctx.ended) {
    // A remount reattaches to the same live pty, whose CLI holds this token: hand back the
    // same session, or the running relay is orphaned.
    if (existing.interventionKey === interventionKey) return terminalOpsReply(existing)
    await endTerminalOps(terminalId, { ok: false, aborted: true, error: 'replaced by a new ops session on the same terminal' })
  }

  // Which Claude session the CLI runs in, decided before the run opens so run.start logs it.
  const cli = await opsSessionFor(intervention)
  if (!cli.ok) return cli
  const cliSessionId = cli.resumeSessionId ?? cli.pinSessionId

  const abort = new AbortController()
  // Once per run: a full disk fails every line after the first, and one notice says it.
  let ledgerFailureShown = false
  const opened = await openOpsSession({
    appSessionId: terminalId,
    runbookPath,
    scope,
    task,
    ...(ticket ? { ticket } : {}),
    ...(client ? { client } : {}),
    ...(parentRunId ? { parentRunId } : {}),
    ...(resumesRunId ? { resumesRunId } : {}),
    ...(relatedRunIds?.length ? { relatedRunIds } : {}),
    ...(cliSessionId ? { cliSessionId } : {}),
    model: `${provider} CLI (terminal)`,
    ledger: getOpsLedger(),
    executor: getOpsExecutor(),
    t,
    abort,
    loadRunbook: onBase ? (dir: string) => loadRunbookOnBase(dir, builtinRunbookDir('intervention')) : loadRunbook,
    readScript,
    hostAddress: opsHostAddress,
    syslog: { operator: opsOperator(), sshUser: (hostId) => listHosts().find((h) => h.id === hostId)?.username ?? '' },
    ask: async ({ tool, input, ops: context }, callSignal) => {
      // A withdrawn call ends its prompt the way a stop does: it leaves both UIs.
      const linked = callSignal ? anySignal([abort.signal, callSignal]) : null
      try {
        const d = await requestToolApproval(terminalId, tool, input, linked?.signal ?? abort.signal, context)
        return {
          allow: d.allow,
          ...(d.stop ? { stop: true } : {}),
          ...(d.skipSteps?.length ? { skipSteps: d.skipSteps } : {}),
          ...(d.unanswered ? { unanswered: true } : {})
        }
      } finally {
        linked?.dispose()
      }
    },
    askSecret: (req) => requestOpsSecret(terminalId, req, abort.signal),
    askOperator: (req) => requestOpsOperator(terminalId, req, abort.signal),
    onEvent: (line) => send('ops:event', { appSessionId: terminalId, runId: line.event.runId, line }),
    onLedgerError: (error) => {
      if (ledgerFailureShown) return
      ledgerFailureShown = true
      notifyCompanion(t('main.opsLedger.failed.title'), t('main.opsLedger.failed.body', { error }))
    }
  })
  if (!opened.ok) return { ok: false, error: opened.error }

  const { ctx } = opened
  const dir = path.join(app.getPath('userData'), 'ops-mcp', terminalId, ctx.runId)
  try {
    const { endpoint } = await startOpsBridge({ socketDir: app.getPath('userData') })
    const token = newOpsToken()
    const env = { ARGOS_OPS_PIPE: endpoint, ARGOS_OPS_TOKEN: token }
    const config = writeOpsMcpConfig(dir, provider, opsRelayCommand(process.execPath, app.getAppPath(), path.join), env, {
      runbookPath: ctx.runbook.ref.path
    })
    registerToken(token, bridgeSessionFor(opened))
    // A resume that continues its conversation says so on the --resume step; the create
    // step behind it (should the resume fail) gets the variant for a model that remembers
    // nothing. Any other launch has one message, for the create step.
    const promptOpts = {
      planRequired: ctx.planRequired,
      ...(relatedRunIds?.length ? { related: relatedRunIds } : {}),
      ...(onBase ? { baseDir: builtinRunbookDir('intervention') } : {})
    }
    const freshPrompt = interventionPrompt(task, {
      ...promptOpts,
      ...(resumesRunId ? { resume: { runId: resumesRunId, conversation: false } } : {})
    })
    const s: TerminalOpsSession = {
      runId: ctx.runId,
      runbookPath,
      interventionKey,
      initialPrompt:
        resumesRunId && cli.resumeSessionId
          ? interventionPrompt(task, { ...promptOpts, resume: { runId: resumesRunId, conversation: true } })
          : freshPrompt,
      ...(cli.resumeSessionId ? { resumeSessionId: cli.resumeSessionId, resumeFallbackPrompt: freshPrompt } : {}),
      ...(cli.pinSessionId ? { pinSessionId: cli.pinSessionId } : {}),
      provider,
      onBase: !!onBase,
      token,
      endpoint,
      mcpConfigPath: config.path,
      dir,
      guarantee: provider === 'claude' ? 'tools-and-local-shell' : 'tools-only',
      ctx,
      session: opened,
      abort
    }
    terminalOps.set(terminalId, s)
    // Only now is the intervention's run known to start, so the diagnosis's line can name it.
    if (parentRunId) await handOverParent(parentRunId, ctx.runId, ctx.runbook.ref.name, terminalId)
    return terminalOpsReply(s)
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    removeOpsMcpConfig(dir)
    // The ledger stays in English; the operator gets it in their language.
    await finishOpsRun(ctx, { ok: false, costUsd: 0, error: `Could not start the ops bridge: ${detail}` })
    return { ok: false, error: t('main.ipc.ops.bridgeFailed', { error: detail }) }
  }
}

// The timeline's "Stop run" for a terminal's ops session (plan H4). endTerminalOps aborts
// the session's controller (a pending approval or sudo prompt, any exec in flight on a
// host), revokes the relay's token and logs run.end as aborted; the CLI itself keeps
// running, but its ops calls are refused from here on.
ipcMain.handle('ops:stop', async (_, terminalId: string): Promise<{ ok: boolean }> => {
  if (typeof terminalId !== 'string' || !terminalOps.has(terminalId)) return { ok: false }
  await endTerminalOps(terminalId, { ok: false, aborted: true, error: 'stopped by the operator' })
  return { ok: true }
})

// The Scripts list of a live ops session, and the operator's click on one. A run goes
// through the same gate, approvals and ledger as the model's call; only the plan is skipped.
ipcMain.handle('ops:scripts', (_, terminalId: string) => {
  const s = typeof terminalId === 'string' ? terminalOps.get(terminalId) : undefined
  if (!s || s.ctx.ended) return { ok: false, error: t('main.ipc.ops.noLiveSession') }
  return { ok: true, scripts: listOperatorScripts(s.ctx) }
})

// The script as it is on disk, for the eye in the Scripts list. readScript checks the
// name against the policy and the file against its pinned hash, so what is shown is what
// would run.
ipcMain.handle('ops:script-source', async (_, terminalId: string, name: unknown) => {
  const s = typeof terminalId === 'string' ? terminalOps.get(terminalId) : undefined
  if (!s || s.ctx.ended) return { ok: false, error: t('main.ipc.ops.noLiveSession') }
  if (typeof name !== 'string') return { ok: false, error: t('main.ipc.ops.scriptNameRequired') }
  const r = await s.ctx.readScript(s.ctx.runbook, name)
  return r.ok ? { ok: true, text: r.content.toString('utf-8'), sha256: r.sha256 } : { ok: false, error: r.error }
})

// The run header's "Refer to an intervention…" (INTERVENTION_HISTORY_PLAN §4): the
// operator points a live run at an earlier one. Only a run the model could itself read
// through past_interventions (one that touched a host in this run's scope), logged as
// run.referenced before the line is handed back; the renderer types the line into the CLI.
ipcMain.handle('ops:reference', async (_, terminalId: unknown, refRunId: unknown) => {
  const s = typeof terminalId === 'string' ? terminalOps.get(terminalId) : undefined
  if (!s || s.ctx.ended) return { ok: false, error: t('main.ipc.ops.noLiveSession') }
  if (!isRunId(refRunId)) return { ok: false, error: t('main.ipc.ops.invalidRunId') }
  const all = await earlierRunsInScope(s.ctx, RUN_LIST_MAX)
  if (!all.ok) return { ok: false, error: t('main.ipc.ops.ledgerUnreadable', { error: all.error }) }
  const item = all.runs.find((r) => r.runId === refRunId)
  if (!item) return { ok: false, error: t('main.ipc.ops.referenceOutOfScope') }
  const logged = await s.ctx.log({ kind: 'run.referenced', runId: s.runId, refRunId, by: 'operator' })
  if (!logged.ok) return { ok: false, error: t('main.ipc.ops.referenceNotLogged') }
  return { ok: true, line: referenceLine(item) }
})

// A terminal can only be typed into one line at a time (raw "\n" is not bracketed paste
// on ConPTY), so a long prompt — the standup's board and history — is written to a file
// under userData/prompts and the terminal is told to read it. One file per session,
// overwritten on each use; nothing else reads the folder.
ipcMain.handle(
  'prompts:write',
  async (_, sessionId: string, text: string): Promise<{ ok: true; path: string } | { ok: false; error: string }> => {
    if (typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) return { ok: false, error: t('main.ipc.prompts.invalidSessionId') }
    if (typeof text !== 'string' || text.length > 512 * 1024) return { ok: false, error: t('main.ipc.prompts.textInvalid') }
    try {
      const dir = path.join(app.getPath('userData'), 'prompts')
      await fs.promises.mkdir(dir, { recursive: true })
      const file = path.join(dir, `${sessionId}.md`)
      await fs.promises.writeFile(file, text, 'utf8')
      return { ok: true, path: file }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }
)

ipcMain.handle('ops:terminal-session', async (_, terminalId: string, intervention: unknown) => {
  if (typeof terminalId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(terminalId)) return { ok: false, error: t('main.ipc.ops.invalidTerminalId') }
  const parsed = parseIntervention(intervention, t, builtinRunbookDir)
  if ('error' in parsed) return { ok: false, error: parsed.error }
  const pending = terminalOpsOpening.get(terminalId)
  if (pending) return pending
  const opening = openTerminalOps(terminalId, parsed).finally(() => terminalOpsOpening.delete(terminalId))
  terminalOpsOpening.set(terminalId, opening)
  return opening
})

// ─── Approvals (ops) ──────────────────────────────────────────────────────────

// Pending tool-approval prompts, keyed by an approval id, awaiting a renderer decision.
interface ApprovalDecision {
  allow: boolean
  updatedInput?: Record<string, unknown>
  /** Ops calls only: "deny and stop the run" (plan §3.4). */
  stop?: boolean
  /** Ops plans only: 0-based indices of the plan steps the operator skipped. */
  skipSteps?: number[]
  /** Set when no one answered: the prompt was ended by a stop or a withdrawn call (or never shown). */
  unanswered?: boolean
}
// Each entry keeps the request exactly as it was sent, so a reloaded renderer can pull
// it back (`ops:pending`) instead of leaving the run waiting on a prompt nobody sees.
const pendingApprovals = new Map<string, { req: Record<string, unknown>; finish: (d: ApprovalDecision) => void }>()

let approvalSeq = 0
function nextApprovalId(): string {
  approvalSeq += 1
  return `appr_${approvalSeq}_${approvalSeq * 2654435761 % 1000000}`
}

function requestToolApproval(
  appSessionId: string,
  tool: string,
  input: Record<string, unknown>,
  signal: AbortSignal,
  ops?: ApprovalOpsContext
): Promise<ApprovalDecision> {
  if (signal.aborted) return Promise.resolve({ allow: false, unanswered: true })
  const approvalId = nextApprovalId()
  return new Promise((resolve) => {
    const finish = (decision: ApprovalDecision) => {
      signal.removeEventListener('abort', onAbort)
      pendingApprovals.delete(approvalId)
      resolveApprovalEverywhere(approvalId)
      resolve(decision)
    }
    const onAbort = () => finish({ allow: false, unanswered: true })
    const req = { appSessionId, approvalId, tool, input, ...(ops ? { ops } : {}) }
    pendingApprovals.set(approvalId, { req, finish })
    signal.addEventListener('abort', onAbort, { once: true })
    send('agent:approval-request', req)
    if (mainWindowInactive()) {
      toastApprovals.add(approvalId)
      sendToToast('toast:approval', req)
      showToast()
      flagAttention('approval')
    }
  })
}

ipcMain.handle(
  'agent:approval-response',
  (
    _,
    payload: { approvalId: string; allow: boolean; updatedInput?: Record<string, unknown>; stop?: boolean; skipSteps?: unknown }
  ) => {
    const resolver = pendingApprovals.get(payload.approvalId)?.finish
    if (resolver) {
      pendingApprovals.delete(payload.approvalId)
      resolver({
        allow: payload.allow,
        updatedInput: payload.updatedInput,
        // Only whole numbers get through; the session drops any that name no skippable step.
        ...(payload.allow === true && Array.isArray(payload.skipSteps)
          ? { skipSteps: payload.skipSteps.filter((i): i is number => Number.isInteger(i)) }
          : {}),
        // A stop is always a deny, whatever else the payload says.
        ...(payload.stop === true ? { stop: true, allow: false } : {})
      })
    }
    // Whoever answered (main-window modal OR toast), tell both UIs to drop it.
    resolveApprovalEverywhere(payload.approvalId)
    return { ok: true }
  }
)

// Pending secret prompts of ops runs (the sudo password of a host, plan §4), keyed by a
// request id. Main window only: a password never goes to the toast. The value lives in
// the run's memory and is never logged.
const pendingSecrets = new Map<string, { req: Record<string, unknown>; finish: (value: string | null) => void }>()
let secretSeq = 0

function requestOpsSecret(
  appSessionId: string,
  req: { hostId: string; hostName: string; prompt: string },
  signal: AbortSignal
): Promise<string | null> {
  if (signal.aborted) return Promise.resolve(null)
  secretSeq += 1
  const requestId = `secret_${secretSeq}_${Date.now().toString(36)}`
  return new Promise((resolve) => {
    const finish = (value: string | null) => {
      signal.removeEventListener('abort', onAbort)
      pendingSecrets.delete(requestId)
      resolve(value)
    }
    const onAbort = () => finish(null)
    const payload = { appSessionId, requestId, hostId: req.hostId, hostName: req.hostName, prompt: req.prompt }
    pendingSecrets.set(requestId, { req: payload, finish })
    signal.addEventListener('abort', onAbort, { once: true })
    send('ops:secret-request', payload)
    flagAttention('approval')
    tellCompanionOpsWaiting(appSessionId, req.prompt)
  })
}

ipcMain.handle('ops:secret-response', (_, payload: { requestId: string; value: string | null }) => {
  const resolver = payload && typeof payload.requestId === 'string' ? pendingSecrets.get(payload.requestId)?.finish : undefined
  if (resolver) resolver(typeof payload.value === 'string' ? payload.value : null)
  return { ok: true }
})

// Pending ask_operator requests of ops runs: a command the model may not run, waiting
// for the operator to run it in their own session and paste the output. Keyed by a
// request id; `askId` is the ledger's id for the same ask. Main window only: the answer
// is a paste. A stopped run or a closed terminal resolves it as declined.
const pendingOperatorAsks = new Map<string, { req: Record<string, unknown>; finish: (output: string | null) => void }>()
let operatorAskSeq = 0

function requestOpsOperator(
  appSessionId: string,
  req: { runId: string; askId: string; cmd: string; why: string; hostId?: string; hostName?: string; expect?: string },
  signal: AbortSignal
): Promise<string | null> {
  if (signal.aborted) return Promise.resolve(null)
  operatorAskSeq += 1
  const requestId = `operator_${operatorAskSeq}_${Date.now().toString(36)}`
  return new Promise((resolve) => {
    const finish = (output: string | null) => {
      signal.removeEventListener('abort', onAbort)
      pendingOperatorAsks.delete(requestId)
      resolve(output)
    }
    const onAbort = () => finish(null)
    const payload = {
      appSessionId,
      runId: req.runId,
      requestId,
      askId: req.askId,
      cmd: req.cmd,
      why: req.why,
      ...(req.hostId !== undefined ? { hostId: req.hostId } : {}),
      ...(req.hostName !== undefined ? { hostName: req.hostName } : {}),
      ...(req.expect !== undefined ? { expect: req.expect } : {})
    }
    pendingOperatorAsks.set(requestId, { req: payload, finish })
    signal.addEventListener('abort', onAbort, { once: true })
    send('ops:operator-request', payload)
    flagAttention('approval')
    tellCompanionOpsWaiting(appSessionId, req.why || req.cmd)
  })
}

ipcMain.handle('ops:operator-response', (_, payload: { requestId: string; output: string | null }) => {
  const resolver = payload && typeof payload.requestId === 'string' ? pendingOperatorAsks.get(payload.requestId)?.finish : undefined
  if (resolver) resolver(typeof payload.output === 'string' ? payload.output : null)
  return { ok: true }
})

// Every ops prompt still waiting, each exactly as it was sent on its channel. A renderer
// that reloads (Ctrl+R, a crash, an HMR remount) lost its queues; it pulls them back from
// here on mount. `toastApprovalIds` says which approvals the toast window is showing.
ipcMain.handle('ops:pending', () => ({
  approvals: [...pendingApprovals.values()].map((p) => p.req),
  secrets: [...pendingSecrets.values()].map((p) => p.req),
  hostSecrets: pendingHostSecretRequests(),
  operatorAsks: [...pendingOperatorAsks.values()].map((p) => p.req),
  toastApprovalIds: [...toastApprovals]
}))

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
const assistantIpc = registerAssistantIpc({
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

/**
 * Folders a run is working in right now.
 *
 * Renaming a folder out from under a running chat breaks it, so the move refuses
 * while one is in flight. This is a courtesy check, not the guarantee: a session
 * started but never saved has no file to read a path from, and an open terminal
 * holding the directory is invisible here entirely. The real backstop is the
 * operating system refusing the rename, which the move reports as it comes.
 */
function busyProjectPaths(): string[] {
  const out = new Set<string>()
  const infos = new Map(listTerminals().map((t) => [t.id, t]))
  for (const id of busyTerminalSet) {
    // The pty's own working folder, whatever opened it (a chat, an ops terminal).
    const cwd = infos.get(id)?.cwd
    if (cwd) out.add(cwd)
    // A chat's terminal is `chatterm_<sessionId>` (renderer lib/terminal-id.ts): its
    // session's project folder, in case the CLI was started below or beside it.
    const m = /^chatterm_([A-Za-z0-9_-]{1,128})$/.exec(id)
    if (!m) continue
    try {
      const s = readJsonFile<{ projectPath?: string }>(path.join(sessionsDir(), `${m[1]}.json`))
      if (s.projectPath) out.add(s.projectPath)
    } catch {
      // Unsaved session — nothing to read a path from.
    }
  }
  return [...out]
}

// ─── Terminal (embedded PTY) ────────────────────────────────────────────────

/**
 * A terminal's CLI started or stopped working (plan H5): the taskbar bar and, on
 * busy→idle with the window out of view, the success badge. Decorative: never let it
 * disturb the terminal.
 */
function onTerminalBusy(id: string, busy: boolean): void {
  try {
    const change = noteTerminalBusy(busyTerminalSet, id, busy)
    if (change.kind === 'none') return
    updateRunIndicators(runsInFlight())
    if (change.kind === 'started') {
      forgetTerminalAlert(terminalKey(id))
      return
    }
    // flagAttention is a no-op while the window has focus.
    flagAttention('success')
    companionTerminalIdle(id, 'finished')
  } catch {
    /* indicators are decorative */
  }
}

/** A pty that went away without an idle transition: drop it from the count, quietly. */
function dropBusyTerminal(id: string): void {
  if (!busyTerminalSet.delete(id)) return
  updateRunIndicators(runsInFlight())
}

ipcMain.handle(
  'terminal:create',
  async (
    _,
    id: string,
    opts: {
      cwd?: string
      accountId?: string
      wslDistro?: string
      remoteHostId?: string
      provider?: 'claude' | 'codex' | 'gemini'
      resumeSessionId?: string
      pinSessionId?: string
      /** An ops terminal: what ops:terminal-session returned (env + config), forwarded as is. */
      ops?: { env: Record<string, string>; mcpConfigPath: string }
      /** The chat's first message, for a Claude launch to take on its command line. */
      initialPrompt?: string
      cols: number
      rows: number
    }
  ) => {
    // Returns { ok, shell, cliLaunched, reused, buffer }. The scrollback of a reused pty comes
    // back in this invoke result rather than over 'terminal:data' on purpose — that way the
    // renderer controls the ordering itself and can replay history before any live chunk.
    // A resumed ops intervention's create-step fallback message is main's own, from the
    // terminal's ops session, never the renderer's (see TerminalOpsSession).
    const live = opts?.ops ? terminalOps.get(id) : undefined
    const fallback =
      live && !live.ctx.ended && live.resumeSessionId && live.resumeSessionId === opts.resumeSessionId ? live.resumeFallbackPrompt : undefined
    // Whether the CLI also gets the base intervention's folder is main's own too: it comes
    // from the live ops session, whatever the renderer sent.
    const ops = opts?.ops ? { env: opts.ops.env, mcpConfigPath: opts.ops.mcpConfigPath, onBase: !!(live && !live.ctx.ended && live.onBase) } : undefined
    const r = await createTerminal(
      id,
      { ...opts, ...(ops ? { ops } : {}), resumeFallbackPrompt: fallback },
      (tid, data) => send('terminal:data', { id: tid, data }),
      (tid, exitCode) => {
        send('terminal:exit', { id: tid, exitCode })
        // terminal.ts forgets an exited pty's busy state without an idle transition.
        dropBusyTerminal(tid)
        refreshPopoutTitle(tid, { busy: false, waiting: false })
        terminalClaudeSessions.delete(tid)
        forgetTerminalAlert(terminalKey(tid))
        // One ops run per CLI launch: the pty going away ends it.
        void endTerminalOps(tid, exitCode === 0 ? { ok: true } : { ok: false, error: `the terminal exited with code ${exitCode}` })
      },
      // Pushed on the transition rather than polled: the renderer turns this straight into
      // a running dot, and a poll slow enough to be cheap would be too slow to be right.
      (tid, busy) => {
        send('terminal:busy', { id: tid, busy })
        refreshPopoutTitle(tid, { busy })
        onTerminalBusy(tid, busy)
      },
      // The CLI asking for the user back, read out of its own output — see
      // terminal-osc-pure.ts. `waiting` separates "it needs you" from "it is done".
      (tid, waiting) => {
        send('terminal:notify', { id: tid, waiting })
        refreshPopoutTitle(tid, { waiting })
        try {
          companionTerminalIdle(tid, waiting ? 'waiting' : 'finished')
        } catch {
          /* the pet is decorative here too */
        }
      }
    )
    // A Claude chat's session id, so Claude Code's hook about it lands on this terminal.
    const claudeSid = opts?.resumeSessionId || opts?.pinSessionId
    if (r.ok && claudeSid && (opts.provider ?? 'claude') === 'claude') terminalClaudeSessions.set(id, claudeSid)
    // A fresh pty with another CLI (a reused one keeps whatever it already runs).
    else if (r.ok && !r.reused && (opts.provider ?? 'claude') !== 'claude') terminalClaudeSessions.delete(id)
    // A session opened for a terminal that then failed to start would otherwise stay open
    // with no pty to end it.
    if (!r.ok && terminalOps.has(id)) void endTerminalOps(id, { ok: false, error: r.error ?? 'the terminal did not start' })
    return r
  }
)
// Which ptys are mid-burst right now. The renderer hears transitions only from the moment
// it subscribes, so it seeds itself from this — otherwise a chat already working when the
// window opened would stay dark until it next changed state.
ipcMain.handle('terminal:busy-list', () => busyTerminals())
// And which ones are waiting on the user, seeded for the same reason: a chat parked on an
// approval when the window opened would otherwise look like one that had simply finished.
ipcMain.handle('terminal:waiting-list', () => waitingTerminals())
ipcMain.on('terminal:write', (_, id: string, data: string) => writeTerminal(id, data))
ipcMain.on('terminal:resize', (_, id: string, cols: number, rows: number) =>
  resizeTerminal(id, cols, rows)
)
// "Send password" in a remote chat's ssh terminal: the main window only, by a click there, as
// for remote-shell:send-secret. The host and its secret are resolved in terminal.ts from the
// terminal id; nothing secret comes back.
ipcMain.handle('terminal:send-secret', (e, id: unknown, opts: unknown) =>
  e.sender !== getMainWindow()?.webContents
    ? { ok: false, reason: 'unknown-shell' }
    : !labsActionAllowed(isLabsOn())
      ? { ok: false, reason: 'labs-off' }
      : terminalSendSecret(id, opts)
)
// Only whether a prompt is showing, and of which kind: never the text around it.
setTerminalSecretHintSink((id, kind) => send('terminal:secret-hint', { id, kind }))
// killTerminal drops the pty without its onExit, so a closed ops terminal ends its run here.
// A run still open at that point was cut short (Restart kills the pty without an ops:stop
// first, aborting any exec in flight), so it ends as aborted. A run already ended (a Stop,
// the pty's own exit) is no longer in terminalOps and finishOpsRun logs run.end only once,
// so its outcome is never rewritten.
const TERMINAL_CLOSED = { ok: false, aborted: true, error: 'the terminal was closed' } as const
ipcMain.handle('terminal:kill', (_, id: string) => {
  const r = killTerminal(id)
  dropBusyTerminal(id)
  terminalClaudeSessions.delete(id)
  forgetTerminalAlert(terminalKey(id))
  void endTerminalOps(id, TERMINAL_CLOSED)
  return r
})
// The ptys this process holds, for the terminal grid. No consumer count: unmounting
// a terminal view never kills anything, so there is nothing to reference-count.
ipcMain.handle('terminal:list', () => listTerminals())
ipcMain.handle(
  'terminal:start-cli',
  async (
    _,
    id: string,
    provider: 'claude' | 'codex' | 'gemini',
    resumeSessionId?: string,
    pinSessionId?: string
  ) => {
    // Antigravity may need its installer: the user is asked first (agy-install.ts).
    const agyMode = provider === 'gemini' ? await agyModeForTerminal(id) : undefined
    const sid = resumeSessionId || pinSessionId
    if (provider === 'claude' && typeof sid === 'string' && sid) terminalClaudeSessions.set(id, sid)
    // Another CLI in a pty that ran Claude: a hook about that old session is not about it.
    else if (provider !== 'claude') terminalClaudeSessions.delete(id)
    return startCliInTerminal(id, provider, resumeSessionId, pinSessionId, agyMode)
  }
)

// ─── Planner ──────────────────────────────────────────────────────────────────

ipcMain.handle('planner:get', (_, weekStart: string) => getWeek(weekStart))
/** `planner:save`: a week saved as given. Also what a confirmed Planner card of Argos saves through. */
function plannerSave(week: WeekPlan): WeekPlan {
  return saveWeek(week)
}
ipcMain.handle('planner:save', (_, week: WeekPlan) => plannerSave(week))

// ─── Sprints (Scrum board / standups / burndown) ───────────────────────────────

ipcMain.handle('sprint:list', () => loadSprints())
/** `sprint:save`: a sprint saved as given, and the Companion told (its promoted todos read
 *  through to the sprint). Also what a confirmed sprint move of Argos saves through. */
function sprintSave(sprint: Sprint): Sprint {
  const saved = saveSprint(sprint)
  companionSprintChanged()
  return saved
}
ipcMain.handle('sprint:save', (_, sprint: Sprint) => sprintSave(sprint))

/**
 * A Planner card of Argos the user confirmed (assistant-ipc.ts), run through the same paths
 * as the Planner's own controls: the task is added as the Planner's "add a task" adds it and
 * saved as `planner:save` saves; the item is moved as the sprint board's "move" moves it and
 * both sprints saved as `sprint:save` saves (the shared edits are in
 * src/shared/assistant-planner.ts). Everything is read again from disk at the click: an
 * item that left its sprint, or a sprint closed or gone since, is not moved. The main
 * window is told, so a Planner it shows reads the change instead of saving over it.
 */
function applyPlannerIntent(intent: PlannerIntent): boolean {
  switch (intent.kind) {
    case 'planner-task': {
      // A week that cannot be read is not added to: the card fails rather than save over it.
      let current: WeekPlan
      try {
        current = getWeek(intent.weekStart)
      } catch {
        return false
      }
      const next = withPlannerTask(current, { title: intent.title, day: plannerDayIndex(intent.day) }, randomUUID())
      if (!next) return false
      plannerSave(next)
      sendToMainWindow('planner:changed', { weekStart: intent.weekStart })
      return true
    }
    case 'sprint-move': {
      const sprints = listSprints()
      const from = sprints.find((s) => s.id === intent.fromSprintId)
      const to = sprints.find((s) => s.id === intent.toSprintId)
      const moved = from && to ? moveSprintItem(from, to, intent.itemId, Date.now()) : null
      if (!moved) return false
      // The target first: a failure between the two writes leaves the item in both, never in neither.
      sprintSave(moved.to)
      sprintSave(moved.from)
      sendToMainWindow('sprints:changed')
      return true
    }
  }
}
ipcMain.handle('sprint:delete', (_, id: string) => {
  const left = deleteSprint(id)
  companionSprintChanged()
  return left
})

/**
 * The companion's layer 2 (plan §5.1): one line plus the date context to the model, the
 * answer checked and turned into a ParsedCapture; null on any failure (no account,
 * offline, a model error, bad JSON, the timeout, Esc). Shaped like `standup:generate`:
 * same policy, same provider resolution — the companion has no account picker, so it is
 * the provider's default account — and nothing else from the app goes with it.
 */
async function askModelForWhen(
  text: string,
  now: number,
  prefs: CompanionPrefs,
  local: ParsedCapture,
  abort: AbortController
): Promise<ParsedCapture | null> {
  const env = buildSubprocessEnv()
  // No claude.ai connectors: the policy is strict, and this stops them connecting at all.
  env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false'
  const policy = resolvePolicy({ profile: 'headless-reasoning' })
  const providerId = providerFor(policy.model)
  if (providerId !== 'claude') Object.assign(env, providerAccountEnv(providerId))
  const timer = setTimeout(() => abort.abort('timeout'), MODEL_TIMEOUT_MS)
  // An engine that ignores the abort must not hold the capture past the timeout.
  const aborted = new Promise<null>((resolve) => {
    if (abort.signal.aborted) resolve(null)
    else abort.signal.addEventListener('abort', () => resolve(null), { once: true })
  })
  try {
    const prompt = buildWhenPrompt({
      text,
      now,
      language: currentLanguage() === 'pt-PT' ? 'pt-PT' : 'en',
      leadMinutes: prefs.leadMinutes,
      morningHour: prefs.morningHour
    })
    const stream = getEngine(providerId).run({
      prompt: buildPrompt(prompt, undefined, undefined, '') as string,
      ...policy,
      cwd: os.homedir(),
      env,
      abortController: abort,
      permissionMode: 'bypassPermissions'
    })
    const collected = collectText(stream)
    // Lost to the timeout or Esc, its later rejection is nobody's to handle.
    collected.catch(() => {})
    const out = await Promise.race([collected, aborted])
    if (!out || abort.signal.aborted) return null
    if (out.isError) {
      console.warn('[companion] the model could not read the date:', out.errorText || 'model error')
      return null
    }
    const parsed = parsedFromModel(extractJson(out.text), local, { now, leadMinutes: prefs.leadMinutes, morningHour: prefs.morningHour })
    if (!parsed) console.warn('[companion] the model answered with an unusable date')
    return parsed
  } catch (err: unknown) {
    if (!abort.signal.aborted) console.warn('[companion] the model could not read the date:', err instanceof Error ? err.message : String(err))
    return null
  } finally {
    clearTimeout(timer)
  }
}

ipcMain.handle(
  'planner:assist',
  async (
    _,
    payload: {
      mode: PlannerAssistMode
      week: WeekPlan
      notes?: string
      images?: { mediaType: string; data: string }[]
      model?: string
      accountId?: string
    }
  ) => {
    const abort = new AbortController()
    const env = buildSubprocessEnv()
    // No claude.ai connectors: the policy is strict, and this stops them connecting at all.
    env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false'
    const policy = resolvePolicy({ profile: 'headless-reasoning', requestedModel: payload.model })
    // Account env depends on which provider the resolved model belongs to — `accountId` is
    // interpreted as an account of THAT provider, not always Claude.
    const providerId = providerFor(policy.model)
    if (providerId === 'claude') {
      const configDir = accountConfigDir(payload.accountId)
      if (configDir) {
        env.CLAUDE_CONFIG_DIR = configDir
        delete env.ANTHROPIC_API_KEY
      }
    } else {
      Object.assign(env, providerAccountEnv(providerId, payload.accountId))
    }
    try {
      const stream = getEngine(providerFor(policy.model)).run({
        prompt: buildPrompt(buildAssistPrompt(payload.mode, payload.week, payload.notes), payload.images, undefined, '') as string,
        ...policy,
        cwd: os.homedir(),
        env,
        abortController: abort,
        permissionMode: 'bypassPermissions'
      })

      const out = await withTimeout(collectText(stream), abort, PLANNER_ASSIST_TIMEOUT_MS)
      if (!out) return { ok: false as const, error: t('main.ipc.ai.timedOut', { s: PLANNER_ASSIST_TIMEOUT_MS / 1000 }), costUsd: 0 }
      const { text, costUsd, isError, errorText } = out

      if (isError) return { ok: false as const, error: errorText || t('main.ipc.ai.modelError'), costUsd }
      try {
        const data = extractJson(text)
        return { ok: true as const, data, costUsd }
      } catch {
        return { ok: false as const, error: t('main.ipc.ai.unparsableJson'), raw: text, costUsd }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      return { ok: false as const, error: msg, costUsd: 0 }
    }
  }
)

// ─── Standup generation (git log + board state → draft standup) ─────────────────

ipcMain.handle(
  'standup:generate',
  async (
    _,
    payload: {
      projectPath?: string
      date: string
      boardSummary?: string
      model?: string
      accountId?: string
    }
  ) => {
    const abort = new AbortController()
    const env = buildSubprocessEnv()
    // No claude.ai connectors: the policy is strict, and this stops them connecting at all.
    env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false'
    const policy = resolvePolicy({ profile: 'headless-reasoning', requestedModel: payload.model })
    // Account env depends on which provider the resolved model belongs to — `accountId` is
    // interpreted as an account of THAT provider, not always Claude.
    const providerId = providerFor(policy.model)
    if (providerId === 'claude') {
      const configDir = accountConfigDir(payload.accountId)
      if (configDir) {
        env.CLAUDE_CONFIG_DIR = configDir
        delete env.ANTHROPIC_API_KEY
      }
    } else {
      Object.assign(env, providerAccountEnv(providerId, payload.accountId))
    }
    let commits: { date: string; subject: string }[] = []
    try {
      if (payload.projectPath) {
        // 7-day window (not 3) so a standup still has commit context across weekends/gaps —
        // the prompt scopes "yesterday" to commits on or just before the standup date itself.
        commits = (await getLog(payload.projectPath, 7, true)).map((c) => ({ date: c.date, subject: c.subject }))
      }
    } catch {
      /* git is best-effort context — a failure just means no commits in the digest */
    }
    try {
      const stream = getEngine(providerFor(policy.model)).run({
        prompt: buildPrompt(buildStandupPrompt(payload.date, commits, payload.boardSummary), undefined, undefined, '') as string,
        ...policy,
        cwd: os.homedir(),
        env,
        abortController: abort,
        permissionMode: 'bypassPermissions'
      })
      const out = await withTimeout(collectText(stream), abort, STANDUP_TIMEOUT_MS)
      if (!out) return { ok: false as const, error: t('main.ipc.ai.timedOut', { s: STANDUP_TIMEOUT_MS / 1000 }), costUsd: 0, commitCount: commits.length }
      const { text, costUsd, isError, errorText } = out
      if (isError) return { ok: false as const, error: errorText || t('main.ipc.ai.modelError'), costUsd, commitCount: commits.length }
      try {
        const data = extractJson(text)
        return { ok: true as const, data, costUsd, commitCount: commits.length }
      } catch {
        return { ok: false as const, error: t('main.ipc.ai.unparsableJson'), raw: text, costUsd, commitCount: commits.length }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      return { ok: false as const, error: msg, costUsd: 0, commitCount: commits.length }
    }
  }
)

// ─── Sprint backfill (a forge's MCP → sprint items) ─────────────────────────────

ipcMain.handle(
  'sprint:backfill',
  async (
    _,
    payload: {
      projectPath?: string
      instructions?: string
      model?: string
      accountId?: string
      probe?: boolean
      kind?: BackfillKind
      /** Overrides the forge derived from the git remote. */
      forge?: Forge
    }
  ) => {
    const model = payload.model || getConfig().defaultModel

    // Find the forge MCP wherever it lives — local ~/.claude.json OR a WSL distro's.
    let servers: { name: string; source: string; scope?: string; url?: string; config?: Record<string, unknown> }[] = []
    try {
      servers = await listMcpServers()
    } catch {
      servers = []
    }
    // Which forge this project actually uses decides which MCP to run against, and
    // every noun in the prompt. The caller can say; otherwise the git remote does.
    const remoteUrl = payload.projectPath ? await getRemoteUrl(payload.projectPath) : ''
    const fromRemote = payload.projectPath ? forgeFromRemote(remoteUrl) : null
    const picked = pickForgeServer(servers, payload.forge ?? fromRemote)
    if (!picked) {
      return {
        ok: false as const,
        error: t('main.ipc.ai.noForgeMcp'),
        costUsd: 0
      }
    }
    const { server: forgeServer, forge } = picked

    // The run cannot read .git/config itself (no file tool, not in the project folder), so
    // the remote goes in the prompt, without any credential it holds.
    const remote = remoteForPrompt(remoteUrl)
    const promptText = payload.probe
      ? buildProjectProbePrompt(payload.instructions, forge, remote)
      : buildBacklogBackfillPrompt(payload.instructions, payload.kind ?? 'issues', forge, remote)
    const readTools = forgeReadToolNames(forgeServer.name, forge)

    // ── WSL-hosted MCP: run that distro's own `claude -p` so its stdio server loads.
    // `source` is the distro name for WSL servers, 'local' otherwise.
    if (forgeServer.source && forgeServer.source !== 'local') {
      const res = await runWslOneShot(forgeServer.source, promptText, {
        model,
        // No built-in tool at all (`tools` is what removes them; `allowedTools` only
        // auto-approves), and the distro's $HOME unless the forge server is the project's.
        tools: [],
        allowedTools: readTools,
        noAccountConnectors: true,
        cwd: wslBackfillCwd(forgeServer.scope, uncToWslPath(payload.projectPath) ?? undefined),
        timeoutMs: BACKFILL_TIMEOUT_MS
      })
      if (!res.ok) return { ok: false as const, error: res.error || t('main.ipc.ai.wslBackfillFailed'), costUsd: 0 }
      try {
        const parsed = extractJson(res.text)
        if (payload.probe) return { ok: true as const, data: { ...(parsed as object), forge }, costUsd: 0 }
        const { items, warning } = filterBackfillRows(parsed, payload.kind ?? 'issues', forge)
        return { ok: true as const, data: { ...(parsed as object), items, forge }, warning, costUsd: 0 }
      } catch {
        return { ok: false as const, error: t('main.ipc.ai.unparsableJson'), raw: res.text, costUsd: 0 }
      }
    }

    // ── Local MCP: SDK path with the forge server alone (sprint-backfill-run-pure.ts).
    const serverConfig = forgeServerConfig(forgeServer.name, forgeServer.config, mcpServersForProject(payload.projectPath))
    if (!serverConfig) return { ok: false as const, error: t('main.ipc.ai.noForgeMcp'), costUsd: 0 }
    const abort = new AbortController()
    const env = buildSubprocessEnv()
    // No claude.ai connectors: the forge server comes from ~/.claude.json, never the account.
    env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false'
    const policy = resolvePolicy({
      profile: 'mcp-ask',
      requestedModel: payload.model,
      mcpToolNames: readTools
    })
    // Account env depends on which provider the resolved model belongs to — `accountId` is
    // interpreted as an account of THAT provider, not always Claude.
    const providerId = providerFor(policy.model)
    if (providerId === 'claude') {
      const configDir = accountConfigDir(payload.accountId)
      if (configDir) {
        env.CLAUDE_CONFIG_DIR = configDir
        delete env.ANTHROPIC_API_KEY
      }
    } else {
      Object.assign(env, providerAccountEnv(providerId, payload.accountId))
    }
    try {
      const stream = getEngine(providerFor(policy.model)).run({
        prompt: buildPrompt(promptText, undefined, undefined, '') as string,
        ...backfillRunRequest({ policy, serverName: forgeServer.name, serverConfig, home: os.homedir() }),
        env,
        abortController: abort
      })
      const out = await withTimeout(collectText(stream), abort, BACKFILL_TIMEOUT_MS)
      if (!out) return { ok: false as const, error: t('main.ipc.ai.timedOut', { s: BACKFILL_TIMEOUT_MS / 1000 }), costUsd: 0 }
      const { text, costUsd, isError, errorText } = out
      if (isError) return { ok: false as const, error: errorText || t('main.ipc.ai.modelError'), costUsd }
      try {
        const data = extractJson(text)
        if (payload.probe) return { ok: true as const, data: { ...(data as object), forge }, costUsd }
        const { items, warning } = filterBackfillRows(data, payload.kind ?? 'issues', forge)
        return { ok: true as const, data: { ...(data as object), items, forge }, warning, costUsd }
      } catch {
        return { ok: false as const, error: t('main.ipc.ai.unparsableJson'), raw: text, costUsd }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      return { ok: false as const, error: msg, costUsd: 0 }
    }
  }
)

// ─── Sessions: the app's chat records (sessions-ipc.ts) ─────────────────────────

registerSessionsIpc()

