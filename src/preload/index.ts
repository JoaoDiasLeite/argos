import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  ApprovalRequest,
  AssistantPrefs,
  AssistantPresence,
  AssistantSpeakMessage,
  ChatPopoutSpec,
  CompanionBubbleAnchor,
  CompanionBubblePayload,
  CompanionCharacter,
  CompanionList,
  CompanionPetFacing,
  CompanionPetSize,
  CompanionPetState,
  CompanionVoiceStatus,
  ElectronAPI,
  ForwardStatus,
  HostSecretRequest,
  OpsLiveEvent,
  OpsOperatorRequest,
  OpsRunsCursor,
  OpsSecretRequest,
  PlanUsageReport,
  RemoteShellDataEvent,
  RemoteShellExitEvent,
  RemoteShellSecretHintEvent,
  TerminalBusyEvent,
  TerminalDataEvent,
  TerminalExitEvent,
  TerminalNotifyEvent,
  UiPrefs,
  UpdaterState,
  VpnStatusEvent
} from '../shared/ipc-contract'

/** A Claude Code conversation addressed from outside the app (see notify-hook-pure.ts). */
interface CcSessionTarget {
  sourceId?: string
  encodedDir: string
  sessionId: string
}

contextBridge.exposeInMainWorld('electronAPI', {
  // For the few settings that only exist on one OS (the Explorer menu, the wording
  // of "start at login").
  platform: process.platform,

  setZoom: (factor: number) => ipcRenderer.invoke('app:set-zoom', factor),

  // Auto-update
  updaterState: () => ipcRenderer.invoke('updater:state'),
  updaterCheck: () => ipcRenderer.invoke('updater:check'),
  updaterInstall: () => ipcRenderer.invoke('updater:install'),

  // Dev instance (npm run dev)
  devIsDev: () => ipcRenderer.invoke('dev:is-dev'),
  devSyncFromProd: () => ipcRenderer.invoke('dev:sync-from-prod'),

  // Profile export / import (Settings)
  profileExportCandidates: () => ipcRenderer.invoke('profile:export-candidates'),
  profileExport: (req: unknown) => ipcRenderer.invoke('profile:export', req),
  profileImportPreview: () => ipcRenderer.invoke('profile:import-preview'),
  profileImport: (req: unknown) => ipcRenderer.invoke('profile:import', req),
  profileShowFile: (filePath: string) => ipcRenderer.invoke('profile:show-file', filePath),
  profileRelaunch: () => ipcRenderer.invoke('profile:relaunch'),
  onUpdaterEvent: (cb: (data: UpdaterState) => void) => {
    const fn = (_: unknown, data: UpdaterState) => cb(data)
    ipcRenderer.on('updater:event', fn)
    return () => ipcRenderer.removeListener('updater:event', fn)
  },

  // Tray / quick-launcher overlay — events received by the MAIN window
  onNewChat: (cb: (folderPath?: string) => void) => {
    const fn = (_: unknown, folderPath?: string) => cb(folderPath)
    ipcRenderer.on('app:new-chat', fn)
    return () => ipcRenderer.removeListener('app:new-chat', fn)
  },
  onOverlayPrompt: (cb: (payload: { prompt: string }) => void) => {
    const fn = (_: unknown, payload: { prompt: string }) => cb(payload)
    ipcRenderer.on('app:overlay-prompt', fn)
    return () => ipcRenderer.removeListener('app:overlay-prompt', fn)
  },
  onOpenSession: (cb: (sessionId: string) => void) => {
    const fn = (_: unknown, sessionId: string) => cb(sessionId)
    ipcRenderer.on('app:open-session', fn)
    return () => ipcRenderer.removeListener('app:open-session', fn)
  },
  // A conversation named by an `argos://session` deep link — a notification click.
  onOpenCcSession: (cb: (target: CcSessionTarget) => void) => {
    const fn = (_: unknown, target: CcSessionTarget) => cb(target)
    ipcRenderer.on('app:open-cc-session', fn)
    return () => ipcRenderer.removeListener('app:open-cc-session', fn)
  },
  notifyHookInfo: () => ipcRenderer.invoke('notify-hook:info'),
  notifyHookInstall: () => ipcRenderer.invoke('notify-hook:install'),

  // Quick-launcher overlay — calls made by the OVERLAY window
  overlaySubmit: (payload: { prompt: string }) =>
    ipcRenderer.send('overlay:submit', payload),
  overlayOpenSession: (sessionId: string) => ipcRenderer.send('overlay:open-session', sessionId),
  overlayOpenMain: () => ipcRenderer.send('overlay:open-main'),
  overlayHide: () => ipcRenderer.send('overlay:hide'),
  overlayShortcut: () => ipcRenderer.invoke('overlay:shortcut'),
  onOverlayShown: (cb: () => void) => {
    const fn = () => cb()
    ipcRenderer.on('overlay:shown', fn)
    return () => ipcRenderer.removeListener('overlay:shown', fn)
  },

  // Window controls (custom frameless title bar)
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowMaximizeToggle: () => ipcRenderer.invoke('window:maximize-toggle'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  windowIsMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  windowGetBounds: () => ipcRenderer.invoke('window:get-bounds'),
  windowSetBounds: (bounds: { x: number; y: number; width: number; height: number }) =>
    ipcRenderer.send('window:set-bounds', bounds),
  onWindowMaximized: (cb: (maximized: boolean) => void) => {
    const fn = (_: unknown, maximized: boolean) => cb(maximized)
    ipcRenderer.on('window:maximized', fn)
    return () => ipcRenderer.removeListener('window:maximized', fn)
  },
  // macOS full screen, so the title bar can drop the room it keeps for the traffic lights.
  windowIsFullScreen: () => ipcRenderer.invoke('window:is-fullscreen'),
  onWindowFullScreen: (cb: (fullScreen: boolean) => void) => {
    const fn = (_: unknown, fullScreen: boolean) => cb(fullScreen)
    ipcRenderer.on('window:fullscreen', fn)
    return () => ipcRenderer.removeListener('window:fullscreen', fn)
  },
  // Microphone permission (the companion's voice): the macOS prompt, and the OS page to grant it.
  ensureMicrophoneAccess: () => ipcRenderer.invoke('mic:ensure-access'),
  openMicrophoneSettings: () => ipcRenderer.invoke('mic:open-settings'),

  // Auth
  authStatus: () => ipcRenderer.invoke('auth:status'),
  setAuthMode: (mode: string) => ipcRenderer.invoke('auth:set-mode', mode),
  setApiKey: (key: string) => ipcRenderer.invoke('auth:set-api-key', key),
  hasApiKey: () => ipcRenderer.invoke('auth:has-api-key'),

  // Accounts (multiple Claude Code logins)
  accountsList: () => ipcRenderer.invoke('accounts:list'),
  accountsAdd: (name: string) => ipcRenderer.invoke('accounts:add', name),
  accountsRename: (id: string, name: string) => ipcRenderer.invoke('accounts:rename', id, name),
  accountsRemove: (id: string) => ipcRenderer.invoke('accounts:remove', id),
  accountsSetDefault: (id: string) => ipcRenderer.invoke('accounts:set-default', id),
  accountsLogin: (id: string) => ipcRenderer.invoke('accounts:login', id),


  // Provider accounts (multiple Codex / Gemini logins)
  providerAccountsList: (provider: string) => ipcRenderer.invoke('provider-accounts:list', provider),
  providerAccountsAdd: (provider: string, name: string) =>
    ipcRenderer.invoke('provider-accounts:add', provider, name),
  providerAccountsRename: (provider: string, id: string, name: string) =>
    ipcRenderer.invoke('provider-accounts:rename', provider, id, name),
  providerAccountsRemove: (provider: string, id: string) =>
    ipcRenderer.invoke('provider-accounts:remove', provider, id),
  providerAccountsSetDefault: (provider: string, id: string) =>
    ipcRenderer.invoke('provider-accounts:set-default', provider, id),
  providerAccountsLogin: (provider: string, id: string) =>
    ipcRenderer.invoke('provider-accounts:login', provider, id),

  // Codex plan-usage badge (the Codex analog of ccPlanUsage below)
  codexUsage: (force?: boolean) => ipcRenderer.invoke('codex-usage:get', force),
  // Antigravity's badge, keyed the same way (its one account is 'default')
  agyUsage: (force?: boolean) => ipcRenderer.invoke('agy-usage:get', force),
  // Every limit window of either, for the Usage view
  toolLimits: (provider: 'codex' | 'gemini', force?: boolean) => ipcRenderer.invoke('limits:get', provider, force),
  toolUsage: (provider: 'codex' | 'gemini', force?: boolean) => ipcRenderer.invoke('tool-usage:get', provider, force),

  // Approvals (ops terminals)
  onApprovalRequest: (cb: (data: ApprovalRequest) => void) => {
    const fn = (_: unknown, data: ApprovalRequest) => cb(data)
    ipcRenderer.on('agent:approval-request', fn)
    return () => ipcRenderer.removeListener('agent:approval-request', fn)
  },
  respondApproval: (payload: unknown) => ipcRenderer.invoke('agent:approval-response', payload),
  // An approval was answered (by the toast or the main modal): drop it in the other UI.
  onApprovalResolved: (cb: (approvalId: string) => void) => {
    const fn = (_: unknown, approvalId: string) => cb(approvalId)
    ipcRenderer.on('approval:resolved', fn)
    return () => ipcRenderer.removeListener('approval:resolved', fn)
  },

  // Approval toast window (calls made by / events received in the TOAST window)
  onToastApproval: (cb: (data: ApprovalRequest) => void) => {
    const fn = (_: unknown, data: ApprovalRequest) => cb(data)
    ipcRenderer.on('toast:approval', fn)
    return () => ipcRenderer.removeListener('toast:approval', fn)
  },
  toastOpenMain: () => ipcRenderer.send('toast:open-main'),

  // A chat popped out into its own window (src/main/chat-popout.ts)
  popoutOpen: (spec: unknown, atCursor?: boolean) => ipcRenderer.invoke('popout:open', spec, atCursor),
  popoutCursorOutside: () => ipcRenderer.invoke('popout:cursor-outside'),
  popoutSpec: (sessionId: string) => ipcRenderer.invoke('popout:spec', sessionId),
  popoutFocus: (sessionId: string) => ipcRenderer.invoke('popout:focus', sessionId),
  popoutClose: (sessionId: string) => ipcRenderer.invoke('popout:close', sessionId),
  popoutList: () => ipcRenderer.invoke('popout:list'),
  onPopoutClosed: (cb: (sessionId: string) => void) => {
    const fn = (_: unknown, sessionId: string) => cb(sessionId)
    ipcRenderer.on('popout:closed', fn)
    return () => ipcRenderer.removeListener('popout:closed', fn)
  },
  popoutUpdate: (sessionId: string, patch: { name?: string }) => ipcRenderer.invoke('popout:update', sessionId, patch),
  // A server in a window of its own (src/main/server-window.ts)
  serverWindowOpen: (hostId: string) => ipcRenderer.invoke('server-window:open', hostId),
  serverWindowSpec: () => ipcRenderer.invoke('server-window:spec'),
  serverWindowList: () => ipcRenderer.invoke('server-window:list'),
  onServerWindowClosed: (cb: (hostId: string) => void) => {
    const fn = (_: unknown, hostId: string) => cb(hostId)
    ipcRenderer.on('server-window:closed', fn)
    return () => ipcRenderer.removeListener('server-window:closed', fn)
  },
  onPopoutSpecChanged: (cb: (spec: ChatPopoutSpec) => void) => {
    const fn = (_: unknown, spec: ChatPopoutSpec) => cb(spec)
    ipcRenderer.on('popout:spec-changed', fn)
    return () => ipcRenderer.removeListener('popout:spec-changed', fn)
  },

  // Config / models
  eurRate: () => ipcRenderer.invoke('eur-rate:get'),
  getConfig: () => ipcRenderer.invoke('config:get'),
  getModels: () => ipcRenderer.invoke('config:models'),
  setDefaultModel: (modelId: string) => ipcRenderer.invoke('config:set-default-model', modelId),
  cliUpdatesState: () => ipcRenderer.invoke('cli-updates:state'),
  cliUpdatesSetAuto: (on: boolean) => ipcRenderer.invoke('cli-updates:set-auto', on),
  cliUpdatesWait: () => ipcRenderer.invoke('cli-updates:wait'),
  cliUpdatesRun: () => ipcRenderer.invoke('cli-updates:run'),
  setProviderEnabled: (id: string, on: boolean) => ipcRenderer.invoke('config:set-provider-enabled', id, on),
  setLimits: (limits: unknown) => ipcRenderer.invoke('config:set-limits', limits),
  setUiPrefs: (prefs: unknown) => ipcRenderer.invoke('config:set-ui', prefs),
  // Broadcast to every window whenever the resolved appearance changes — including
  // from the OS flipping light/dark while mode is 'system', which no renderer can see.
  onUiPrefs: (cb: (ui: UiPrefs) => void) => {
    const fn = (_: unknown, ui: UiPrefs) => cb(ui)
    ipcRenderer.on('config:ui', fn)
    return () => ipcRenderer.removeListener('config:ui', fn)
  },
  accessibilitySupport: () => ipcRenderer.invoke('accessibility:support'),
  onAccessibilitySupport: (cb: (on: boolean) => void) => {
    const fn = (_: unknown, on: unknown) => cb(on === true)
    ipcRenderer.on('accessibility:support-changed', fn)
    return () => ipcRenderer.removeListener('accessibility:support-changed', fn)
  },
  setSystemPrefs: (prefs: unknown) => ipcRenderer.invoke('config:set-system', prefs),
  // The hidden "experimental features" switch, and its change broadcast to every window.
  setLabs: (on: boolean) => ipcRenderer.invoke('config:set-labs', on),
  onLabs: (cb: (on: boolean) => void) => {
    const fn = (_: unknown, on: unknown) => cb(on === true)
    ipcRenderer.on('config:labs', fn)
    return () => ipcRenderer.removeListener('config:labs', fn)
  },
  // Developer mode (the Alpha menu's lock), and its broadcast.
  setDevMode: (on: boolean) => ipcRenderer.invoke('config:set-dev-mode', on),
  onDevMode: (cb: (on: boolean) => void) => {
    const fn = (_: unknown, on: unknown) => cb(on === true)
    ipcRenderer.on('config:dev-mode', fn)
    return () => ipcRenderer.removeListener('config:dev-mode', fn)
  },
  // Argos, the assistant (labs): ask, stop, and the answer as it streams.
  assistantAsk: (payload: unknown) => ipcRenderer.invoke('assistant:ask', payload),
  assistantStop: (askId: string) => ipcRenderer.invoke('assistant:stop', askId),
  // A proposal card's button and its dismiss (phase 5): the intent comes back once, or null.
  // A todo card is run by main, with what the user left in its fields (`edit`).
  assistantProposalConfirm: (id: string, edit?: unknown) => ipcRenderer.invoke('assistant:proposal-confirm', id, edit),
  assistantProposalDismiss: (id: string) => ipcRenderer.invoke('assistant:proposal-dismiss', id),
  // The small window's card button: main confirms the card itself and tells the main window.
  assistantProposalOpen: (id: string, edit?: unknown) => ipcRenderer.invoke('assistant:proposal-open', id, edit),
  // The main window hears the intent main confirmed for a card clicked in the small window.
  onAssistantIntent: (cb: (intent: unknown) => void) => {
    const fn = (_: unknown, intent: unknown) => cb(intent)
    ipcRenderer.on('assistant:intent', fn)
    return () => ipcRenderer.removeListener('assistant:intent', fn)
  },
  assistantInterventionOutcome: (appSessionId: string) => ipcRenderer.invoke('assistant:intervention-outcome', appSessionId),
  // What Argos keeps: saved conversations, the user's facts, its own usage tally.
  assistantHistoryList: () => ipcRenderer.invoke('assistant:history-list'),
  assistantHistoryGet: (conversationId: string) => ipcRenderer.invoke('assistant:history-get', conversationId),
  assistantHistoryForget: () => ipcRenderer.invoke('assistant:history-forget'),
  assistantFactsList: () => ipcRenderer.invoke('assistant:facts-list'),
  assistantFactsAdd: (text: string) => ipcRenderer.invoke('assistant:facts-add', text),
  assistantFactsDelete: (id: string) => ipcRenderer.invoke('assistant:facts-delete', id),
  assistantUsage: (days: number) => ipcRenderer.invoke('assistant:usage', days),
  // Outside the main view (phase 4): presence (the main window says it, the summon window
  // and the orb hear it), the counts for the chips and the morning line, the summon window.
  assistantSetPresence: (presence: unknown) => ipcRenderer.send('assistant:presence', presence),
  assistantPresence: () => ipcRenderer.invoke('assistant:presence-get'),
  onAssistantPresence: (cb: (presence: AssistantPresence) => void) => {
    const fn = (_: unknown, presence: AssistantPresence) => cb(presence)
    ipcRenderer.on('assistant:presence', fn)
    return () => ipcRenderer.removeListener('assistant:presence', fn)
  },
  assistantGlance: () => ipcRenderer.invoke('assistant:glance'),
  assistantSummonHide: () => ipcRenderer.send('assistant:summon-hide'),
  assistantOpenMain: () => ipcRenderer.send('assistant:open-main'),
  assistantOrbDrag: (phase: 'start' | 'end' | 'cancel') => ipcRenderer.send('assistant:orb-drag', phase),
  assistantSummonShortcut: () => ipcRenderer.invoke('assistant:summon-shortcut'),
  // Voice (phase 6). In: push-to-talk in the main or summon window, transcribed by main with
  // the companion's dictation (status and install stay companion.voiceStatus/voiceInstall).
  // Out: main sends what to say to the window that asked; the window says when it ended.
  assistantVoiceTranscribe: (wav: ArrayBuffer) => ipcRenderer.invoke('assistant:voice-transcribe', wav),
  assistantVoicePrepare: () => ipcRenderer.send('assistant:voice-prepare'),
  assistantVoicePhase: (phase: 'idle' | 'recording' | 'transcribing') => ipcRenderer.send('assistant:voice-phase', phase),
  onAssistantSpeak: (cb: (msg: AssistantSpeakMessage) => void) => {
    const fn = (_: unknown, msg: AssistantSpeakMessage) => cb(msg)
    ipcRenderer.on('assistant:speak', fn)
    return () => ipcRenderer.removeListener('assistant:speak', fn)
  },
  onAssistantSpeechStop: (cb: (msg: { id: string }) => void) => {
    const fn = (_: unknown, msg: { id: string }) => cb(msg)
    ipcRenderer.on('assistant:speech-stop', fn)
    return () => ipcRenderer.removeListener('assistant:speech-stop', fn)
  },
  assistantSpeechEnded: (id: string, reason: 'done' | 'no-voice' | 'failed') => ipcRenderer.send('assistant:speech-ended', { id, reason }),
  assistantSpeechBarge: () => ipcRenderer.send('assistant:speech-barge'),
  onAssistantDelta: (cb: (data: { askId: string; text: string }) => void) => {
    const fn = (_: unknown, data: { askId: string; text: string }) => cb(data)
    ipcRenderer.on('assistant:delta', fn)
    return () => ipcRenderer.removeListener('assistant:delta', fn)
  },
  onAssistantLookup: (cb: (data: { askId: string; tool: string | null }) => void) => {
    const fn = (_: unknown, data: { askId: string; tool: string | null }) => cb(data)
    ipcRenderer.on('assistant:lookup', fn)
    return () => ipcRenderer.removeListener('assistant:lookup', fn)
  },
  // The assistant orb's switch (Alpha menu), and its broadcast.
  setAssistant: (on: boolean) => ipcRenderer.invoke('config:set-assistant', on),
  onAssistant: (cb: (on: boolean) => void) => {
    const fn = (_: unknown, on: unknown) => cb(on === true)
    ipcRenderer.on('config:assistant', fn)
    return () => ipcRenderer.removeListener('config:assistant', fn)
  },
  // Argos's settings (under labs and its switch), and their broadcast.
  setAssistantPrefs: (patch: unknown) => ipcRenderer.invoke('config:set-assistant-prefs', patch),
  onAssistantPrefs: (cb: (prefs: AssistantPrefs) => void) => {
    const fn = (_: unknown, prefs: AssistantPrefs) => cb(prefs)
    ipcRenderer.on('config:assistant-prefs', fn)
    return () => ipcRenderer.removeListener('config:assistant-prefs', fn)
  },
  setOpsPrefs: (patch: unknown) => ipcRenderer.invoke('config:set-ops', patch),
  opsDirs: () => ipcRenderer.invoke('config:ops-dirs'),
  setCompanionPrefs: (patch: unknown) => ipcRenderer.invoke('config:set-companion', patch),

  // Desktop companion — calls made by the PET and BUBBLE windows (and the main window's list)
  companion: {
    list: () => ipcRenderer.invoke('companion:list'),
    capture: (text: string, source: 'text' | 'voice' = 'text', id?: string) =>
      ipcRenderer.invoke('companion:capture', { text, source, id }),
    captureCancel: (id: string) => ipcRenderer.invoke('companion:capture-cancel', id),
    undo: (id: string, kind: 'todo' | 'note') => ipcRenderer.invoke('companion:undo', id, kind),
    update: (todo: unknown) => ipcRenderer.invoke('companion:update', todo),
    delete: (id: string) => ipcRenderer.invoke('companion:delete', id),
    obsidianInfo: (dir: string) => ipcRenderer.invoke('companion:obsidian-info', dir),
    obsidianExport: () => ipcRenderer.invoke('companion:obsidian-export'),
    done: (id: string, done: boolean) => ipcRenderer.invoke('companion:done', id, done),
    promote: (id: string) => ipcRenderer.invoke('companion:promote', id),
    unlink: (id: string) => ipcRenderer.invoke('companion:unlink', id),
    snooze: (id: string, option: unknown) => ipcRenderer.invoke('companion:snooze', id, option),
    dismiss: (id: string) => ipcRenderer.invoke('companion:dismiss', id),
    dnd: (untilMs: number | null) => ipcRenderer.invoke('companion:dnd', untilMs),
    state: () => ipcRenderer.invoke('companion:state'),
    zoom: () => ipcRenderer.invoke('companion:zoom'),
    bubbleSize: (width: number, height: number) => ipcRenderer.send('companion:bubble-size', { width, height }),
    bubbleClose: () => ipcRenderer.send('companion:bubble-close'),
    dragStart: () => ipcRenderer.send('companion:drag-start'),
    dragEnd: () => ipcRenderer.send('companion:drag-end'),
    openMain: () => ipcRenderer.send('companion:open-main'),
    terminalOpen: (key: string) => ipcRenderer.send('companion:terminal-open', key),
    planOpen: () => ipcRenderer.send('companion:plan-open'),
    summon: () => ipcRenderer.send('companion:summon'),
    pet: () => ipcRenderer.send('companion:pet'),
    petMenu: () => ipcRenderer.send('companion:pet-menu'),
    onShown: (cb: () => void) => {
      const fn = () => cb()
      ipcRenderer.on('companion:shown', fn)
      return () => ipcRenderer.removeListener('companion:shown', fn)
    },
    onBubbleMode: (cb: (bubble: CompanionBubblePayload) => void) => {
      const fn = (_: unknown, bubble: CompanionBubblePayload) => cb(bubble)
      ipcRenderer.on('companion:bubble-mode', fn)
      return () => ipcRenderer.removeListener('companion:bubble-mode', fn)
    },
    onBubbleAnchor: (cb: (anchor: CompanionBubbleAnchor) => void) => {
      const fn = (_: unknown, anchor: CompanionBubbleAnchor) => cb(anchor)
      ipcRenderer.on('companion:bubble-anchor', fn)
      return () => ipcRenderer.removeListener('companion:bubble-anchor', fn)
    },
    onPetState: (cb: (state: CompanionPetState) => void) => {
      const fn = (_: unknown, state: CompanionPetState) => cb(state)
      ipcRenderer.on('companion:pet-state', fn)
      return () => ipcRenderer.removeListener('companion:pet-state', fn)
    },
    onPetFacing: (cb: (facing: CompanionPetFacing) => void) => {
      const fn = (_: unknown, facing: CompanionPetFacing) => cb(facing)
      ipcRenderer.on('companion:pet-facing', fn)
      return () => ipcRenderer.removeListener('companion:pet-facing', fn)
    },
    onPetSize: (cb: (size: CompanionPetSize) => void) => {
      const fn = (_: unknown, size: CompanionPetSize) => cb(size)
      ipcRenderer.on('companion:pet-size', fn)
      return () => ipcRenderer.removeListener('companion:pet-size', fn)
    },
    onPetCharacter: (cb: (character: CompanionCharacter) => void) => {
      const fn = (_: unknown, character: CompanionCharacter) => cb(character)
      ipcRenderer.on('companion:pet-character', fn)
      return () => ipcRenderer.removeListener('companion:pet-character', fn)
    },
    onCaptureThinking: (cb: (id: string) => void) => {
      const fn = (_: unknown, id: string) => cb(id)
      ipcRenderer.on('companion:capture-thinking', fn)
      return () => ipcRenderer.removeListener('companion:capture-thinking', fn)
    },
    onChanged: (cb: (list: CompanionList) => void) => {
      const fn = (_: unknown, list: CompanionList) => cb(list)
      ipcRenderer.on('companion:changed', fn)
      return () => ipcRenderer.removeListener('companion:changed', fn)
    },
    // Dictation (companion-voice.ts): status and first-use install from the bubble and
    // Settings; recording and transcription from the bubble only (main checks the sender).
    voiceStatus: () => ipcRenderer.invoke('companion:voice-status'),
    voiceInstall: () => ipcRenderer.invoke('companion:voice-install'),
    voiceCancelInstall: () => ipcRenderer.invoke('companion:voice-cancel-install'),
    voiceTranscribe: (wav: ArrayBuffer) => ipcRenderer.invoke('companion:voice-transcribe', wav),
    voicePrepare: () => ipcRenderer.send('companion:voice-prepare'),
    voicePhase: (phase: string) => ipcRenderer.send('companion:voice-phase', phase),
    onVoiceProgress: (cb: (status: CompanionVoiceStatus) => void) => {
      const fn = (_: unknown, status: CompanionVoiceStatus) => cb(status)
      ipcRenderer.on('companion:voice-progress', fn)
      return () => ipcRenderer.removeListener('companion:voice-progress', fn)
    },
    onVoiceToggle: (cb: () => void) => {
      const fn = () => cb()
      ipcRenderer.on('companion:voice-toggle', fn)
      return () => ipcRenderer.removeListener('companion:voice-toggle', fn)
    },
    onBubbleHidden: (cb: () => void) => {
      const fn = () => cb()
      ipcRenderer.on('companion:bubble-hidden', fn)
      return () => ipcRenderer.removeListener('companion:bubble-hidden', fn)
    }
  },

  // Claude Code data
  ccSources: () => ipcRenderer.invoke('cc:sources'),
  ccListProjects: () => ipcRenderer.invoke('cc:list-projects'),
  ccListSessions: (sourceId: string, encodedDir: string, archived?: boolean) =>
    ipcRenderer.invoke('cc:list-sessions', sourceId, encodedDir, archived),
  ccChatTranscript: (cwd: string, sessionId: string, preferSourceId?: string) =>
    ipcRenderer.invoke('cc:chat-transcript', cwd, sessionId, preferSourceId),
  ccUsage: (force?: boolean) => ipcRenderer.invoke('cc:usage', force),
  ccPlanUsage: (force?: boolean) => ipcRenderer.invoke('cc:plan-usage', force),
  // Live plan-usage updates pushed from the main-process watcher.
  onPlanUsage: (cb: (report: PlanUsageReport) => void) => {
    const fn = (_: unknown, report: PlanUsageReport) => cb(report)
    ipcRenderer.on('plan:update', fn)
    return () => ipcRenderer.removeListener('plan:update', fn)
  },
  // Main process asks the renderer to switch to a view (e.g. from a notification click).
  onOpenView: (cb: (view: string) => void) => {
    const fn = (_: unknown, view: string) => cb(view)
    ipcRenderer.on('app:open-view', fn)
    return () => ipcRenderer.removeListener('app:open-view', fn)
  },
  ccSearch: (query: string, scope?: { sourceId: string; encodedDir: string }) =>
    ipcRenderer.invoke('cc:search', query, scope),

  ccSessionPeek: (sourceId: string, encodedDir: string, sessionId: string, archived?: boolean) =>
    ipcRenderer.invoke('cc:session-peek', sourceId, encodedDir, sessionId, archived),
  ccSessionArchive: (sourceId: string, encodedDir: string, sessionId: string) =>
    ipcRenderer.invoke('cc:session-archive', sourceId, encodedDir, sessionId),
  ccSessionUnarchive: (sourceId: string, encodedDir: string, sessionId: string) =>
    ipcRenderer.invoke('cc:session-unarchive', sourceId, encodedDir, sessionId),
  ccSessionDelete: (sourceId: string, encodedDir: string, sessionId: string, archived?: boolean) =>
    ipcRenderer.invoke('cc:session-delete', sourceId, encodedDir, sessionId, archived),
  ccSessionRename: (
    sourceId: string,
    encodedDir: string,
    sessionId: string,
    title: string,
    archived?: boolean
  ) => ipcRenderer.invoke('cc:session-rename', sourceId, encodedDir, sessionId, title, archived),
  ccChatRename: (cwd: string, sessionId: string, title: string, preferSourceId?: string) =>
    ipcRenderer.invoke('cc:chat-rename', cwd, sessionId, title, preferSourceId),
  ccSessionMove: (
    sourceId: string,
    encodedDir: string,
    sessionId: string,
    toSourceId: string,
    toEncodedDir: string,
    archived?: boolean
  ) =>
    ipcRenderer.invoke(
      'cc:session-move',
      sourceId,
      encodedDir,
      sessionId,
      toSourceId,
      toEncodedDir,
      archived
    ),
  ccFavorites: () => ipcRenderer.invoke('cc:favorites'),
  ccSetFavorite: (sourceId: string, encodedDir: string, on: boolean) =>
    ipcRenderer.invoke('cc:set-favorite', sourceId, encodedDir, on),

  // Project-level lifecycle. Archiving a project is a preference — organisation, not
  // files — and deliberately orthogonal to archiving a session, which moves one.
  ccProjectArchive: (sourceId: string, encodedDir: string, on: boolean) =>
    ipcRenderer.invoke('cc:project-archive', sourceId, encodedDir, on),
  ccProjectDelete: (sourceId: string, encodedDir: string) =>
    ipcRenderer.invoke('cc:project-delete', sourceId, encodedDir),
  ccProjectMove: (sourceId: string, encodedDir: string, toPath: string) =>
    ipcRenderer.invoke('cc:project-move', sourceId, encodedDir, toPath),
  projectRules: (sourceId: string, encodedDir: string) => ipcRenderer.invoke('cc:project-rules', sourceId, encodedDir),
  setProjectRule: (sourceId: string, encodedDir: string, rule: unknown, on: boolean) =>
    ipcRenderer.invoke('cc:project-rule-set', sourceId, encodedDir, rule, on),

  // Live sessions: `claude` processes running outside Argos, read from Claude Code's
  // own registry. Read-only — nothing here signals anything.
  ccLiveSessions: () => ipcRenderer.invoke('cc:live-sessions'),
  ccAdoptSessions: (terminalIds: string[]) => ipcRenderer.invoke('cc:adopt-sessions', terminalIds),
  codexLinkThreads: (
    chats: { id: string; cwd: string; startedAt: number }[],
    claimed: string[],
    accountId?: string
  ) => ipcRenderer.invoke('codex:link-threads', chats, claimed, accountId),
  agyLinkThreads: (chats: { id: string; cwd: string; startedAt: number }[], claimed: string[]) =>
    ipcRenderer.invoke('agy:link-threads', chats, claimed),

  // Session tags + label vocabulary
  ccSetSessionTags: (sourceId: string, encodedDir: string, sessionId: string, tags: string[]) =>
    ipcRenderer.invoke('cc:set-session-tags', sourceId, encodedDir, sessionId, tags),
  ccLabels: () => ipcRenderer.invoke('cc:labels'),
  ccLabelSetColor: (name: string, color?: string) =>
    ipcRenderer.invoke('cc:label-set-color', name, color),
  ccLabelUsage: (name: string) => ipcRenderer.invoke('cc:label-usage', name),
  ccLabelRename: (from: string, to: string) => ipcRenderer.invoke('cc:label-rename', from, to),
  ccLabelMerge: (from: string, into: string) => ipcRenderer.invoke('cc:label-merge', from, into),
  ccLabelDelete: (name: string) => ipcRenderer.invoke('cc:label-delete', name),

  // MCP
  mcpList: () => ipcRenderer.invoke('mcp:list'),
  mcpUpsert: (name: string, cfg: unknown) => ipcRenderer.invoke('mcp:upsert', name, cfg),
  mcpRemove: (name: string) => ipcRenderer.invoke('mcp:remove', name),

  // Planner
  plannerGet: (weekStart: string) => ipcRenderer.invoke('planner:get', weekStart),
  plannerSave: (week: unknown) => ipcRenderer.invoke('planner:save', week),
  // Main changed a week itself (a Planner card of Argos the user confirmed): read it again.
  onPlannerChanged: (cb: (weekStart: string) => void) => {
    const fn = (_: unknown, p: { weekStart?: unknown } | undefined) => {
      if (typeof p?.weekStart === 'string') cb(p.weekStart)
    }
    ipcRenderer.on('planner:changed', fn)
    return () => ipcRenderer.removeListener('planner:changed', fn)
  },

  plannerAssist: (payload: unknown) => ipcRenderer.invoke('planner:assist', payload),
  plannerCancel: (runId: string) => ipcRenderer.invoke('planner:cancel', runId),

  // Sprints (Scrum board / standups / burndown)
  sprintList: () => ipcRenderer.invoke('sprint:list'),
  sprintSave: (sprint: unknown) => ipcRenderer.invoke('sprint:save', sprint),
  // Main changed the sprints itself (a sprint move of Argos the user confirmed): read them again.
  onSprintsChanged: (cb: () => void) => {
    const fn = () => cb()
    ipcRenderer.on('sprints:changed', fn)
    return () => ipcRenderer.removeListener('sprints:changed', fn)
  },
  sprintDelete: (id: string) => ipcRenderer.invoke('sprint:delete', id),
  standupGenerate: (payload: unknown) => ipcRenderer.invoke('standup:generate', payload),
  sprintBackfill: (payload: unknown) => ipcRenderer.invoke('sprint:backfill', payload),

  // Claude permissions & hooks (edit ~/.claude/settings.json)
  getClaudePermissions: () => ipcRenderer.invoke('config:get-permissions'),
  setClaudePermissions: (perms: unknown) => ipcRenderer.invoke('config:set-permissions', perms),
  getClaudeHooks: () => ipcRenderer.invoke('config:get-hooks'),
  setClaudeHooks: (hooks: unknown) => ipcRenderer.invoke('config:set-hooks', hooks),

  // SSH
  sshList: () => ipcRenderer.invoke('ssh:list'),
  sshSave: (host: unknown) => ipcRenderer.invoke('ssh:save', host),
  sshDelete: (id: string) => ipcRenderer.invoke('ssh:delete', id),
  sshCredentialsList: () => ipcRenderer.invoke('ssh:credentials-list'),
  sshCredentialSave: (cred: unknown) => ipcRenderer.invoke('ssh:credential-save', cred),
  sshCredentialDelete: (id: string) => ipcRenderer.invoke('ssh:credential-delete', id),
  sshGroupsList: () => ipcRenderer.invoke('ssh:groups-list'),
  sshGroupSave: (group: unknown) => ipcRenderer.invoke('ssh:group-save', group),
  sshGroupDelete: (id: string) => ipcRenderer.invoke('ssh:group-delete', id),
  sshTest: (id: string, explicit?: boolean) => ipcRenderer.invoke('ssh:test', id, explicit === true),
  sshTestClaude: (id: string, explicit?: boolean) => ipcRenderer.invoke('ssh:test-claude', id, explicit === true),
  sshKeysList: () => ipcRenderer.invoke('ssh:keys-list'),
  sshKeysGenerate: (name: string, comment?: string, passphrase?: string) =>
    ipcRenderer.invoke('ssh:keys-generate', name, comment, passphrase),
  sshTrustList: () => ipcRenderer.invoke('ssh:trust-list'),
  sshTrustForget: (storeKey: string) => ipcRenderer.invoke('ssh:trust-forget', storeKey),
  sshSecretStorage: () => ipcRenderer.invoke('ssh:secret-storage'),
  sshSecretFlags: (hostId: string) => ipcRenderer.invoke('ssh:secret-flags', hostId),
  // Local port forwards: ids only; main reads the forward from the saved host.
  forwardStart: (hostId: string, forwardId: string) => ipcRenderer.invoke('ssh:forward-start', hostId, forwardId),
  forwardStop: (hostId: string, forwardId: string) => ipcRenderer.invoke('ssh:forward-stop', hostId, forwardId),
  forwardsList: () => ipcRenderer.invoke('ssh:forwards-list'),
  forwardsAutoStart: (hostId: string) => ipcRenderer.invoke('ssh:forwards-autostart', hostId),
  onForwardsChanged: (cb: (list: ForwardStatus[]) => void) => {
    const fn = (_: unknown, list: ForwardStatus[]) => cb(list)
    ipcRenderer.on('ssh:forwards-changed', fn)
    return () => ipcRenderer.removeListener('ssh:forwards-changed', fn)
  },
  // VPNs on a gateway host: ids only; main reads the profile from the saved host.
  vpnStatus: (gatewayId: string, vpnId?: string) => ipcRenderer.invoke('vpn:status', gatewayId, vpnId),
  vpnUp: (gatewayId: string, vpnId: string) => ipcRenderer.invoke('vpn:up', gatewayId, vpnId),
  vpnDown: (gatewayId: string, vpnId: string) => ipcRenderer.invoke('vpn:down', gatewayId, vpnId),
  vpnKnown: () => ipcRenderer.invoke('vpn:known'),
  onVpnChanged: (cb: (ev: VpnStatusEvent) => void) => {
    const fn = (_: unknown, ev: VpnStatusEvent) => cb(ev)
    ipcRenderer.on('vpn:changed', fn)
    return () => ipcRenderer.removeListener('vpn:changed', fn)
  },

  // SFTP (Remote Session file browser)
  sftpConnect: (hostId: string, opts?: { vpnUp?: boolean }) => ipcRenderer.invoke('sftp:connect', hostId, opts),
  sftpList: (hostId: string, dir: string) => ipcRenderer.invoke('sftp:list', hostId, dir),
  sftpRead: (hostId: string, p: string) => ipcRenderer.invoke('sftp:read', hostId, p),
  sftpWrite: (hostId: string, p: string, content: string) =>
    ipcRenderer.invoke('sftp:write', hostId, p, content),
  sftpMkdir: (hostId: string, dir: string) => ipcRenderer.invoke('sftp:mkdir', hostId, dir),
  sftpRename: (hostId: string, from: string, to: string) =>
    ipcRenderer.invoke('sftp:rename', hostId, from, to),
  sftpDelete: (hostId: string, p: string) => ipcRenderer.invoke('sftp:delete', hostId, p),
  sftpDownload: (hostId: string, p: string) => ipcRenderer.invoke('sftp:download', hostId, p),
  sftpUpload: (hostId: string, dir: string, localPaths?: string[]) =>
    ipcRenderer.invoke('sftp:upload', hostId, dir, localPaths),
  sftpHistory: (hostId: string) => ipcRenderer.invoke('sftp:history', hostId),
  remoteContainers: (hostId: string) => ipcRenderer.invoke('remote:containers', hostId),
  remoteStatus: (hostId: string) => ipcRenderer.invoke('remote:status', hostId),
  remoteSpecs: (hostId: string, mode: 'cached' | 'read') => ipcRenderer.invoke('remote:specs', hostId, mode),
  remoteActivity: (hostId: string) => ipcRenderer.invoke('remote:activity', hostId),
  localContainers: () => ipcRenderer.invoke('local:containers'),
  containerAction: (source: string | null, id: string, action: string) =>
    ipcRenderer.invoke('containers:action', source, id, action),
  composeAction: (source: string | null, project: string, action: string) =>
    ipcRenderer.invoke('containers:compose-action', source, project, action),
  containerStats: (source: string | null) => ipcRenderer.invoke('containers:stats', source),

  // Ops runs (docs/OPS_AGENT_PLAN.md): runbook preview, reports, ledger checks, and the
  // live ledger lines of a run for the timeline. The renderer never writes the ledger.
  opsLoadRunbook: (dir: string, opts?: { onBase?: boolean }) => ipcRenderer.invoke('ops:load-runbook', dir, opts),
  opsScanRunbooks: () => ipcRenderer.invoke('ops:scan-runbooks'),
  opsBuiltinRunbook: () => ipcRenderer.invoke('ops:builtin-runbook'),
  // The "?" on an ops approval: what these exact words do, from a call that sees only them.
  opsExplainCommand: (argv: string[]) => ipcRenderer.invoke('ops:explain-command', argv),
  // "Add to Argos": what an ended run's runbook adds to the base, and the issue proposing it.
  opsBaseProposal: (runId: string) => ipcRenderer.invoke('ops:base-proposal', runId),
  opsOpenBaseIssue: (runId: string) => ipcRenderer.invoke('ops:open-base-issue', runId),
  opsReport: (runId: string, kind: 'internal' | 'client' | 'handover', runbookPath?: string) =>
    ipcRenderer.invoke('ops:report', runId, kind, runbookPath),
  opsSaveReport: (runId: string, kind: 'internal' | 'handover', runbookPath?: string) =>
    ipcRenderer.invoke('ops:save-report', runId, kind, runbookPath),
  opsOpenFolder: (which: 'reports' | 'handovers' | 'runbooks' | 'audit') => ipcRenderer.invoke('ops:open-folder', which),
  opsVerify: (date: string, runId?: string) => ipcRenderer.invoke('ops:verify', date, runId),
  opsLedgerInfo: () => ipcRenderer.invoke('ops:ledger-info'),
  onOpsEvent: (cb: (data: OpsLiveEvent) => void) => {
    const fn = (_: unknown, data: OpsLiveEvent) => cb(data)
    ipcRenderer.on('ops:event', fn)
    return () => ipcRenderer.removeListener('ops:event', fn)
  },
  opsSessionEvents: (appSessionId: string) => ipcRenderer.invoke('ops:session-events', appSessionId),
  // The masked sudo-password prompt of an ops run (plan §4). null = declined.
  onOpsSecretRequest: (cb: (data: OpsSecretRequest) => void) => {
    const fn = (_: unknown, data: OpsSecretRequest) => cb(data)
    ipcRenderer.on('ops:secret-request', fn)
    return () => ipcRenderer.removeListener('ops:secret-request', fn)
  },
  respondOpsSecret: (payload: { requestId: string; value: string | null }) =>
    ipcRenderer.invoke('ops:secret-response', payload),
  // A Remote Session that is connecting asks for a secret (a password nobody saved, a key's
  // passphrase, a keyboard-interactive question). null = cancelled. The answer only ever goes
  // this way, renderer to main.
  onHostSecretRequest: (cb: (data: HostSecretRequest) => void) => {
    const fn = (_: unknown, data: HostSecretRequest) => cb(data)
    ipcRenderer.on('ssh:secret-request', fn)
    return () => ipcRenderer.removeListener('ssh:secret-request', fn)
  },
  // Main stopped waiting (the connection was abandoned): drop the prompt.
  onHostSecretCancel: (cb: (data: { requestId: string }) => void) => {
    const fn = (_: unknown, data: { requestId: string }) => cb(data)
    ipcRenderer.on('ssh:secret-cancel', fn)
    return () => ipcRenderer.removeListener('ssh:secret-cancel', fn)
  },
  respondHostSecret: (payload: { requestId: string; value: string | null; save: boolean }) =>
    ipcRenderer.invoke('ssh:secret-response', payload),
  // ask_operator: a command for the operator to run in their own session. null = declined.
  onOpsOperatorRequest: (cb: (data: OpsOperatorRequest) => void) => {
    const fn = (_: unknown, data: OpsOperatorRequest) => cb(data)
    ipcRenderer.on('ops:operator-request', fn)
    return () => ipcRenderer.removeListener('ops:operator-request', fn)
  },
  opsOperatorResponse: (payload: { requestId: string; output: string | null }) =>
    ipcRenderer.invoke('ops:operator-response', payload),
  // Every ops prompt still pending in main, pulled on mount so a reload does not lose them.
  opsPending: () => ipcRenderer.invoke('ops:pending'),
  // The interventions still running in main, pulled on mount so a reload reopens their tabs.
  opsLiveInterventions: () => ipcRenderer.invoke('ops:running'),
  // An ops terminal (plan §9 Phase 5): opens the run and returns the env + MCP config to launch the CLI with.
  // One intervention (docs/INTERVENTIONS_PLAN.md §2): runbook, scope, task, ticket, client, and
  // the diagnosis it follows when it was handed over from one.
  opsTerminalSession: (
    terminalId: string,
    intervention: {
      runbookPath: string
      scope: { kind: 'host'; hostId: string } | { kind: 'open' }
      task: string
      ticket?: string
      client?: string
      parentRunId?: string
      resumesRunId?: string
      relatedRunIds?: string[]
      onBase?: boolean
    }
  ) => ipcRenderer.invoke('ops:terminal-session', terminalId, intervention),
  // The start screen's history: run summaries from the ledger, newest first, a page at a time.
  opsRuns: (opts: { hostId?: string; limit?: number; cursor?: OpsRunsCursor }) => ipcRenderer.invoke('ops:runs', opts),
  // Open a valid runbook's RUNBOOK.md or policy.json in the system's editor.
  opsOpenRunbookFile: (dir: string, which: 'RUNBOOK.md' | 'policy.json') =>
    ipcRenderer.invoke('ops:open-runbook-file', dir, which),
  // Stop a terminal's ops run (plan H4): run.end aborted, in-flight exec and prompts ended.
  opsStop: (terminalId: string) => ipcRenderer.invoke('ops:stop', terminalId),
  // The runbook's scripts for the Scripts list, and the operator's own run of one.
  opsScripts: (terminalId: string) => ipcRenderer.invoke('ops:scripts', terminalId),
  opsScriptSource: (terminalId: string, name: string) => ipcRenderer.invoke('ops:script-source', terminalId, name),
  // The operator points a live run at an earlier intervention: logs run.referenced and
  // returns the one line to type into the CLI.
  opsReference: (terminalId: string, refRunId: string) => ipcRenderer.invoke('ops:reference', terminalId, refRunId),
  // The operator's click on "Run on the server": logs operator.terminal and returns the
  // ask's server and the command to type (never sent) in the terminal it opens.
  opsOperatorTerminal: (terminalId: string, askId: string) => ipcRenderer.invoke('ops:operator-terminal', terminalId, askId),
  promptFileWrite: (sessionId: string, text: string) => ipcRenderer.invoke('prompts:write', sessionId, text),
  sftpDisconnect: (hostId: string) => ipcRenderer.invoke('sftp:disconnect', hostId),

  // WSL
  wslList: () => ipcRenderer.invoke('wsl:list'),
  wslTest: (distro: string) => ipcRenderer.invoke('wsl:test', distro),
  wslTestClaude: (distro: string) => ipcRenderer.invoke('wsl:test-claude', distro),
  wslHidden: () => ipcRenderer.invoke('wsl:hidden'),
  wslSetHidden: (distro: string, hidden: boolean) => ipcRenderer.invoke('wsl:set-hidden', distro, hidden),
  wslHistory: (distro: string) => ipcRenderer.invoke('wsl:history', distro),
  wslHome: (distro: string) => ipcRenderer.invoke('wsl:home', distro),
  wslDriveMap: () => ipcRenderer.invoke('wsl:drive-map'),
  wslClipboardImageCapable: (distro: string) =>
    ipcRenderer.invoke('wsl:clipboard-image-capable', distro),
  wslToLinuxPaths: (distro: string, paths: string[]) =>
    ipcRenderer.invoke('wsl:to-linux-paths', distro, paths),

  // Project names (sidebar custom display names, keyed by projectKey())
  ccProjectNames: () => ipcRenderer.invoke('projects:get-names'),
  ccSetProjectName: (key: string, name: string) => ipcRenderer.invoke('projects:set-name', key, name),

  // Git
  gitStatus: (cwd: string) => ipcRenderer.invoke('git:status', cwd),
  gitFileDiff: (cwd: string, filePath: string, origPath?: string) =>
    ipcRenderer.invoke('git:file-diff', cwd, filePath, origPath),
  gitRepoName: (cwd: string) => ipcRenderer.invoke('git:repo-name', cwd),

  // File system
  readDir: (dirPath: string) => ipcRenderer.invoke('fs:read-dir', dirPath),
  openFolder: (defaultPath?: string) => ipcRenderer.invoke('fs:open-folder', defaultPath),
  // The app handles Ctrl+V itself — see renderer lib/clipboard-paste.ts for why.
  clipboardRead: () => ipcRenderer.invoke('clipboard:read'),
  clipboardWrite: (text: string) => ipcRenderer.invoke('clipboard:write', text),
  // A dropped File's path on disk. Only the preload can ask: the renderer's File has no path.
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  clipboardImageToFile: (wslDistro?: string, remoteHostId?: string) =>
    ipcRenderer.invoke('clipboard:image-to-file', wslDistro, remoteHostId),
  fsReadText: (filePath: string) => ipcRenderer.invoke('fs:read-text', filePath),
  fsWriteFile: (filePath: string, content: string) => ipcRenderer.invoke('fs:write-file', filePath, content),
  fsMkdir: (dirPath: string) => ipcRenderer.invoke('fs:mkdir', dirPath),
  fsRename: (from: string, to: string) => ipcRenderer.invoke('fs:rename', from, to),
  fsDelete: (targetPath: string) => ipcRenderer.invoke('fs:delete', targetPath),

  // Sessions
  listSessions: () => ipcRenderer.invoke('session:list'),
  saveSession: (session: unknown) => ipcRenderer.invoke('session:save', session),
  deleteSession: (id: string) => ipcRenderer.invoke('session:delete', id),
  // Pre-2.0 chats: what the startup migration exported, and opening its Markdown files.
  sessionMigrationInfo: () => ipcRenderer.invoke('sessions:migration-info'),
  openChatExport: (filePath?: string, reveal?: boolean) => ipcRenderer.invoke('sessions:open-export', filePath, reveal),

  // Terminal (embedded PTY)
  terminalCreate: (id: string, opts: unknown) => ipcRenderer.invoke('terminal:create', id, opts),
  terminalWrite: (id: string, data: string) => ipcRenderer.send('terminal:write', id, data),
  terminalResize: (id: string, cols: number, rows: number) =>
    ipcRenderer.send('terminal:resize', id, cols, rows),
  terminalKill: (id: string) => ipcRenderer.invoke('terminal:kill', id),
  terminalList: () => ipcRenderer.invoke('terminal:list'),
  terminalBusyList: () => ipcRenderer.invoke('terminal:busy-list'),
  terminalWaitingList: () => ipcRenderer.invoke('terminal:waiting-list'),
  terminalStartCli: (
    id: string,
    provider: string,
    resumeSessionId?: string,
    pinSessionId?: string
  ) => ipcRenderer.invoke('terminal:start-cli', id, provider, resumeSessionId, pinSessionId),
  onTerminalData: (cb: (data: TerminalDataEvent) => void) => {
    const fn = (_: unknown, data: TerminalDataEvent) => cb(data)
    ipcRenderer.on('terminal:data', fn)
    return () => ipcRenderer.removeListener('terminal:data', fn)
  },
  onTerminalExit: (cb: (data: TerminalExitEvent) => void) => {
    const fn = (_: unknown, data: TerminalExitEvent) => cb(data)
    ipcRenderer.on('terminal:exit', fn)
    return () => ipcRenderer.removeListener('terminal:exit', fn)
  },
  onTerminalBusy: (cb: (data: TerminalBusyEvent) => void) => {
    const fn = (_: unknown, data: TerminalBusyEvent) => cb(data)
    ipcRenderer.on('terminal:busy', fn)
    return () => ipcRenderer.removeListener('terminal:busy', fn)
  },
  onTerminalNotify: (cb: (data: TerminalNotifyEvent) => void) => {
    const fn = (_: unknown, data: TerminalNotifyEvent) => cb(data)
    ipcRenderer.on('terminal:notify', fn)
    return () => ipcRenderer.removeListener('terminal:notify', fn)
  },
  terminalSendSecret: (id: string, opts?: { force?: boolean }) => ipcRenderer.invoke('terminal:send-secret', id, opts),
  onTerminalSecretHint: (cb: (data: RemoteShellSecretHintEvent) => void) => {
    const fn = (_: unknown, data: RemoteShellSecretHintEvent) => cb(data)
    ipcRenderer.on('terminal:secret-hint', fn)
    return () => ipcRenderer.removeListener('terminal:secret-hint', fn)
  },

  // Remote shell (Remote Session SSH terminal, over the SFTP connection)
  remoteShellCreate: (
    id: string,
    hostId: string | null,
    cols: number,
    rows: number,
    container?: { runtime: 'docker' | 'podman' | 'pct'; sudo: boolean; id: string },
    logs?: { follow: boolean; tail: '200' | '500' | '2000' | 'all'; timestamps: boolean },
    cli?: 'claude' | 'codex' | 'agy'
  ) => ipcRenderer.invoke('remote-shell:create', id, hostId, cols, rows, container, logs, cli),
  remoteShellWrite: (id: string, data: string) => ipcRenderer.send('remote-shell:write', id, data),
  remoteShellResize: (id: string, cols: number, rows: number) =>
    ipcRenderer.send('remote-shell:resize', id, cols, rows),
  remoteShellKill: (id: string) => ipcRenderer.invoke('remote-shell:kill', id),
  onRemoteShellData: (cb: (data: RemoteShellDataEvent) => void) => {
    const fn = (_: unknown, data: RemoteShellDataEvent) => cb(data)
    ipcRenderer.on('remote-shell:data', fn)
    return () => ipcRenderer.removeListener('remote-shell:data', fn)
  },
  onRemoteShellExit: (cb: (data: RemoteShellExitEvent) => void) => {
    const fn = (_: unknown, data: RemoteShellExitEvent) => cb(data)
    ipcRenderer.on('remote-shell:exit', fn)
    return () => ipcRenderer.removeListener('remote-shell:exit', fn)
  },
  // The secret itself never crosses here: main picks it from the host and types it.
  remoteShellSendSecret: (id: string, opts?: { force?: boolean }) => ipcRenderer.invoke('remote-shell:send-secret', id, opts),
  remoteShellElevate: (id: string) => ipcRenderer.invoke('remote-shell:elevate', id),
  onRemoteShellSecretHint: (cb: (data: RemoteShellSecretHintEvent) => void) => {
    const fn = (_: unknown, data: RemoteShellSecretHintEvent) => cb(data)
    ipcRenderer.on('remote-shell:secret-hint', fn)
    return () => ipcRenderer.removeListener('remote-shell:secret-hint', fn)
  }
} satisfies ElectronAPI)
