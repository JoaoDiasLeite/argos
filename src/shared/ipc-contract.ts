/**
 * The contract between main and the renderer: every payload the bridge carries, and
 * ElectronAPI, what src/preload/index.ts exposes as `window.electronAPI`. The preload is
 * checked against ElectronAPI and the renderer reads it from here (src/renderer/src/types.ts
 * re-exports this file), so the two can no longer disagree on a member. Types only, apart
 * from HOOK_EVENTS.
 */
import type { WaitReason } from './wait-reason'
import type { ProjectRule, ProjectRulesResult } from './project-rules'
import type { Currency, EurRate } from './currency'
import type { Language } from './i18n'
import type { ServerSpecsResult } from './server-specs'
import type { ServerActivityResult } from './server-activity'

export type * from './server-specs'
export type * from './server-activity'
import type { NavItemId, StartView } from './nav-items'
import type { ScreenReaderMode } from './screen-reader'
import type {
  ExportCandidates,
  ExportRequest,
  ExportResult,
  ImportPreviewResult,
  ImportRequest,
  ImportResult
} from './profile-transfer'
import type {
  CompanionBubbleAnchor,
  CompanionBubblePayload,
  CompanionCaptureResult,
  CompanionList,
  CompanionCharacter,
  CompanionPetFacing,
  CompanionPetSize,
  CompanionPetState,
  CompanionPrefs,
  CompanionPromoteResult,
  CompanionSnoozeRequest,
  CompanionStateView,
  CompanionTodo,
  CompanionVoicePhase,
  CompanionVoiceResult,
  CompanionVoiceStatus
} from './companion'

// The companion's model and IPC shapes, one definition for main and renderer.
export type * from './companion'

export interface ToolCall {
  id: string
  tool: string
  input: unknown
  result?: string
  isError?: boolean
}

export interface Session {
  id: string
  name: string
  projectPath?: string
  /** Which CLI this chat's terminal runs. Set once, before launch; the CLI's own `/model`
   *  picks the model. Absent only on a file the startup migration could not rewrite. */
  provider?: ProviderId
  /** A Claude Code session id to resume in the terminal (a pre-2.0 chat, or one adopted
   *  from Projects). Claude only. */
  claudeSessionId?: string
  /** If set, this chat runs on a remote SSH host instead of locally. */
  remoteHostId?: string
  remoteHostName?: string
  /** If set, this chat runs inside this WSL distro. */
  wslDistro?: string
  /** Set once the embedded terminal has actually launched a CLI for this chat. Keeps it
   *  visible in the sidebar and persisted to disk — see visibleSessions() in
   *  lib/account-scope.ts. */
  hasTerminalActivity?: boolean
  /** The name is the first message, standing in until the CLI titles the conversation;
   *  that title replaces it. Cleared by a rename. */
  nameFromPreview?: boolean
  /**
   * The Claude Code session id this chat's embedded terminal was told to use, assigned
   * before the CLI launches so Argos owns the link from the start rather than watching a
   * conversation it has no name for.
   *
   * Kept separate from `claudeSessionId` on purpose: resuming an id no session has
   * written yet fails the launch, so an id that is only a *plan* cannot live in that
   * field. It is promoted to `claudeSessionId` once a transcript for it exists on disk.
   */
  terminalSessionId?: string
  /** Which Claude Code account (login) this chat runs under. Undefined = default account. */
  accountId?: string
  accountName?: string
  /**
   * The Codex conversation this chat's embedded terminal started.
   *
   * The Codex counterpart of `terminalSessionId`, but arrived at the other way round.
   * A Claude chat names its session before launching and the CLI accepts the name; the
   * Codex CLI has no `--session-id`, so the conversation gets an id Argos is never told
   * and has to be claimed afterwards from what Codex reports — see
   * codex-thread-link-pure.ts. Written once, and never rewritten: a chat already showing
   * one conversation must not be repointed at another.
   */
  codexThreadId?: string
  /**
   * The Antigravity conversation this chat's terminal started, when its provider is
   * Gemini. Claimed after the fact like `codexThreadId` (agy-thread-link-pure.ts), written
   * once, and what the chat's terminal resumes when it is reopened (`agy --resume`).
   */
  agyConversationId?: string
  /** When this chat's embedded terminal first came up, in ms. The lower bound on which
   *  Codex or Antigravity conversations can be this chat's. */
  terminalStartedAt?: number
  /** Which Codex account this chat runs under, when its provider is Codex. */
  codexAccountId?: string
  codexAccountName?: string
  /** Which Gemini account this chat runs under, when its provider is Gemini. */
  geminiAccountId?: string
  geminiAccountName?: string
  /** A chat from before 2.0 (an SDK chat): the Markdown file its transcript was exported
   *  to at startup. Such a chat stops at the setup pane instead of launching a CLI. */
  archivedTranscript?: string
  /** A short line for Home's Recent list. */
  preview?: string
  /** True when this chat had activity while it was not the one on screen. Cleared the
   *  moment the chat is selected. */
  unread?: boolean
  createdAt: number
  updatedAt: number
}

export interface FileNode {
  name: string
  path: string
  type: 'file' | 'directory'
}

export type { EnabledProviders, ProviderId } from './providers'
import type { EnabledProviders, ProviderId } from './providers'
import type { TodoDueChoice, TodoRemindOffset } from './assistant-todo'
import type { PlannerDayChoice } from './assistant-planner'

/** What a popped-out chat's window needs to attach to the chat's terminal (mirrors
 *  ChatPopoutSpec in src/main/chat-popout.ts). */
export interface ChatPopoutSpec {
  sessionId: string
  name: string
  terminalId: string
  provider: ProviderId
  cwd?: string
  accountId?: string
  wslDistro?: string
  remoteHostId?: string
  resumeSessionId?: string
  pinSessionId?: string
}

export interface ModelInfo {
  id: string
  label: string
  inputPrice: number
  outputPrice: number
  context: string
  provider: ProviderId
  /** True when this entry came from live catalog discovery, not our bundled/user data. */
  discovered?: boolean
}

export interface UsageLimits {
  hourUsd: number
  sessionUsd: number
  weekUsd: number
}

/**
 * One side of the appearance model — everything that can differ between light and dark.
 * Mirrors ThemeSettings in src/main/ui-prefs-pure.ts, which owns the rules.
 */
export interface ThemeSettings {
  /** Palette id (see global.css [data-palette]). */
  palette: string
  /** `#rrggbb` override of the palette's own --accent. Absent = use the palette's. */
  accent?: string
  /** `#rrggbb` override of --bg-0; the rest of the surface ramp is derived from it. */
  background?: string
  /** `#rrggbb` override of --text-0; --text-1/--text-2 are derived from it. */
  foreground?: string
  /** 0–100, where 50 means "the palette's own separation between surfaces". */
  contrast?: number
  /** Semi-transparent, blurred sidebar. In-app translucency, not Windows acrylic. */
  translucentSidebar?: boolean
}

export interface UiPrefs {
  /**
   * RESOLVED light/dark, not the user's setting — `mode` is that, and it can be
   * 'system'. This is the answer after asking the OS, recomputed and persisted by
   * setUiPrefs on every write. Everything that paints reads this (all four windows,
   * and `[data-theme='light']` in global.css), so it is not redundant with `mode`:
   * it is the resolved value they all need and none of them can work out alone.
   */
  theme: 'dark' | 'light'
  /**
   * RESOLVED palette id: whichever of `light.palette` / `dark.palette` the resolved
   * `theme` selects. Same contract as `theme` — computed, persisted, read everywhere,
   * never the source of truth.
   */
  palette: string
  density: 'comfortable' | 'compact'
  /** Legacy three-step UI scale. Superseded by `uiFontSize`, honoured when it is absent. */
  fontSize: 'sm' | 'md' | 'lg'
  onboarded: boolean
  /** Planner · Week is offered. Off by default: Planner opens on the sprint board. */
  showWeekPlanner: boolean

  /** The source of truth for light vs dark. Absent in configs older than this system. */
  mode?: 'system' | 'light' | 'dark'
  light?: ThemeSettings
  dark?: ThemeSettings
  /**
   * Family ids from lib/fonts.ts, or undefined/'system' for the platform default.
   * `content` additionally accepts 'inherit', meaning "same as the UI font".
   */
  fonts?: { ui?: string; content?: string; code?: string }
  /** UI scale in px, 11–20. Absent falls back to `fontSize`. */
  uiFontSize?: number
  /** Code/monospace size in px, 10–18. */
  codeFontSize?: number
  /** UI language. Absent means English. */
  language?: Language
  /** What costs are shown in. Absent means dollars. */
  currency?: Currency
  /** Nav rail entries switched off in Settings → General. Absent means all show. */
  hiddenNavItems?: NavItemId[]
  /** The rail's order, every entry named. Absent means the default order. */
  navOrder?: NavItemId[]
  /** Where the app opens. Absent means Home. */
  startView?: StartView
  /** Terminal screen-reader mode. Absent means Automatic: on while the system reports an assistive technology. */
  screenReader?: ScreenReaderMode
}

/**
 * What may be sent to `setUiPrefs`. Not `Partial<UiPrefs>`: `light`/`dark` are patched
 * a level deeper, and ThemeSettings.palette is required, so the most ordinary patch a
 * settings screen makes — `{ dark: { accent: '#fff' } }` — would not typecheck.
 * The main process merges the sides and re-resolves `theme`/`palette`.
 */
export type UiPrefsPatch = Partial<Omit<UiPrefs, 'light' | 'dark'>> & {
  light?: ThemeSettingsPatch
  dark?: ThemeSettingsPatch
}

/**
 * One side of a patch. Mirrors ThemeSettingsPatch in src/main/ui-prefs-pure.ts.
 *
 * `null` clears an override. It has to be a value rather than an absent key, because
 * a patch crosses IPC and "clear" must not depend on the serializer preserving a key
 * whose value is undefined. `''` also clears, which is what an emptied colour input
 * gives us.
 */
export type ThemeSettingsPatch = {
  palette?: string
  accent?: string | null
  background?: string | null
  foreground?: string | null
  contrast?: number | null
  translucentSidebar?: boolean | null
}

export interface SystemPrefs {
  openAtLogin: boolean
  startMinimized: boolean
  closeToTray: boolean
  /** Preferred quick-launcher accelerator. '' = automatic (Alt+Space with fallback). */
  overlayShortcut: string
  /** Add an "Open with Argos" entry to the Explorer folder right-click menu (HKCU). */
  explorerContextMenu: boolean
}

/**
 * Where ops reports and handovers are saved. Absent = the default under home
 * (`~/argos/reports`, `~/argos/interventions`); `opsDirs()` gives the effective folders.
 * And where the runbooks are, by reference only: `runbooksDir`, a folder whose direct
 * subfolders are each a runbook, and `runbookFolders`, single runbooks. `runbookFolders`
 * absent means the old localStorage recents have not been moved in yet.
 */
export interface OpsPrefs {
  reportsDir?: string
  handoversDir?: string
  runbooksDir?: string
  runbookFolders?: string[]
}

/** The ops folders as main resolves them (`opsDirs`). `runbookFolders` null = never set. */
export interface OpsDirs {
  reportsDir: string
  handoversDir: string
  runbooksDir: string | null
  runbookFolders: string[] | null
}

export interface AppConfig {
  defaultModel: string
  limits: UsageLimits
  ui: UiPrefs
  system: SystemPrefs
  ops: OpsPrefs
  companion: CompanionPrefs
  claudeSettings: Record<string, unknown>
  /** Which agent CLIs the app offers. Read through useEnabledProviders(). */
  providers: EnabledProviders
  /** Developer mode: the Alpha menu is unlocked. Absent is off. Read through useDevMode(). */
  devMode?: boolean
  /** The remote experiments' switch in the Alpha menu. Absent is off. In effect only with
   *  developer mode on: read through useLabs(), or useLabsSwitch() for the switch itself. */
  labs?: boolean
  /** The assistant orb's switch in the Alpha menu. Absent is off. Read through useAssistant(). */
  assistant?: boolean
  /** Argos's settings (main's assistant-prefs-pure.ts), always present. Read through useAssistantPrefs(). */
  assistantPrefs: AssistantPrefs
}

/** Argos's settings, cleaned by main key by key (mirror of main's assistant-prefs-pure.ts). */
export interface AssistantPrefs {
  /** Keep the conversations on disk. */
  saveConversations: boolean
  /** How long a saved conversation is kept, in days (1 to 365). */
  retentionDays: number
  /** Which model answers, as a tier resolved per provider. */
  model: 'fast' | 'balanced' | 'app'
  /** What Argos may spend in a day, in USD (0 to 100); 0 is no budget. */
  dailyBudgetUsd: number
  /** Say the day's first line when the app opens in the morning. */
  morningLine: boolean
  /** The global shortcut that brings Argos up; '' is none. */
  summonShortcut: string
  /** A small orb that stays on screen outside the view. */
  miniOrb: boolean
  /** Argos may propose actions, each confirmed by a click. */
  proposals: boolean
  /** Ask by voice. */
  voiceIn: boolean
  /** Answers spoken aloud. */
  voiceOut: boolean
  /** What speaks them: 'os' a system voice spoken by the window (Web Speech); 'local' a
   *  voice run on this computer, sent as PCM (not built yet: it speaks nothing). */
  voiceEngine: AssistantVoiceEngine
}

/** Mirror of main's assistant-prefs-pure.ts. */
export type AssistantVoiceEngine = 'os' | 'local'

/** What push-to-talk is doing (mirror of main's assistant-speech-pure.ts). */
export type AssistantVoicePhase = 'idle' | 'recording' | 'transcribing'

/**
 * main → the window that asked, `assistant:speak` (mirror of main's assistant-speech-pure.ts).
 * 'os': say `text` in `lang` with a system voice whose lang is exactly `lang` (never pt-BR for
 * pt-PT), then call assistantSpeechEnded. 'pcm': one chunk of utterance `id` from a local
 * engine, in `seq` order from 0, mono samples in [-1, 1]; `last` closes it (its samples may be
 * empty). Play them in order (AudioContext), call assistantSpeechEnded after the last has
 * played, and drop a chunk whose id is not the utterance being played.
 */
export type AssistantSpeakMessage =
  | { id: string; lang: 'en' | 'pt-PT'; kind: 'os'; text: string }
  | { id: string; lang: 'en' | 'pt-PT'; kind: 'pcm'; seq: number; sampleRate: number; samples: Float32Array; last: boolean }

export type AssistantSpeechEndReason = 'done' | 'no-voice' | 'failed'

/** Why a question to Argos failed: a reason only, never the engine's words (mirror of
 *  main's assistant-ipc.ts). 'provider': Claude Code is switched off, and only
 *  Claude may answer. 'budget': today's estimated cost has reached the daily budget
 *  (budgetUsd, spentUsd). 'tools': the run started with tools it must not have. */
export type AssistantAskFailure =
  | 'labs-off'
  | 'provider'
  | 'busy'
  | 'empty'
  | 'stopped'
  | 'timeout'
  | 'plan-limit'
  | 'engine-missing'
  | 'signed-out'
  | 'tools'
  | 'budget'
  | 'error'

/** `turnId` is there only when the turn was saved; `conversationId` goes back with the next
 *  question (mirror of main's assistant-ipc.ts). */
export type AssistantAskResult =
  | {
      ok: true
      text: string
      costUsd: number
      model: string
      conversationId: string
      turnId?: string
      firstDeltaMs?: number
      /** What Argos proposed with this answer (at most two). Absent when it proposed nothing. */
      cards?: AssistantProposalCard[]
    }
  | {
      ok: false
      reason: AssistantAskFailure
      budgetUsd?: number
      spentUsd?: number
    }

/** The Settings sections and the places a proposal may open (mirror of main's
 *  assistant-proposals-pure.ts). */
export type AssistantProposalSection = 'appearance' | 'general' | 'system' | 'companion' | 'ops'
export type AssistantProposalView = 'servers' | 'planner' | 'companion' | 'usage' | 'sprints'

/** A proposal card (mirror of main's ProposalCard). Its sentence is built by main from the
 *  app's state: `name` is a chat's, an intervention's, a project's or a todo's name as the
 *  app holds it; `section`, `view`, `due` and `offset` are ids to translate; `title` (an add
 *  card) is the user's own question with the request taken off it, shown in a field the
 *  user may edit. No intent: that comes back only from assistantProposalConfirm, once. */
export interface AssistantProposalCard {
  id: string
  askId: string
  kind:
    | 'open-chat'
    | 'open-intervention'
    | 'open-project'
    | 'open-settings'
    | 'open-view'
    | 'todo-add'
    | 'todo-done'
    | 'todo-remind'
    | 'planner-task'
    | 'sprint-move'
    | 'chat-start'
    | 'chat-stop'
    | 'diagnosis-open'
  label:
    | {
        key:
          | 'app.assistant.card.openChat'
          | 'app.assistant.card.openIntervention'
          | 'app.assistant.card.openProject'
          | 'app.assistant.card.todoDone'
          | 'app.assistant.card.chatStop'
        params: { name: string }
      }
    | { key: 'app.assistant.card.openSettings'; params: { section: AssistantProposalSection } }
    | { key: 'app.assistant.card.openView'; params: { view: AssistantProposalView } }
    | { key: 'app.assistant.card.todoAdd'; params: { title: string; due: TodoDueChoice } }
    | { key: 'app.assistant.card.todoRemind'; params: { name: string; offset: TodoRemindOffset } }
    | { key: 'app.assistant.card.plannerTask'; params: { title: string; day: PlannerDayChoice } }
    | { key: 'app.assistant.card.sprintMove'; params: { name: string; to: string } }
    /** `prompt` is the user's own question with the request taken off it, shown whole in a
     *  field the user may edit; empty when the question held none. */
    | { key: 'app.assistant.card.chatStart'; params: { name: string; prompt: string } }
    /** `production`: the server is marked production in the app; the card says so. */
    | { key: 'app.assistant.card.diagnosis'; params: { name: string; production: boolean } }
  /** Epoch ms: past it, confirm answers null. */
  expiresAt: number
}

/** What a confirmed card does (mirror of main's WindowIntent): run with the same functions
 *  the app's own controls use, and only when assistantProposalConfirm handed it back. A
 *  todo or Planner card is run by main itself: its click comes back `{ kind: 'applied' }`. */
export type AssistantProposalIntent =
  | { kind: 'open-chat'; chatId: string }
  | { kind: 'open-intervention'; runId: string }
  | { kind: 'open-project'; projectPath: string }
  | { kind: 'open-settings'; section: AssistantProposalSection }
  | { kind: 'open-view'; view: AssistantProposalView }
  | { kind: 'chat-start'; projectPath: string; prompt: string }
  | { kind: 'chat-stop'; chatId: string }
  /** The intervention start screen on this stored host, in its read-only mode: nothing
   *  starts until the user presses Start there. */
  | { kind: 'diagnosis-open'; hostId: string }

/** What the user may change on a card before the click: a todo's title and due, a Planner
 *  task's title and day, or a new chat's first prompt. */
export type AssistantCardEdit = { title: string; due: TodoDueChoice } | { title: string; day: PlannerDayChoice } | { prompt: string }

/** What the main window says about Argos, for the summon window and the mini orb (mirror of
 *  main's assistant-presence-pure.ts). Enums and counts only: no caption, no name. */
export interface AssistantPresence {
  state: 'idle' | 'listen' | 'think' | 'speak'
  /** Notices not seen yet, 0 to 999. */
  unseen: number
  /** Something waits for the user. */
  needsYou: boolean
}

/** The counts the suggested questions and the morning line are picked from (mirror of main's
 *  assistant-presence-pure.ts). Counts only: the text is fixed, from the dictionaries. */
export interface AssistantGlance {
  /** The local day ("YYYY-MM-DD") of these counts. */
  day: string
  /** 0 Sunday to 6 Saturday, local. */
  weekday: number
  /** Unanswered ops approvals and operator requests, and chats at an approval prompt. */
  waiting: number
  /** Interventions open now, and chats producing output. */
  running: number
  /** An intervention ended within the last two hours. */
  endedRecently: boolean
  /** Interventions that ended since 18:00 the day before. */
  endedOvernight: number
  /** Todos not done that are due today. */
  dueToday: number
  /** Questions asked of Argos today. */
  askedToday: number
}

/** One saved question and answer (mirror of main's assistant-store-pure.ts). */
export interface AssistantSavedTurn {
  id: string
  conversationId: string
  /** When the answer came, ms. */
  at: number
  question: string
  answer: string
  model: string
  lookups: string[]
  costUsd: number
}

/** Saved conversations, days newest first ("YYYY-MM-DD", local), each day's newest first. A
 *  conversation continued across midnight is listed once, under the day of its latest turn. */
export interface AssistantHistoryList {
  days: {
    day: string
    /** `at`: its latest turn; `first`: its first question, one line, at most 120 characters. */
    conversations: { id: string; at: number; first: string; turns: number }[]
  }[]
}

/** A fact the user chose to keep: one line, at most 200 characters, their own words. */
export interface AssistantFact {
  id: string
  text: string
  at: number
}

export type AssistantFactAddResult =
  | { ok: true; fact: AssistantFact }
  | { ok: false; reason: 'labs-off' | 'empty' | 'full' | 'locked' }

export interface AssistantUsageTally {
  questions: number
  costUsd: number
}

/** Argos's own tally, newest day first, and today against the daily budget (0 = none). */
export interface AssistantUsageResult {
  days: ({ day: string; byModel: Record<string, AssistantUsageTally> } & AssistantUsageTally)[]
  today: { day: string; costUsd: number; budgetUsd: number }
}

/** One agent CLI in one environment after an update run (main's cli-updates-pure.ts). */
export interface CliUpdateResult {
  /** 'local' for this machine, or a WSL distro's name. */
  env: string
  cli: 'claude' | 'codex' | 'agy' | 'gemini'
  status: 'updated' | 'current' | 'missing' | 'skipped' | 'failed' | 'busy'
  from?: string
  to?: string
  detail?: string
}

export interface CliUpdatesState {
  auto: boolean
  running: boolean
  at: number | null
  results: CliUpdateResult[]
}

export interface SourceAccount {
  email?: string
  org?: string
  plan?: string
}

/**
 * Which CLI wrote the transcripts behind a source, project or session.
 *
 * Optional everywhere it appears, and absent means 'claude' — the field arrived with
 * the Codex reader and nothing that predates it is Codex.
 */
export type SourceProvider = 'claude' | 'codex'

export interface SourceInfo {
  id: string
  label: string
  kind: 'local' | 'wsl'
  distro?: string
  account?: SourceAccount
  provider?: SourceProvider
}

/**
 * A `claude` process running on this machine right now, as its own registry entry
 * reports it.
 *
 * Claude Code writes one `<pid>.json` per live session under `<claude-root>/sessions`,
 * and that file — not a scan of the process table — is where every field here comes
 * from. Argos never guesses which process is a session.
 */
export interface LiveSession {
  pid: number
  /** The conversation this process is holding — the same id its transcript carries. */
  sessionId: string
  cwd: string
  /** The registry's own name for the session, e.g. `claude-gui-26`. */
  name: string
  /** Absent in the registry for a session that has not reported one yet. */
  status: 'busy' | 'idle' | 'unknown'
  /** What it waits on the user for; absent while it does not, or for a dialog they opened. */
  waiting?: WaitReason
  kind: string
  version?: string
  startedAt: number
  updatedAt: number
  /** Which Claude root this entry was found under. */
  sourceId: string
  sourceLabel: string
  /**
   * The entry's `pidDomain` does not match this process's own, so its `pid` is a
   * number from another PID space — a distro's, or another user's.
   *
   * It is listed, because knowing the session is live is useful. It can never be
   * signalled: the same number on this side belongs to an unrelated process, and
   * that is the worst mistake this feature could make.
   */
  foreign: boolean
}

/**
 * A pty the main process is currently holding. Mirrors `TerminalInfo` in
 * src/main/terminal.ts, which is deliberately narrower than the options a terminal
 * was created with: this shape exists to be displayed, and carrying the environment
 * would put an account id in the renderer for every terminal at once.
 */
export interface TerminalInfo {
  id: string
  cwd: string
  provider: ProviderId
  shell: 'pwsh' | 'powershell' | 'cmd' | 'unix' | 'wsl' | 'ssh'
  wslDistro?: string
  remoteHostId?: string
  createdAt: number
}

export interface CCProject {
  encodedDir: string
  realPath: string
  name: string
  /** Transcripts sitting directly in the project directory. */
  sessionCount: number
  /** Transcripts in the project's `archived/` subdirectory. */
  archivedCount: number
  lastActive: number
  sourceId: string
  sourceLabel: string
  kind: 'local' | 'wsl'
  distro?: string
  account?: SourceAccount
  /** Which CLI wrote this project's transcripts. Absent means Claude Code. */
  provider?: SourceProvider
  /**
   * Filed away by the user — a preference, not a directory. Orthogonal to archiving
   * a *session*, which moves a file.
   */
  archived: boolean
}

/**
 * What a project-level operation answers with.
 *
 * A conflict is a value, not a thrown error: each one needs a different move in the
 * UI, and a `catch` flattens them into one failure. `not-empty` carries the count so
 * the refusal can say what it is protecting.
 */
/**
 * Why a folder change was refused. Each one is a different sentence in the UI, and a
 * single 'failed' would have flattened nine distinct refusals into one shrug.
 */
export type ProjectMoveRefusal =
  | 'not-found'
  | 'invalid-target'
  | 'same-path'
  | 'target-inside-source'
  | 'target-exists'
  | 'no-parent'
  | 'cross-volume'
  | 'encoded-collision'
  | 'busy'
  | 'failed'

/**
 * The result of changing a project's folder.
 *
 * `warnings` is the honest part: the two renames either both happen or both roll
 * back, but re-keying the source's `.claude.json` and the app's own preferences is
 * best-effort — a failure there leaves a working project with a stale pin, not a
 * broken one, and saying so beats pretending it went perfectly.
 */
export type ProjectMoveResult =
  | { ok: true; encodedDir: string; realPath: string; warnings: string[] }
  | { ok: false; error: ProjectMoveRefusal; detail?: string }

export type ProjectOpResult =
  | { ok: true }
  | { ok: false; error: 'not-found' }
  | { ok: false; error: 'not-empty'; sessions: number; archived: number }
  | { ok: false; error: 'failed'; message: string }

export interface SessionArtifact {
  /** Stable across calls: the artifact's UUID when the transcript has it, else the link's last segment. */
  id: string
  /** Empty when no call ever named it. */
  title: string
  url: string
  /** Time of the last call that created or updated it, ms; 0 when unknown. */
  updatedAt: number
}

export interface CCSessionMeta {
  sessionId: string
  encodedDir: string
  realPath: string
  title: string
  preview: string
  messageCount: number
  model?: string
  createdAt: number
  updatedAt: number
  sourceId: string
  kind: 'local' | 'wsl'
  distro?: string
  /**
   * Which CLI wrote this transcript. Absent means Claude Code.
   *
   * Load-bearing, not decoration: a `codex` session is NOT resumable by the Claude
   * Code CLI — `claude --resume` does not know its id — so anything that reopens a
   * session must branch on this instead of assuming.
   */
  provider?: SourceProvider
  /** Effective tag set — the last `custom-tags` entry in the transcript wins. */
  tags: string[]
  /**
   * The preview adds nothing over the title, or is an opening shared by enough
   * sessions in this project to be a template rather than a subject. Don't render it.
   */
  previewRedundant: boolean
  /** Sitting in the project's `archived/` subdirectory rather than beside it. */
  archived: boolean
  /** The claude.ai artifacts it created or updated, newest first. */
  artifacts: SessionArtifact[]
}

/**
 * Just enough of a conversation to decide whether to reopen it. `last` is the one
 * that answers the question — where it stopped, not how it opened.
 */
/** Outcome of an archive / rename / move / delete. Conflicts come back as values. */
export type LifecycleResult =
  | { ok: true }
  | { ok: false; error: 'not-found' }
  | { ok: false; error: 'exists' }
  | { ok: false; error: 'failed'; message: string }

export interface SessionPeek {
  first: string
  last: string
  lastRole: 'user' | 'assistant'
  /** Null when part of it ran on a model with no known price. */
  costUsd: number | null
}

/** Label name → colour, plus the palette new labels are drawn from. */
export interface LabelRegistry {
  palette: string[]
  labels: Record<string, string>
}

export type SetTagsResult =
  | { ok: true; tags: string[] }
  | { ok: false; error: 'not-found' }
  | { ok: false; error: 'invalid'; message: string }

/**
 * Renaming onto an existing label is a merge, and a merge loses a label nobody
 * asked to lose — so it comes back as a conflict the UI turns into an explicit offer.
 * `failed > 0` means the sweep was partial and the registry was left untouched.
 */
export type LabelRenameResult =
  | { ok: true; renamed: number; failed: number }
  | { ok: false; error: 'label-exists'; target: string; count: number }

export interface SearchSnippet {
  kind: 'user' | 'assistant' | 'system' | 'tool_use' | 'tool_result'
  before: string
  match: string
  after: string
}

export interface SearchHit {
  sessionId: string
  encodedDir: string
  realPath: string
  projectName: string
  title: string
  snippet: string
  updatedAt: number
  model?: string
  sourceId: string
  kind: 'local' | 'wsl'
  distro?: string
  account?: SourceAccount
  /** Every occurrence, not just the ones a snippet was cut for. */
  matchCount: number
  /** The first few hits with their surroundings and the kind of text they sit in. */
  snippets: SearchSnippet[]
}

/**
 * One question the owner answered mid-task, read back out of an `AskUserQuestion`
 * pair. `rejected` is derived from the options, not parsed.
 */
export interface AskDecision {
  question: string
  header: string
  chosen: string[]
  /** Free text the owner typed — the "Other" option. */
  custom: string | null
  rejected: string[]
}

export interface CCTranscriptMessage {
  role: 'user' | 'assistant'
  text: string
  thinking?: string
  toolCalls: { id: string; tool: string; input: unknown; result?: string; isError?: boolean }[]
  timestamp: number
  /** Choices the owner made, on a turn of his own. */
  decisions?: AskDecision[]
}

export interface ChatTranscript {
  sourceId: string
  encodedDir: string
  title: string
  /** The owner's first message, the fallback name of a conversation the CLI never titled. */
  preview: string
  /** How many messages the conversation has, and its last one's time (0 when unknown) and
   *  text on one line, capped: what the terminal sync needs, without the messages. */
  messageCount: number
  lastTimestamp: number
  lastText: string
  /** False when main's read stopped short of the end of the file: the count is then only
   *  a prefix's, and must not be compared with an earlier read's. */
  complete: boolean
}

export interface UsageEntry {
  day: string
  model: string
  project: string
  source: string
  inputTokens: number
  outputTokens: number
  cacheTokens: number
  /** Null when the model has no known price. */
  costUsd: number | null
}

export interface UsageWindows {
  hour: { costUsd: number; tokens: number }
  session: { costUsd: number; tokens: number }
  week: { costUsd: number; tokens: number }
}

export interface UsageReport {
  entries: UsageEntry[]
  windows: UsageWindows
  /** When the history (`entries`) was swept. */
  generatedAt: number
  /** When the transcripts behind `windows` were last checked; the windows are summed at request time. */
  windowsAt: number
}

// Real plan usage from Anthropic's (undocumented) oauth/usage endpoint — the same
// method community HUDs use. See src/main/plan-usage.ts.
export interface PlanWindow {
  key: string
  label: string
  /** 0–100. */
  utilization: number
  resetsAt?: string
}

export type PlanStatus = 'ok' | 'no-credentials' | 'unauthorized' | 'rate-limited' | 'error'

/** Real plan usage for a single account/login (see src/main/plan-usage.ts). */
export interface AccountPlanUsage {
  /** Environments this login is present in (e.g. ['Local', 'Ubuntu-DevOps']). */
  envs?: string[]
  /** True when this identity includes the machine-default login. */
  isDefault?: boolean
  /** Managed account ids (accounts.ts) sharing this identity — matches `Session.accountId`. */
  accountIds?: string[]
  /** 'default' | account id | 'wsl:<distro>' */
  accountKey: string
  /** Display name: the account name, or the distro name for WSL sources. */
  accountName: string
  email?: string
  status: PlanStatus
  error?: string
  /** True when `windows` is carried over from an older successful fetch. */
  stale?: boolean
  /** When carried-over `windows` were read; `fetchedAt` is then the fetch that failed. */
  windowsAt?: number
  subscriptionType?: string
  rateLimitTier?: string
  fetchedAt: number
  windows: PlanWindow[]
}

/** Codex plan-usage badge data for one account (see src/main/codex-usage.ts) — the
 *  Codex analog of AccountPlanUsage/PlanWindow above, but a single window (Codex's
 *  `account/rateLimits/read` reports one primary window, not several named ones). */
export interface CodexAccountUsage {
  /** 0–100. */
  utilization: number
  resetsAt?: string
  windowMinutes?: number
  planType?: string
}

/** One limit window of a tool's account, whichever tool reported it. */
export interface LimitWindow {
  id: string
  /** The provider's own group name (Antigravity's "Gemini Models"). */
  group?: string
  /** The provider's own label, for a window its length alone does not name (Claude's Opus week). */
  label?: string
  minutes?: number
  /** 0 to 100: how much of the window is used. */
  utilization: number
  resetsAt?: string
}

/** How the last reading went. 'unclear': agy cannot tell signed out from offline. */
export type LimitState = 'ok' | 'not-installed' | 'signed-out' | 'unclear' | 'rate-limited' | 'failed'

/** The limits of one account of one tool (the Usage view's cards). */
export interface ToolLimits {
  provider: ProviderId
  accountId: string
  accountName: string
  isDefault: boolean
  plan?: string
  state: LimitState
  /** When `windows` were read; null when they never were. */
  readAt: number | null
  windows: LimitWindow[]
}

/** What one tool used in a day, by model and project. */
export interface ToolUsageEntry {
  day: string // YYYY-MM-DD
  model: string
  /** Null outside any project. */
  project: string | null
  inputTokens: number
  outputTokens: number
  cacheTokens: number
  /** Null when the model has no known price: never 0. */
  costUsd: number | null
}

/**
 * The history of the tools other than Claude: what the conversations kept on this machine
 * used. Codex also gives a total per day for the whole account, use on other machines
 * included, with no split and no model.
 */
export type ToolUsageReport =
  | {
      provider: 'gemini'
      state: 'ok' | 'failed'
      entries: ToolUsageEntry[]
      /** Conversations that could not be read. */
      unread: number
      readAt: number
    }
  | {
      provider: 'codex'
      /** From the sessions on this machine, WSL included. */
      entries: ToolUsageEntry[]
      /** Sessions that could not be read. */
      unreadSessions: number
      /** Of the account's totals: `days`, `lifetimeTokens` and `unread`. */
      state: 'ok' | 'not-installed' | 'signed-out' | 'failed'
      days: { day: string; tokens: number }[]
      /** Includes use older than the first of `days`; null when Codex did not say. */
      lifetimeTokens: number | null
      /** Accounts that could not be read. */
      unread: number
      readAt: number
    }

export interface PlanUsageReport {
  accounts: AccountPlanUsage[]
  /** accountKey of the entry ambient UI should feature. */
  primary?: string
  generatedAt: number
}

// Compatibility alias for the pre-multi-account renderer (UsageView still consumes a
// single account's shape). Batch B migrates the renderer to PlanUsageReport directly.

export interface McpServer {
  name: string
  scope: 'global' | 'project'
  /** Where it's defined: 'local' or a WSL distro name. */
  source: string
  projectPath?: string
  transport: 'stdio' | 'sse' | 'http' | 'unknown'
  command?: string
  args?: string[]
  url?: string
  needsAuth: boolean
  config: Record<string, unknown>
}

// ─── Claude permissions & hooks (from ~/.claude/settings.json) ────────────────

export interface WriteResult {
  ok: boolean
  error?: string
}

export interface ClaudePermissions {
  allow: string[]
  deny: string[]
  ask: string[]
}

export interface ClaudeHookCommand {
  type: 'command'
  command: string
}

export interface ClaudeHookEntry {
  matcher?: string
  hooks: ClaudeHookCommand[]
}

export type ClaudeHooks = Record<string, ClaudeHookEntry[]>

export const HOOK_EVENTS = [
  'PreToolUse',
  'PostToolUse',
  'Stop',
  'SubagentStop',
  'Notification',
  'UserPromptSubmit',
  'SessionStart'
] as const

export type HookEvent = (typeof HOOK_EVENTS)[number]

export interface GitFile {
  path: string
  /** Source path of a rename or copy; `path` is then the destination. */
  origPath?: string
  index: string
  worktree: string
  staged: boolean
  untracked: boolean
  /** Lines added vs HEAD (the whole file for an untracked one). Undefined when unknown. */
  added?: number
  deleted?: number
  binary?: boolean
}

/** One file's change vs HEAD, as git.ts getFileDiff returns it. */
export interface GitFileDiff {
  path: string
  oldText: string
  newText: string
  binary: boolean
  tooLarge: boolean
  /** Unified diff text, for copying; synthesised for an untracked file. */
  patch: string
}

export interface GitStatus {
  isRepo: boolean
  branch: string
  files: GitFile[]
  ahead: number
  behind: number
}

export interface RepoName {
  /** Basename of the origin remote's URL, without a trailing `.git`. */
  remote?: string
  /** Basename of the repository root (`git rev-parse --show-toplevel`). */
  toplevel?: string
}

export type SshAuthType = 'password' | 'key' | 'agent'

/** Which secret answers sudo/su: the login password, a separate one, or none. */
export type ElevationMode = 'login' | 'other' | 'none'
export type ElevateCommand = 'sudo -i' | 'sudo su -' | 'su -'

/** Where a host's login comes from: its own fields, a shared credential, or its group's. */
export type SshAuthSource = 'own' | 'credential' | 'group'

export interface SshHostPublic {
  id: string
  name: string
  host: string
  port: number
  groupId?: string
  /** Always set by main on a listed host (resolved for hosts saved before groups). */
  authSource?: SshAuthSource
  /** The group an inherited login comes from. With `authSource` `group`, `credentialId` and
   *  `credentialName` below are the group's credential, and `credentialMissing` also means
   *  the group is gone or carries none. */
  groupName?: string
  username: string
  authType: SshAuthType
  privateKeyPath?: string
  remotePath?: string
  claudePath?: string
  codexPath?: string
  agyPath?: string
  elevation?: ElevationMode
  elevateCommand?: ElevateCommand
  favorite?: boolean
  production?: boolean
  tags?: string[]
  /** Local port forwards (tunnels); see src/main/port-forwards-pure.ts. */
  forwards?: PortForward[]
  notes?: string
  /** The shared credential this host logs in with. When set, the username, auth type, key
   *  path, elevation and the flags below are the credential's. */
  credentialId?: string
  credentialName?: string
  /** The linked credential no longer exists: the host cannot connect until it is edited. */
  credentialMissing?: boolean
  /** The saved host this one is reached through (a gateway). `''` is explicitly direct. */
  jumpHostId?: string
  /** The gateway's name, for the "via" hint. */
  jumpHostName?: string
  /** The gateway's id, and whether it is the host's own choice or its group's. */
  jumpViaId?: string
  jumpSource?: 'host' | 'group' | 'none'
  /** The gateway it names is gone or cannot be one: the host cannot connect until edited. */
  jumpMissing?: boolean
  /** VPN profiles that run on this host when it is a gateway; see src/main/vpn-pure.ts. */
  vpns?: VpnProfile[]
  /** The VPN on its gateway it needs: absent inherits the group's, `''` is explicitly none. */
  vpnId?: string
  vpnAutoUp?: boolean
  /** The VPN it needs as resolved (its own or its group's), for the row and the header. */
  vpnViaId?: string
  vpnName?: string
  vpnSource?: 'host' | 'group'
  vpnAuto?: boolean
  /** It asks for a VPN its gateway does not have. */
  vpnMissing?: boolean
  /** Units the Status pane watches; absent takes the generic defaults. */
  statusServices?: string[]
  hasPassword: boolean
  hasPassphrase: boolean
  /** A saved secret can answer sudo/su now (the login password in `login` mode, the
   *  elevation password in `other` mode). */
  hasElevation: boolean
}

export interface SshHostInput {
  id?: string
  name: string
  host: string
  port: number
  groupId?: string
  /** `credential` logs in with `credentialId`, `group` with the group's credential; main
   *  then ignores the login fields below. */
  authSource?: SshAuthSource
  username: string
  authType: SshAuthType
  /** undefined keeps the stored secret, null clears it, a non-empty string replaces it. */
  password?: string | null
  privateKeyPath?: string
  passphrase?: string | null
  remotePath?: string
  claudePath?: string
  codexPath?: string
  agyPath?: string
  elevation?: ElevationMode
  /** Same keep/clear/replace rules as the password; kept only in `other` mode. */
  elevationPassword?: string | null
  elevateCommand?: ElevateCommand
  favorite?: boolean
  production?: boolean
  tags?: string[]
  forwards?: PortForward[]
  notes?: string
  /** Log in with this shared credential: main then ignores the login fields above. */
  credentialId?: string
  /** Connect through this saved host (a gateway); absent for direct. */
  jumpHostId?: string
  vpns?: VpnProfile[]
  vpnId?: string
  vpnAutoUp?: boolean
  /** Main keeps only plain unit names; an empty list goes back to the defaults. */
  statusServices?: string[]
}

/** A shared login (see src/main/ssh-credential-pure.ts): no secrets, only whether each
 *  exists, and how many hosts link it. */
export interface SshCredentialPublic {
  id: string
  name: string
  username: string
  authType: SshAuthType
  privateKeyPath?: string
  elevation?: ElevationMode
  elevateCommand?: ElevateCommand
  hasPassword: boolean
  hasPassphrase: boolean
  hasElevation: boolean
  usedBy: number
  /** Server groups that carry it: it cannot be deleted while any does. */
  usedByGroups: number
}

/** A server group (see src/main/ssh-group-pure.ts): plain data, no secrets. */
export interface SshGroupPublic {
  id: string
  name: string
  credentialId?: string
  credentialName?: string
  /** The gateway its servers connect through, unless they set their own. */
  jumpHostId?: string
  /** The VPN on that gateway its servers need, unless they set their own. */
  vpnId?: string
  vpnAutoUp?: boolean
  /** Hosts in it. */
  hosts: number
  /** Of those, the ones that inherit its credential. */
  inheriting: number
}

export interface SshGroupInput {
  id?: string
  name: string
  credentialId?: string
  jumpHostId?: string
  vpnId?: string
  vpnAutoUp?: boolean
}

/** A VPN that runs on a gateway host (see src/main/vpn-pure.ts). Not secret. */
export type VpnKind = 'openvpn' | 'wireguard' | 'nmcli' | 'openfortivpn' | 'custom' | 'powershell'
export interface VpnProfile {
  id: string
  name: string
  kind: VpnKind
  /** The presets' unit, config or connection name. */
  target?: string
  /** `custom` and `powershell` only. */
  up?: string
  down?: string
  status?: string
  /** Unset: sudo for the presets, not for custom. Never for powershell. */
  sudo?: boolean
}
export type VpnState = 'up' | 'down' | 'busy' | 'unknown'
export type VpnFailReason = 'needs-password' | 'wrong-password' | 'sudo' | 'timeout' | 'invalid' | 'connect' | 'failed' | 'not-found'
export type VpnRunResult =
  | { ok: true; up: boolean; output?: string }
  | { ok: false; error: string; reason: VpnFailReason; output?: string }
/** What main announces on `vpn:changed`. */
export interface VpnStatusEvent {
  gatewayId: string
  vpnId: string
  state: VpnState
  error?: string
  reason?: VpnFailReason
  output?: string
  at: number
}
export type VpnStatusResult = { ok: true; statuses: { vpnId: string; result: VpnRunResult }[] } | { ok: false; error: string }
/** A connect that stopped on a VPN that is down, for the "bring it up and try again" button. */
export interface VpnDownInfo {
  gatewayId: string
  gatewayName: string
  vpnId: string
  vpnName: string
}

export type SshGroupsWriteResult = { ok: true; groups: SshGroupPublic[] } | { ok: false; error: string }
export type SshGroupDeleteResult =
  | { ok: true; groups: SshGroupPublic[]; hosts: SshHostPublic[]; orphaned: string[] }
  | { ok: false; error: string }

/** What the credentials form sends: the same keep / clear / replace rules for secrets as a host. */
export interface SshCredentialInput {
  id?: string
  name: string
  username: string
  authType: SshAuthType
  password?: string | null
  privateKeyPath?: string
  passphrase?: string | null
  elevation?: ElevationMode
  elevationPassword?: string | null
  elevateCommand?: ElevateCommand
}

export type SshCredentialsWriteResult = { ok: true; credentials: SshCredentialPublic[] } | { ok: false; error: string }

/** A local port forward kept with a host (src/main/port-forwards-pure.ts). */
export interface PortForward {
  id: string
  label: string
  /** 0 picks a free port each time it starts. */
  localPort: number
  /** As the server resolves it: `localhost` is the server itself. */
  remoteHost: string
  remotePort: number
  autoStart?: boolean
}

/** A tunnel main knows about (`ssh:forwards-list`, `ssh:forwards-changed`). `active` false is
 *  one that stopped on its own, with `error` saying why. */
export interface ForwardStatus {
  hostId: string
  forwardId: string
  localPort: number
  connections: number
  startedAt: number
  active: boolean
  error?: string
}

export type ForwardStartResult = { ok: true; localPort: number } | { ok: false; error: string }

export interface SshKeyInfo {
  name: string
  privatePath: string
  publicPath?: string
  type?: string
  comment?: string
  publicKey?: string
}

export type GenerateKeyResult = { ok: true; key: SshKeyInfo } | { ok: false; error: string }

/** One trusted SSH host key (`ssh:trust-list`; TrustListItem in src/main/ssh-trust-pure.ts).
 *  The fingerprint only, never the key itself. */
export interface TrustedHostKey {
  /** What `ssh:trust-forget` takes: `host:port`, or `<gatewayId>/host:port`. */
  storeKey: string
  host: string
  port: number
  gatewayId?: string
  gatewayName?: string
  /** The saved servers at this address, port and gateway. */
  servers: { id: string; name: string }[]
  type?: string
  fingerprint: string
}

/** Whether saved secrets are really encrypted (`ssh:secret-storage`; see src/main/ssh.ts). */
export interface SecretStorageState {
  encrypted: boolean
  backend?: string
}

/** sshSave / sshDelete: the updated list, or why nothing was written (see src/main/ssh.ts). */
export type SshHostsWriteResult = { ok: true; hosts: SshHostPublic[] } | { ok: false; error: string }

/** One entry from an `sftpList` directory listing (see src/main/sftp.ts). */
export interface RemoteEntry {
  name: string
  path: string
  type: 'directory' | 'file' | 'symlink' | 'other'
  size: number
  mtime: number
}

export interface WslDistro {
  name: string
  isDefault: boolean
  /** The distro's VM is up right now (`wsl -l -v` STATE column). Not the same as
   *  "reachable" — a stopped distro still works, WSL just boots it on connect. */
  running: boolean
}

/** The Remote Session ("Connect") view's target — an SSH host or a WSL distro. */
export type RemoteTarget = { kind: 'ssh'; host: SshHostPublic } | { kind: 'wsl'; distro: string }

/** One container on a remote host or this computer, as main/remote-containers.ts and
 *  main/local-containers.ts list it. */
export interface RemoteContainerRow {
  id: string
  name: string
  image: string
  status: string
  running: boolean
  /** Its compose project and service, from the container's labels. */
  project?: string
  service?: string
  /** Published ports, `host→container`. */
  ports?: string[]
  /** One of a Proxmox node's own containers (LXC): the id is its VMID. */
  lxc?: true
}

/** Which container a container tab enters; the id is re-validated in main. `pct`
 *  is a Proxmox node's own container, which has a shell but no logs. */
export interface RemoteContainerTarget {
  runtime: 'docker' | 'podman' | 'pct'
  sudo: boolean
  id: string
}

/** What a container tab runs: a shell inside it, or its logs. */
export type ContainerTabMode = 'shell' | 'logs'

/** A logs tab's options. Main checks the tail against this same fixed list. */
export type ContainerLogTail = '200' | '500' | '2000' | 'all'
export interface ContainerLogsOptions {
  follow: boolean
  tail: ContainerLogTail
  timestamps: boolean
}

export interface RemoteContainerList {
  ok: boolean
  error?: string
  /** Null when the host has neither docker nor podman. */
  runtime?: 'docker' | 'podman' | null
  sudo?: boolean
  /** The host is a Proxmox node and listed its own containers (LXC) too. */
  lxc?: { sudo: boolean }
  /** One of the runtimes refused while another one was listed. */
  warning?: string
  /** This computer only: the runtime is installed but its engine is not running. */
  notRunning?: boolean
  containers?: RemoteContainerRow[]
}

/** The Status pane's answer (see src/main/remote-status-pure.ts). Each section is null when
 *  the host could not answer it; the others still show. */
export type StatusDiskLevel = 'ok' | 'warn' | 'alert'
export interface StatusDisk {
  filesystem: string
  mount: string
  sizeKb: number
  usedKb: number
  availKb: number
  usedPercent: number
  /** `warn` from 80 %, `alert` from 90 %. */
  level: StatusDiskLevel
}
export type StatusServiceState = 'active' | 'inactive' | 'failed' | 'activating' | 'not-found' | 'unknown'
export interface StatusService {
  name: string
  state: StatusServiceState
  /** systemd's SubState (`running`, `exited`, `dead`...), when it gave one. */
  sub?: string
}
export interface RemoteStatus {
  /** False when the answer was cut short (timeout, dropped channel): what is there still shows. */
  complete: boolean
  load: { one: number; five: number; fifteen: number; cpus: number | null } | null
  uptimeSeconds: number | null
  memory: { totalKb: number; availableKb: number; swapTotalKb: number; swapFreeKb: number } | null
  disks: StatusDisk[] | null
  /** Null when the host has no systemd or the listing did not answer. */
  failedUnits: string[] | null
  services: StatusService[] | null
}
export interface RemoteStatusResult {
  ok: boolean
  error?: string
  status?: RemoteStatus
  /** True when the generic default list was used (the host has no list of its own). */
  defaults?: boolean
}

/** What a container or a compose project can be asked to do. */
export type ContainerAction = 'start' | 'stop' | 'restart'

export type ContainerActionResult = { ok: true } | { ok: false; error: string; reason?: 'unsupported' }

/** One running container's figures. `cpu` is percent of one CPU, so it can pass 100. */
export interface ContainerStatsRow {
  cpu: number | null
  mem: string
  memPerc: number | null
}
export type ContainerStatsResult = { ok: true; stats: Record<string, ContainerStatsRow> } | { ok: false }

export type AuthMode = 'claude-code' | 'api-key'

export interface AuthStatus {
  mode: AuthMode
  claudeCodeDetected: boolean
  hasApiKey: boolean
}

export interface CCAccountStatus {
  id: string
  name: string
  configDir: string | null
  isDefault: boolean
  loggedIn: boolean
  email?: string
  org?: string
  plan?: string
}

export interface AccountList {
  accounts: CCAccountStatus[]
  defaultAccountId: string
}

export type AgentProvider = 'codex' | 'gemini'

export interface ProviderAccountStatus {
  id: string
  name: string
  provider: AgentProvider
  configDir: string | null
  isDefault: boolean
  loggedIn: boolean
  /** false: the CLI itself was not found. Only Antigravity reports it. */
  installed?: boolean
  email?: string
  plan?: string
}

export interface ProviderAccountList {
  accounts: ProviderAccountStatus[]
  defaultAccountId: string
}

/** Common shape AccountPicker renders — CCAccountStatus and ProviderAccountStatus
 *  both satisfy it structurally. */
export interface AccountOption {
  id: string
  name: string
  isDefault?: boolean
  loggedIn: boolean
  email?: string
  plan?: string
}

export interface ApprovalRequest {
  appSessionId: string
  approvalId: string
  tool: string
  input: Record<string, unknown>
  /** Present for `mcp__ops__*` calls: what the gate decided, so the modal can show the
   *  host and the exact argv that will run rather than the tool's raw JSON. */
  ops?: ApprovalOpsContext
}

export interface ApprovalOpsContext {
  hostName: string
  /** `user@host:port` for the header; never a secret. */
  hostAddress: string
  /** 'host': the first touch of a host in an open intervention ("Allow for this
   *  intervention?"); hostName/hostAddress are the host asked for, `reason` says why. */
  tool: 'run' | 'script' | 'read' | 'list' | 'write' | 'plan' | 'host'
  /** For tool 'plan': the steps the model proposes for this run, each already classified
   *  by the gate so the review sheet can say what will happen before anything runs. */
  planSteps?: OpsPlanStep[]
  /** For tool 'plan': the totals the review sheet leads with. */
  planSummary?: { runs: number; asks: number; denied: number; mutates: number }
  class: 'read' | 'mutate'
  reason: string
  rule?: string
  title?: string
  argv?: string[]
  path?: string
  scriptSha256?: string
  /** For script: allowing it shows the model the real client data the script masks by default. */
  reveal?: true
  /** The model's one-line intent for this call (the tool's `why`). Its own claim, so the
   *  UI labels it as the model's words and always shows the exact command beside it. */
  why?: string
  /** Calls already waiting on this host before this one. */
  queuedBehind: number
  /** The runbook folder's name. */
  runbook: string
}

export interface OpsPlanStep {
  /** The step's own words, from the model (and, when a rule matched, the rule's title). */
  title: string
  /** Stored host name the step targets, when it names one the runbook knows. */
  hostName?: string
  /** The canonical command line(s) or `script <name> args…` the gate would run. */
  commands: string[]
  /** What the gate decided at plan time for each command, folded to the worst case. */
  verdict: 'runs' | 'asks' | 'denied' | 'unknown'
  class?: 'read' | 'mutate'
  /** One sentence from the gate: the rule that matched, or why it is refused. */
  reason?: string
  sudo?: boolean
}

/** What a runbook allows, in counts the start screen says in plain words (`ops:load-runbook`). */
export interface OpsPolicySummary {
  /** Read rules that run without asking. */
  autoReads: number
  /** Rules, scripts and the write block that ask the operator each time. */
  asks: number
  /** Rules and scripts that change a host, plus the write block when there is one. */
  mutates: number
  scripts: number
  /** The read block's path patterns, as written. */
  readPaths: string[]
  /** The read block's deny patterns, as written: paths no tool may reach. */
  readDeny: string[]
  /** The first paragraph of RUNBOOK.md after its title, ≤ 300 chars, whitespace collapsed. */
  guidelinesHead: string
}

/** What `ops:load-runbook` returns: enough for the picker, never a secret. */
export type OpsRunbookInfo =
  | {
      ok: true
      name: string
      path: string
      hosts: { id: string; name: string; host: string; groups: string[] }[]
      warnings: string[]
      platform?: string
      strict: boolean
      summary: OpsPolicySummary
    }
  | { ok: false; error: string; errors?: string[] }

/**
 * Which hosts one intervention may touch (docs/INTERVENTIONS_PLAN.md §2). `host` locks the
 * run to one stored host; `open` lets the model ask for any host the runbook allows, once
 * per host per run.
 */
export type OpsScope = { kind: 'host'; hostId: string } | { kind: 'open' }

/** One intervention, as the start screen hands it to `opsTerminalSession`. */
export interface OpsIntervention {
  runbookPath: string
  scope: OpsScope
  /** The operator's words; the CLI's first message and the client report's Assunto. */
  task: string
  ticket?: string
  client?: string
  /** "Hand over to a runbook": the diagnosis run this intervention follows. Main logs the
   *  handover in that run and ends it when this one opens. */
  parentRunId?: string
  /** "Retomar": the earlier run this one continues (a new run, linked to it). Main
   *  continues its Claude conversation when it can, else briefs the model on it. */
  resumesRunId?: string
  /** Earlier runs the operator picked on the start screen (≤ 5, deduped by main). */
  relatedRunIds?: string[]
  /** "Somar à base": the runbook runs added to the base intervention shipped with Argos.
   *  Main ignores it for a built-in runbook. */
  onBase?: boolean
}

/** Where the next page of `ops:runs` starts: a ledger day, and how many of that day's
 *  runs the earlier pages gave. Opaque to the renderer: it passes back what it got. */
export interface OpsRunsCursor {
  day: string
  skip: number
}

/** One run in the history list (`ops:runs`), newest first. */
export interface OpsRunListItem {
  runId: string
  appSessionId: string
  startedAt: string
  endedAt?: string
  /** The runbook folder's name. */
  runbook: string
  /** The runbook folder's path: what a resume loads again. */
  runbookPath: string
  /** The runbook ran added to the base intervention: a resume adds it again. */
  onBase?: true
  /** The locked host, the hosts an open run touched, or (older runs) every runbook host. */
  hostNames: string[]
  task?: string
  /** What a resume starts from: scope, ticket and client, the Claude session it can
   *  continue, and the run this one itself resumed. Absent on older runs. */
  scope?: OpsScope
  ticket?: string
  client?: string
  cliSessionId?: string
  resumesRunId?: string
  ok?: boolean
  aborted?: boolean
  calls: number
  costUsd?: number
  /** What the run came to, in one line (summary, confirmed hypothesis, finding). */
  headline?: string
  findings?: number
  hypotheses?: number
  /** Hypotheses still open when the run ended. */
  openHypotheses?: number
  /** Actions the model noted (now or later): what is left to do after it. */
  followUps?: number
  /** Operator requests never answered, or declined (a stopped run declines its open ones). */
  unansweredAsks?: number
}

/**
 * One ledger line of a live ops run, as main wrote it (`ops:event`). `line.event.kind`
 * is run.start, call.decided, call.asked, call.answered, call.started, call.finished,
 * write.backup, note, operator.asked, operator.answered or run.end (among others); the full field list is OpsAuditEvent in src/main/ops-types.ts.
 */
export interface OpsLiveEvent {
  appSessionId: string
  runId: string
  line: { at: string; prev: string; event: { kind: string; runId: string; callId?: string } & Record<string, unknown> }
}

/** internal: ours, in English; client: the sanitised Relatório Técnico; handover: the pt-PT incident file. */
export type OpsReportKind = 'internal' | 'client' | 'handover'

/** A ledger day imported from a profile archive, as ops:verify reports it (ops-audit-pure.ts). */
export interface OpsImportedVerify {
  lines: number
  importedAt?: string
  archive?: string
}

/** A local ledger day against the manifest, as ops:verify reports it (ops-audit-pure.ts checkManifest). */
export type OpsManifestNote = { kind: 'none' } | { kind: 'behind'; recorded: number; lines: number }
export type OpsManifestProblem =
  | { kind: 'shorter'; recorded: number; lines: number }
  | { kind: 'head-differs'; recorded: number; lines: number }
  | { kind: 'missing'; recorded: number }
  | { kind: 'unrecorded'; lines: number }

/**
 * The model's ask_operator, waiting for the operator (`ops:operator-request`). `askId` is
 * the ledger's id for it: the `operator.asked` / `operator.answered` lines carry the same
 * one, so a card can close when its answer lands (a stop answers it as declined).
 */
export interface OpsSecretRequest {
  appSessionId: string
  requestId: string
  hostId: string
  hostName: string
  prompt: string
}

/**
 * A secret main asks for while a Remote Session connects (`ssh:secret-request`): a password
 * nobody saved, a key's passphrase, or a keyboard-interactive question whose `prompt` is the
 * server's own text (untrusted: plain text only). Shown in the same dialog as the ops one.
 */
export interface HostSecretRequest {
  source: 'host'
  requestId: string
  hostId: string
  hostName: string
  kind: 'password' | 'passphrase' | 'keyboard'
  prompt: string
  /** Show what is typed (a keyboard-interactive question that is not secret). */
  echo: boolean
  /** Offer "save this password". */
  canSave: boolean
}

/** Which secrets a host's terminal can use right now (`ssh:secret-flags`), counting a password
 *  typed at the connect prompt for its live session. */
export type HostSecretFlags = Pick<SshHostPublic, 'hasPassword' | 'hasPassphrase' | 'hasElevation'>

/**
 * What `ops:pending` returns: every prompt main is still waiting on, so a reloaded
 * renderer can rebuild its queues. `toastApprovalIds` are the approvals the toast shows.
 */
export interface OpsPending {
  approvals: ApprovalRequest[]
  secrets: OpsSecretRequest[]
  /** Remote Session connect prompts (not ops, but rebuilt the same way). */
  hostSecrets: HostSecretRequest[]
  operatorAsks: OpsOperatorRequest[]
  toastApprovalIds: string[]
}

/** An intervention main is still running (`ops:running`), for a reloaded main window to
 *  reopen: its terminal (the id its prompts and events carry), its run, and the
 *  intervention as main opened it. */
export interface OpsLiveIntervention {
  terminalId: string
  runId: string
  intervention: OpsIntervention
}

export interface OpsOperatorRequest {
  appSessionId: string
  runId: string
  requestId: string
  askId: string
  cmd: string
  why: string
  hostId?: string
  hostName?: string
  /** What the operator should look for in the output. */
  expect?: string
}

// ─── Planner ──────────────────────────────────────────────────────────────────

export type Effort = 'light' | 'medium' | 'deep'

export interface WeeklyPriority {
  id: string
  title: string
  color: string
}

export interface PlannerTask {
  id: string
  title: string
  /** 0 = Monday … 6 = Sunday, or null for the unscheduled backlog. */
  day: number | null
  done: boolean
  priorityId?: string | null
  /** Start time, "HH:MM". */
  timeOfDay?: string | null
  /** End time, "HH:MM". */
  endTime?: string | null
  durationMin?: number | null
  effort?: Effort | null
  notes?: string | null
}

export interface SavedReview {
  id: string
  createdAt: number
  mode: 'review' | 'reflect'
  model?: string
  score?: number | null
  summary?: string
  warnings?: string[]
  suggestions?: { title: string; detail?: string }[]
  wins?: string[]
  misses?: string[]
  adjustments?: string[]
}

export interface WeekPlan {
  weekStart: string
  intention?: string
  priorities: WeeklyPriority[]
  tasks: PlannerTask[]
  reflection?: string
  reviews?: SavedReview[]
  createdAt: number
  updatedAt: number
}

export type PlannerAssistMode = 'review' | 'draft' | 'reflect' | 'rebalance' | 'import'

// ─── Sprints (Scrum board / standups / burndown) ────────────────────────────────
// Mirror of src/main/sprints.ts — keep both in sync.

export type SprintStatus = 'planning' | 'active' | 'completed'
export type ItemStatus = 'todo' | 'in-progress' | 'done'

export interface SprintItem {
  id: string
  title: string
  notes?: string | null
  status: ItemStatus
  /** Story points. null/undefined = unestimated (counts as 0 in burndown). */
  points?: number | null
  createdAt: number
  /** Set the moment the item first enters 'done' — the burndown x-axis anchor. */
  completedAt?: number | null
  /** The status this item held before its current one — lets un-checking 'done' restore it. */
  prevStatus?: ItemStatus | null
  /** Imported reference: `#481`, or `!49` for a GitLab merge request. */
  ref?: string | null
  /**
   * Issue or change request. Authoritative: on GitHub the reference cannot be read
   * back to a kind, since issues and pull requests share one numbering sequence.
   */
  kind?: 'issue' | 'merge-request' | null
  /** Which forge it came from. Absent means GitLab — nothing else wrote these. */
  forge?: Forge | null
  /** The issue/MR/PR web URL, for the link on the item. */
  url?: string | null
}

/** What a backfill goes looking for: issues, pending change requests, or both. */
export type BackfillKind = 'issues' | 'merge-requests' | 'both'

/** The code-hosting forges the sprint importer can read. */
export type Forge = 'gitlab' | 'github'

/** Cached forge backfill so re-opening the importer doesn't re-hit the MCP each time. */
export interface SprintBackfillCache {
  fetchedAt: number
  project?: string
  projectUrl?: string
  source?: string
  note?: string
  openIssueCount?: number | null
  openMrCount?: number | null
  /** Which fetch produced `items` — switching kind in the importer invalidates them. */
  kind?: BackfillKind
  /** The forge the last fetch ran against. */
  forge?: Forge
  items: BackfillRow[]
}

/** One fetched forge row, before it becomes a sprint item. */
export interface BackfillRow {
  title: string
  points?: number | null
  notes?: string
  kind?: 'issue' | 'merge-request'
  /** `#481` for an issue, `!49` for a merge request. */
  ref?: string
  /** The issue/MR web URL. */
  url?: string
}

export interface DailyStandup {
  /** ISO date "YYYY-MM-DD" — the key; one standup per date per sprint. */
  date: string
  yesterday: string
  today: string
  blockers: string
  updatedAt: number
}

/** What the sprint store returns: the sprints that read fine, and the files that did not. */
export interface SprintList {
  sprints: Sprint[]
  unreadable: string[]
}

export interface Sprint {
  id: string
  name: string
  goal?: string
  /** ISO date "YYYY-MM-DD". */
  startDate: string
  /** ISO date "YYYY-MM-DD", inclusive. */
  endDate: string
  status: SprintStatus
  items: SprintItem[]
  standups: DailyStandup[]
  /** Project folder standups/metrics default to (for git-log digest). */
  projectPath?: string
  /** Last forge backfill result, cached so the importer opens instantly. */
  backfillCache?: SprintBackfillCache
  createdAt: number
  updatedAt: number
}

export interface PlannerAssistResult {
  ok: boolean
  data?: unknown
  error?: string
  raw?: string
  costUsd: number
  /** The user stopped the run (plannerCancel): nothing to show, not even an error. */
  cancelled?: boolean
}

// ─── Terminal (embedded PTY) ────────────────────────────────────────────────

export interface TerminalCreateOptions {
  cwd?: string
  /** An ops terminal: the relay token env and the MCP config the CLI starts with (see
   *  docs/OPS_AGENT_PLAN.md phase 5). Local shells only. */
  ops?: { env: Record<string, string>; mcpConfigPath: string }
  /** The account id for the chat's provider (Claude account, CODEX_HOME account, or Gemini account). */
  accountId?: string
  /** Run inside this WSL distro (for WSL-backed chats). */
  wslDistro?: string
  /** Connect over SSH to this remote host id (for remote-backed chats). */
  remoteHostId?: string
  /** Which CLI this terminal is for. Defaults to 'claude'. */
  provider?: ProviderId
  /** The chat's Claude Code session id, when a conversation already exists under it —
   *  launching claude resumes it. */
  resumeSessionId?: string
  /** The id reserved for a conversation that does not exist yet — launching claude
   *  creates under it (--session-id) instead of failing to resume it. */
  pinSessionId?: string
  /** The chat's first message. A local Claude launch that creates its session takes it on
   *  the CLI's command line and answers promptOnCommandLine; so does an ops terminal that
   *  resumes its session (a resumed intervention), on the --resume step. Otherwise it is
   *  ignored. */
  initialPrompt?: string
  cols: number
  rows: number
}

export interface TerminalCreateResult {
  ok: boolean
  shell?: string
  /** True when a LOCAL shell already spawned the provider CLI directly (non-interactive
   *  invocation) — the renderer should skip its own auto-start timer/terminalStartCli call
   *  and just arm the reveal-on-settle logic. Omitted/false for wsl/ssh, which still rely
   *  on terminalStartCli typing the launch command into an interactive remote shell. */
  cliLaunched?: boolean
  /** True when an already-live pty was reattached to instead of a new one being spawned —
   *  the terminal survived the renderer unmounting (navigating away and back). */
  reused?: boolean
  /** The reused pty's buffered output, for the fresh xterm instance to replay before any
   *  live chunk arrives. Only present on the reuse path. */
  buffer?: string
  /** Why the terminal couldn't start, for the renderer to show verbatim. Only on `ok: false` —
   *  a bare "Failed to start terminal." leaves nothing to act on (a missing shell, an
   *  unreachable cwd and a deleted SSH host all look identical). */
  error?: string
  /** True when the CLI was launched with initialPrompt as its own first message — the
   *  renderer must not type it in as well. */
  promptOnCommandLine?: boolean
}

export interface TerminalDataEvent {
  id: string
  data: string
}

/**
 * The CLI in a pty raised a notification — see terminal-osc-pure.ts.
 *
 * `reason` is what it asks the user for (a command to approve, say) and null when it no
 * longer needs them, a finished turn included.
 */
export interface TerminalNotifyEvent {
  id: string
  reason: WaitReason | null
}

/** A pty whose CLI is waiting on the user now, and for what. */
export interface TerminalWaiting {
  id: string
  reason: WaitReason
}

/** A pty started or stopped producing output — see busyTerminals() in main/terminal.ts. */
export interface TerminalBusyEvent {
  id: string
  busy: boolean
}

export interface TerminalExitEvent {
  id: string
  exitCode: number
}

// ─── Remote shell (Remote Session SSH terminal, over the SFTP connection) ──────

export interface RemoteShellDataEvent {
  id: string
  data: string
}

export interface RemoteShellExitEvent {
  id: string
  code: number
}

/** Main saw the shell stop at a password prompt (or stop showing one): a hint, no content. */
export interface RemoteShellSecretHintEvent {
  id: string
  kind: 'sudo' | 'login' | 'passphrase' | null
}

/** A CLI a server's session can open a terminal on: Claude Code, Codex, or Antigravity (`agy`). */
export type RemoteCli = 'claude' | 'codex' | 'agy'

export type RemoteShellSendSecretResult =
  | { ok: true }
  | { ok: false; reason: 'unknown-shell' | 'not-a-host-shell' | 'no-secret' | 'no-prompt' | 'rate-limited' | 'labs-off' }

export type RemoteShellElevateResult =
  | { ok: true }
  | { ok: false; reason: 'unknown-shell' | 'not-a-host-shell' | 'no-secret' | 'rate-limited' | 'labs-off' }

// ─── Auto-update ────────────────────────────────────────────────────────────

export type UpdaterStateKind =
  | 'disabled'
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloaded'
  | 'error'

export interface UpdaterState {
  state: UpdaterStateKind
  version?: string
  error?: string
  /** Updates are installed by hand (macOS): 'available' means a version is out. */
  manual?: boolean
  currentVersion: string
}

/** A Claude Code conversation addressed from outside the app — an `argos://session` link. */
export interface CcSessionTarget {
  sourceId?: string
  encodedDir: string
  sessionId: string
}

/**
 * What the Notifications panel shows: the block to paste manually, and whether the
 * hook is already wired up (however it got there — by the install button or by hand).
 */
export interface NotifyHookInfo {
  command: string
  block: string
  /** The same command as a session inside a WSL distro can reach it (Windows only). */
  wslCommand: string | null
  wslBlock: string | null
  installed: boolean
  settingsPath: string
}

/** `notifyHookInfo`'s shape, plus the outcome of the write `notifyHookInstall` attempted. */
export interface NotifyHookInstallResult extends NotifyHookInfo {
  ok: boolean
  error?: string
}

/** What the preload exposes as `window.electronAPI` (src/preload/index.ts). */
export interface ElectronAPI {
  platform: string
  setZoom: (factor: number) => Promise<number>

  // Auto-update
  updaterState: () => Promise<UpdaterState>
  updaterCheck: () => Promise<UpdaterState>
  updaterInstall: () => Promise<void>

  // Dev instance (npm run dev)
  devIsDev: () => Promise<boolean>
  devSyncFromProd: () => Promise<{ ok: boolean; error?: string }>

  // Profile export / import (Settings). Main shows the save/open dialogs itself; a
  // successful import relaunches the app right after replying.
  profileExportCandidates: () => Promise<ExportCandidates>
  profileExport: (req: ExportRequest) => Promise<ExportResult>
  profileImportPreview: () => Promise<ImportPreviewResult>
  profileImport: (req: ImportRequest) => Promise<ImportResult>
  profileShowFile: (path: string) => Promise<void>
  /** After an import that skipped something: the same clean relaunch. */
  profileRelaunch: () => Promise<void>
  onUpdaterEvent: (cb: (data: UpdaterState) => void) => () => void

  // Tray / quick-launcher overlay — events received by the MAIN window
  onNewChat: (cb: (folderPath?: string) => void) => () => void
  onOverlayPrompt: (cb: (payload: { prompt: string }) => void) => () => void
  onOpenSession: (cb: (sessionId: string) => void) => () => void
  onOpenCcSession: (cb: (target: CcSessionTarget) => void) => () => void
  notifyHookInfo: () => Promise<NotifyHookInfo>
  notifyHookInstall: () => Promise<NotifyHookInstallResult>

  // Quick-launcher overlay — calls made by the OVERLAY window
  overlaySubmit: (payload: { prompt: string }) => void
  overlayOpenSession: (sessionId: string) => void
  overlayOpenMain: () => void
  overlayHide: () => void
  overlayShortcut: () => Promise<string>
  onOverlayShown: (cb: () => void) => () => void

  // Window controls (custom frameless title bar)
  windowMinimize: () => Promise<void>
  windowMaximizeToggle: () => Promise<boolean>
  windowClose: () => Promise<void>
  windowIsMaximized: () => Promise<boolean>
  windowGetBounds: () => Promise<{ x: number; y: number; width: number; height: number }>
  windowSetBounds: (bounds: { x: number; y: number; width: number; height: number }) => void
  onWindowMaximized: (cb: (maximized: boolean) => void) => () => void
  windowIsFullScreen: () => Promise<boolean>
  onWindowFullScreen: (cb: (fullScreen: boolean) => void) => () => void

  // Microphone permission for the companion's voice. macOS asks the user once
  // (TCC); elsewhere the first resolves 'granted'. The second opens the OS page
  // where the microphone is granted to apps (no-op on Linux).
  ensureMicrophoneAccess(): Promise<'granted' | 'denied' | 'restricted' | 'unsupported'>
  openMicrophoneSettings(): Promise<void>

  // Auth
  authStatus: () => Promise<AuthStatus>
  setAuthMode: (mode: AuthMode) => Promise<AuthStatus>
  setApiKey: (key: string) => Promise<AuthStatus>
  hasApiKey: () => Promise<boolean>

  // Accounts (multiple Claude Code logins)
  accountsList: () => Promise<AccountList>
  accountsAdd: (name: string) => Promise<CCAccountStatus>
  accountsRename: (id: string, name: string) => Promise<AccountList>
  accountsRemove: (id: string) => Promise<AccountList>
  accountsSetDefault: (id: string) => Promise<AccountList>
  accountsLogin: (id: string) => Promise<{ launched: boolean; command: string }>


  // Provider accounts (multiple Codex / Gemini logins)
  providerAccountsList: (provider: AgentProvider) => Promise<ProviderAccountList>
  /** The account as stored: its login state comes with the next list. */
  providerAccountsAdd: (
    provider: AgentProvider,
    name: string
  ) => Promise<Pick<ProviderAccountStatus, 'id' | 'name' | 'provider' | 'configDir' | 'isDefault'>>
  providerAccountsRename: (provider: AgentProvider, id: string, name: string) => Promise<ProviderAccountList>
  providerAccountsRemove: (provider: AgentProvider, id: string) => Promise<ProviderAccountList>
  providerAccountsSetDefault: (provider: AgentProvider, id: string) => Promise<ProviderAccountList>
  providerAccountsLogin: (
    provider: AgentProvider,
    id: string
  ) => Promise<{ launched: boolean; command: string }>

  // Codex plan-usage badge (the Codex analog of ccPlanUsage below), keyed by account id
  codexUsage: (force?: boolean) => Promise<Record<string, CodexAccountUsage>>
  // Antigravity's badge (src/main/agy-usage.ts): its one account, under 'default'
  agyUsage: (force?: boolean) => Promise<Record<string, CodexAccountUsage>>
  // Every limit window of either, one entry per account; empty while the CLI is switched off
  toolLimits: (provider: 'codex' | 'gemini', force?: boolean) => Promise<ToolLimits[]>
  toolUsage: (provider: 'codex' | 'gemini', force?: boolean) => Promise<ToolUsageReport>

  // Approvals (ops terminals)
  onApprovalRequest: (cb: (data: ApprovalRequest) => void) => () => void
  respondApproval: (payload: {
    approvalId: string
    allow: boolean
    updatedInput?: Record<string, unknown>
    /** Ops calls: "deny and stop the run". Always treated as a deny. */
    stop?: boolean
    /** Ops plans, with allow: 0-based indices into `ops.planSteps` of the steps to skip. Out-of-range or title-only steps are ignored. */
    skipSteps?: number[]
  }) => Promise<{ ok: boolean }>
  onApprovalResolved: (cb: (approvalId: string) => void) => () => void

  // Approval toast window
  onToastApproval: (cb: (data: ApprovalRequest) => void) => () => void
  toastOpenMain: () => void

  // A chat popped out into its own window
  /** `atCursor`: the chat was dragged out, so its window opens where it was dropped. */
  popoutOpen: (spec: ChatPopoutSpec, atCursor?: boolean) => Promise<boolean>
  /** Whether the cursor is outside the main window, asked when a chat's drag ends. */
  popoutCursorOutside: () => Promise<boolean>
  popoutSpec: (sessionId: string) => Promise<ChatPopoutSpec | null>
  popoutFocus: (sessionId: string) => Promise<boolean>
  /** Closes a deleted chat's pop-out; false when it had none. */
  popoutClose: (sessionId: string) => Promise<boolean>
  popoutList: () => Promise<string[]>
  onPopoutClosed: (cb: (sessionId: string) => void) => () => void
  /** A popped-out chat was renamed: its window follows. False when the chat is not out. */
  popoutUpdate: (sessionId: string, patch: { name?: string }) => Promise<boolean>
  // A server in a window of its own (experimental features)
  /** Opens the server's window, or brings it forward. False when main refuses it. */
  serverWindowOpen: (hostId: string) => Promise<boolean>
  /** In a server window: the server it was opened on and the id of its shell. */
  serverWindowSpec: () => Promise<{ host: SshHostPublic; terminalId: string } | null>
  /** The servers with a window open. */
  serverWindowList: () => Promise<string[]>
  onServerWindowClosed: (cb: (hostId: string) => void) => () => void
  /** In a pop-out: main changed this window's spec (a rename). */
  onPopoutSpecChanged: (cb: (spec: ChatPopoutSpec) => void) => () => void

  // Config / models
  /** Null when it was never read, as offline. */
  eurRate: () => Promise<EurRate | null>
  getConfig: () => Promise<AppConfig>
  getModels: () => Promise<ModelInfo[]>
  setDefaultModel: (modelId: string) => Promise<{ defaultModel: string }>
  cliUpdatesState: () => Promise<CliUpdatesState>
  cliUpdatesSetAuto: (on: boolean) => Promise<CliUpdatesState>
  cliUpdatesWait: () => Promise<CliUpdatesState>
  cliUpdatesRun: () => Promise<CliUpdatesState>
  setProviderEnabled: (id: ProviderId, on: boolean) => Promise<{ providers: EnabledProviders; defaultModel: string }>
  setLimits: (limits: Partial<UsageLimits>) => Promise<UsageLimits>
  setUiPrefs: (prefs: UiPrefsPatch) => Promise<UiPrefs>
  /**
   * Fires in every window whenever the resolved appearance changes — a save from
   * the settings screen, or the OS flipping light/dark while mode is 'system'.
   * Returns its own unsubscribe.
   */
  onUiPrefs: (cb: (ui: UiPrefs) => void) => () => void
  /** Whether the system reports an assistive technology (a screen reader) running. */
  accessibilitySupport: () => Promise<boolean>
  /** Fires in every window when that changes. Returns its own unsubscribe. */
  onAccessibilitySupport: (cb: (on: boolean) => void) => () => void
  /** Turns the experimental features on or off; resolves to the saved value. */
  setLabs: (on: boolean) => Promise<boolean>
  /** Fires in every window when the experimental features are turned on or off. */
  onLabs: (cb: (on: boolean) => void) => () => void
  /** Unlocks developer mode (the Alpha menu) or locks it again; resolves to the saved
   *  value. Locking turns the experiments off but keeps their switches. */
  setDevMode: (on: boolean) => Promise<boolean>
  /** Fires in every window when developer mode is unlocked or locked. */
  onDevMode: (cb: (on: boolean) => void) => () => void
  /** Ask Argos, the assistant (labs). It answers from a snapshot of the app's state and
   *  can act on nothing. Refused ('labs-off') unless developer mode and its switch are
   *  both on. */
  assistantAsk: (payload: {
    askId: string
    question: string
    history: { role: 'user' | 'assistant'; text: string }[]
    /** The conversation this question continues (from a result or the history); absent
     *  starts a new one, and main answers with its id. */
    conversationId?: string
    /** A past exchange pinned to this question only; it goes in the prompt as data. */
    pinned?: { question: string; answer: string }
    /** The user chose "Ask anyway" past today's budget: this one question is not refused
     *  for it ('budget'), and its cost is counted as any other. */
    acknowledgeBudget?: boolean
  }) => Promise<AssistantAskResult>
  /** Saved conversations; empty while labs or the assistant is off. */
  assistantHistoryList: () => Promise<AssistantHistoryList>
  /** One saved conversation's turns, oldest first; [] for an unknown id or while off. */
  assistantHistoryGet: (conversationId: string) => Promise<AssistantSavedTurn[]>
  /** "Forget all": deletes every saved conversation and fact. Argos's usage tally stays,
   *  as the daily budget reads it. `ok: false` while off or on a failure. */
  assistantHistoryForget: () => Promise<{ ok: boolean }>
  assistantFactsList: () => Promise<AssistantFact[]>
  /** Keeps a fact. Only from the user's click on the fact card: no model writes one.
   *  'full' at 50 facts; the same text twice answers the fact already kept. */
  assistantFactsAdd: (text: string) => Promise<AssistantFactAddResult>
  assistantFactsDelete: (id: string) => Promise<{ ok: boolean }>
  /** Argos's tally for the last `days` days (1 to 400), today included. */
  assistantUsage: (days: number) => Promise<AssistantUsageResult>
  /** From the main window only: Argos's state, unseen count and whether something waits,
   *  sent when one changes. Main cleans it and passes it to the summon window and the orb;
   *  ignored from any other window and while the gate is off. */
  assistantSetPresence: (presence: AssistantPresence) => void
  /** The last presence the main window sent (idle before any); null while the gate is off. */
  assistantPresence: () => Promise<AssistantPresence | null>
  /** Fires in the summon window and the orb when the main window's presence changes. */
  onAssistantPresence: (cb: (presence: AssistantPresence) => void) => () => void
  /** The counts for the suggested questions and the morning line; null while the gate is off. */
  assistantGlance: () => Promise<AssistantGlance | null>
  /** Hides the summon window (Escape, or after opening the main one). */
  assistantSummonHide: () => void
  /** Hides the summon window and brings the main window up on the assistant view. */
  assistantOpenMain: () => void
  /** The mini orb's page only: pressed ('start'), let go ('end') or lost the pointer
   *  ('cancel'). Main drags the window in between; a release that did not move is a click. */
  assistantOrbDrag: (phase: 'start' | 'end' | 'cancel') => void
  /** The summon accelerator that registered, '' for none (empty, taken, or refused). */
  assistantSummonShortcut: () => Promise<string>
  /** Push-to-talk (phase 6): a 16 kHz mono 16-bit WAV, at most 30 s, from the main window
   *  or the summon window, transcribed on this computer. 'unavailable' unless the gate and
   *  voice in are on (also when they went off while it ran), or the model is missing. The
   *  text only ever goes into the line to ask: never to a card (rule 1). */
  assistantVoiceTranscribe: (wav: ArrayBuffer) => Promise<CompanionVoiceResult>
  /** Pressed to talk: main stops Argos speaking and loads the recognizer meanwhile. */
  assistantVoicePrepare: () => void
  /** What push-to-talk is doing, for the orb outside the view (recording is listen,
   *  transcribing is think). Send 'idle' when done, cancelled or failed. */
  assistantVoicePhase: (phase: AssistantVoicePhase) => void
  /** Something to say, to the window that asked only (see AssistantSpeakMessage). */
  onAssistantSpeak: (cb: (msg: AssistantSpeakMessage) => void) => () => void
  /** Stop saying utterance `id` now (a stop, a barge-in, the pref or the gate off, or main
   *  gave up waiting). Drop any chunk of it that comes after. */
  onAssistantSpeechStop: (cb: (msg: { id: string }) => void) => () => void
  /** The utterance ended: 'done', 'no-voice' (no system voice for its language: never a
   *  pt-BR one for pt-PT) or 'failed'. */
  assistantSpeechEnded: (id: string, reason: AssistantSpeechEndReason) => void
  /** The user talked, typed, clicked, pressed Escape, or the window hid: stop speaking. */
  assistantSpeechBarge: () => void
  /** Stops the question in flight, if it is this one. */
  assistantStop: (askId: string) => Promise<{ ok: true }>
  /** A proposal card's button: the intent main resolved and logged, once; null when the
   *  card is unknown, used, expired, could not be logged, or proposals or the gate are off.
   *  Run the intent only when it is not null. A todo card is run by main (with `edit`, the
   *  add card's title and due as the user left them) and answers `{ kind: 'applied' }`,
   *  or null when it could not be saved or the edit was refused. */
  assistantProposalConfirm: (id: string, edit?: AssistantCardEdit) => Promise<AssistantProposalIntent | { kind: 'applied' } | null>
  /** A proposal card's dismiss; logged. `ok: false` for a card unknown, used or expired. */
  assistantProposalDismiss: (id: string) => Promise<{ ok: boolean }>
  /** The summon window's card button: main confirms the card (as assistantProposalConfirm
   *  does), forwards the intent to the main window and shows it. The intent never comes
   *  back here. False when main gave nothing (expired, used, off). */
  assistantProposalOpen: (id: string, edit?: AssistantCardEdit) => Promise<boolean>
  /** The main window: an intent main confirmed for a card clicked in the summon window.
   *  Only main sends it. Check it (navigationFor) before running it. */
  onAssistantIntent: (cb: (intent: unknown) => void) => () => void
  /** How the intervention of an app session last ended, from its run.end in the ledger;
   *  null while there is none, or while labs or the assistant is off. */
  assistantInterventionOutcome: (
    appSessionId: string
  ) => Promise<{ outcome: 'finished' | 'finished-with-follow-ups' | 'failed' | 'stopped' } | null>
  /** The answer as it streams, to the window that asked. */
  onAssistantDelta: (cb: (data: { askId: string; text: string }) => void) => () => void
  /** Argos is looking something up for the question in flight; what it had said so far
   *  is void. `tool` is one of its lookups, or null for one this build does not name. */
  onAssistantLookup: (cb: (data: { askId: string; tool: string | null }) => void) => () => void
  /** Turns the assistant orb on or off (it shows only while labs is on); resolves to the saved value. */
  setAssistant: (on: boolean) => Promise<boolean>
  /** Fires in every window when the assistant orb is turned on or off. */
  onAssistant: (cb: (on: boolean) => void) => () => void
  /** Lays a patch over Argos's settings; main cleans it key by key and resolves to the
   *  saved settings. While labs or the assistant is off nothing is saved and the
   *  settings come back as they stand. */
  setAssistantPrefs: (patch: Partial<AssistantPrefs>) => Promise<AssistantPrefs>
  /** Fires in every window when Argos's settings change. */
  onAssistantPrefs: (cb: (prefs: AssistantPrefs) => void) => () => void
  setSystemPrefs: (
    prefs: Partial<SystemPrefs>
  ) => Promise<{ system: SystemPrefs; registeredShortcut: string }>
  /** Set the ops folders: a key left out keeps its value, null or '' resets it to the default
   *  (no runbooks folder), a relative path is refused. `runbookFolders` replaces the whole
   *  list (null empties it). `dirs` are the effective folders after the change. */
  setOpsPrefs: (patch: {
    reportsDir?: string | null
    handoversDir?: string | null
    runbooksDir?: string | null
    runbookFolders?: string[] | null
  }) => Promise<{ ok: true; ops: OpsPrefs; dirs: OpsDirs } | { ok: false; error: string }>
  /** The effective ops folders: the setting, or its default resolved under home. */
  opsDirs: () => Promise<OpsDirs>
  /** Companion prefs, cleaned in main; `registeredShortcut` is the summon key that won. */
  setCompanionPrefs: (
    patch: Partial<CompanionPrefs>
  ) => Promise<{ companion: CompanionPrefs; registeredShortcut: string; registeredVoiceShortcut: string }>

  // Desktop companion — the pet and bubble windows and, for the list, the main window
  companion: {
    list: () => Promise<CompanionList>
    /**
     * null when the text was empty or too long. Nothing is saved for query / needs-title,
     * nor for 'cancelled'. `id` names the capture for captureCancel while the model reads
     * its date (onCaptureThinking).
     */
    capture: (text: string, source?: 'text' | 'voice', id?: string) => Promise<CompanionCaptureResult | null>
    /** Esc while the model reads a capture's date: that capture resolves 'cancelled'. */
    captureCancel: (id: string) => Promise<boolean>
    undo: (id: string, kind: 'todo' | 'note') => Promise<boolean>
    update: (todo: CompanionTodo) => Promise<CompanionTodo | null>
    /** A todo or a note, by id. */
    delete: (id: string) => Promise<boolean>
    /** Whether a folder exists and has `.obsidian/` (Settings warns, never refuses). */
    obsidianInfo: (dir: string) => Promise<{ exists: boolean; isVault: boolean }>
    /** Write every note not yet in the vault (plan §6.2). */
    obsidianExport: () => Promise<{ exported: number; failed: number }>
    done: (id: string, done: boolean) => Promise<CompanionTodo | null>
    /** Hand a todo to the active sprint as a new item (plan §6.1); never twice. */
    promote: (id: string) => Promise<CompanionPromoteResult>
    /** Drop a promoted todo's link once its sprint item is gone; it is a plain todo again. */
    unlink: (id: string) => Promise<CompanionTodo | null>
    snooze: (id: string, option: CompanionSnoozeRequest) => Promise<CompanionTodo | null>
    /** Close the reminder bubble for this todo; it stays fired. */
    dismiss: (id: string) => Promise<boolean>
    /** Mute until this instant; null lifts it. Resolves to the stored value. */
    dnd: (untilMs: number | null) => Promise<number | null>
    state: () => Promise<CompanionStateView>
    /** This window's page zoom, inherited from the main window's UI size (same origin). */
    zoom: () => Promise<number>
    bubbleSize: (width: number, height: number) => void
    bubbleClose: () => void
    dragStart: () => void
    dragEnd: () => void
    openMain: () => void
    /** "Abrir" on a terminal bubble: that chat in the main window. */
    terminalOpen: (key: string) => void
    /** "Abrir" on a plan alert bubble: the usage view in the main window. */
    planOpen: () => void
    /** A click on the dog: the bubble opens for typing (or closes if it is). */
    summon: () => void
    /** A long press on the dog: he wags, nothing opens. */
    pet: () => void
    /** Right-click on the dog: main pops the native menu at the cursor. */
    petMenu: () => void
    onShown: (cb: () => void) => () => void
    onBubbleMode: (cb: (bubble: CompanionBubblePayload) => void) => () => void
    onBubbleAnchor: (cb: (anchor: CompanionBubbleAnchor) => void) => () => void
    onPetState: (cb: (state: CompanionPetState) => void) => () => void
    /** Which way the walk faces; sent before each `walking` state. */
    onPetFacing: (cb: (facing: CompanionPetFacing) => void) => () => void
    /** The size setting changed: the sprite scales with the window main already resized. */
    onPetSize: (cb: (size: CompanionPetSize) => void) => () => void
    /** The animal changed in Settings; the pet swaps its sheets. */
    onPetCharacter: (cb: (character: CompanionCharacter) => void) => () => void
    /** The capture with this id is waiting on the model for its date (plan §5.1, layer 2). */
    onCaptureThinking: (cb: (id: string) => void) => () => void
    onChanged: (cb: (list: CompanionList) => void) => () => void
    voiceStatus: () => Promise<CompanionVoiceStatus>
    /** Start the first-use model download; progress arrives on onVoiceProgress. */
    voiceInstall: () => Promise<CompanionVoiceStatus>
    voiceCancelInstall: () => Promise<CompanionVoiceStatus>
    /** A 16 kHz mono 16-bit WAV, at most 30 s. The bubble only. */
    voiceTranscribe: (wav: ArrayBuffer) => Promise<CompanionVoiceResult>
    /** Load the recognizer now, while the recording runs. */
    voicePrepare: () => void
    voicePhase: (phase: CompanionVoicePhase) => void
    onVoiceProgress: (cb: (status: CompanionVoiceStatus) => void) => () => void
    /** The dictation shortcut was pressed: start, or stop, recording. */
    onVoiceToggle: (cb: () => void) => () => void
    /** The bubble was hidden mid-recording: drop it. */
    onBubbleHidden: (cb: () => void) => () => void
  }

  // Claude Code data
  ccSources: () => Promise<SourceInfo[]>
  ccListProjects: () => Promise<CCProject[]>
  ccListSessions: (
    sourceId: string,
    encodedDir: string,
    archived?: boolean
  ) => Promise<CCSessionMeta[]>
  ccChatTranscript: (
    cwd: string,
    sessionId: string,
    preferSourceId?: string
  ) => Promise<ChatTranscript | null>
  ccUsage: (force?: boolean) => Promise<UsageReport>
  ccPlanUsage: (force?: boolean) => Promise<PlanUsageReport>
  onPlanUsage: (cb: (report: PlanUsageReport) => void) => () => void
  onOpenView: (cb: (view: string) => void) => () => void
  ccSearch: (
    query: string,
    scope?: { sourceId: string; encodedDir: string }
  ) => Promise<SearchHit[]>
  ccSessionPeek: (
    sourceId: string,
    encodedDir: string,
    sessionId: string,
    archived?: boolean
  ) => Promise<SessionPeek | null>
  ccSessionArchive: (s: string, d: string, id: string) => Promise<LifecycleResult>
  ccSessionUnarchive: (s: string, d: string, id: string) => Promise<LifecycleResult>
  ccSessionDelete: (s: string, d: string, id: string, archived?: boolean) => Promise<LifecycleResult>
  ccSessionRename: (
    s: string,
    d: string,
    id: string,
    title: string,
    archived?: boolean
  ) => Promise<LifecycleResult>
  ccChatRename: (
    cwd: string,
    sessionId: string,
    title: string,
    preferSourceId?: string
  ) => Promise<LifecycleResult>
  ccSessionMove: (
    s: string,
    d: string,
    id: string,
    toSource: string,
    toDir: string,
    archived?: boolean
  ) => Promise<LifecycleResult>
  ccFavorites: () => Promise<string[]>
  ccSetFavorite: (sourceId: string, encodedDir: string, on: boolean) => Promise<string[]>
  /** Filing only — the flag lives in preferences, no file moves. */
  ccProjectArchive: (sourceId: string, encodedDir: string, on: boolean) => Promise<string[]>
  /** Refused with `not-empty` while the project still holds any transcript. */
  ccProjectDelete: (sourceId: string, encodedDir: string) => Promise<ProjectOpResult>
  /** `claude` processes live on this machine right now, read from the registry. */
  ccLiveSessions: () => Promise<LiveSession[]>
  /**
   * The session id of the `claude` running under each of these chat terminals,
   * keyed by terminal id and omitted where there is nothing to adopt. For chats
   * whose CLI started without the id the chat had picked for it.
   */
  ccAdoptSessions: (terminalIds: string[]) => Promise<Record<string, string>>
  /** Match Codex terminal chats to the conversations they started, by folder and
   *  time. Returns only the chats it could place. */
  codexLinkThreads: (
    chats: { id: string; cwd: string; startedAt: number }[],
    claimed: string[],
    accountId?: string
  ) => Promise<Record<string, { threadId: string; title: string | null }>>
  /** The same for Antigravity terminal chats, which have one history on the machine. */
  agyLinkThreads: (
    chats: { id: string; cwd: string; startedAt: number }[],
    claimed: string[]
  ) => Promise<Record<string, { threadId: string; title: string | null }>>
  /** Claude Code's permission rules in the project's own `.claude` folder. */
  projectRules: (sourceId: string, encodedDir: string) => Promise<ProjectRulesResult>
  /** Add one rule or take it out; answers with the rules as they are then. */
  setProjectRule: (sourceId: string, encodedDir: string, rule: ProjectRule, on: boolean) => Promise<ProjectRulesResult>
  /** Move the project's real folder on disk, and re-key everything that named it. */
  ccProjectMove: (
    sourceId: string,
    encodedDir: string,
    toPath: string
  ) => Promise<ProjectMoveResult>
  ccSetSessionTags: (
    sourceId: string,
    encodedDir: string,
    sessionId: string,
    tags: string[]
  ) => Promise<SetTagsResult>
  ccLabels: () => Promise<LabelRegistry>
  ccLabelSetColor: (name: string, color?: string) => Promise<LabelRegistry>
  ccLabelUsage: (name: string) => Promise<{ count: number }>
  ccLabelRename: (from: string, to: string) => Promise<LabelRenameResult>
  ccLabelMerge: (from: string, into: string) => Promise<{ merged: number; failed: number }>
  ccLabelDelete: (name: string) => Promise<{ cleared: number; failed: number }>

  // MCP
  mcpList: () => Promise<McpServer[]>
  mcpUpsert: (name: string, cfg: Record<string, unknown>) => Promise<McpServer[]>
  mcpRemove: (name: string) => Promise<McpServer[]>

  // Planner
  plannerGet: (weekStart: string) => Promise<WeekPlan>
  plannerSave: (week: WeekPlan) => Promise<WeekPlan>
  /** Main changed the week that starts on `weekStart` itself (a Planner card of Argos the
   *  user confirmed). Returns the unsubscribe. */
  onPlannerChanged: (cb: (weekStart: string) => void) => () => void

  plannerAssist: (payload: {
    mode: PlannerAssistMode
    week: WeekPlan
    notes?: string
    images?: { mediaType: string; data: string }[]
    model?: string
    accountId?: string
    /** Names the run, for plannerCancel. */
    runId?: string
  }) => Promise<PlannerAssistResult>
  /** Stop the planner help, standup draft or backfill run started with this `runId`; it
   *  answers `cancelled`. False when no such run is in flight. Other runs go on. */
  plannerCancel: (runId: string) => Promise<boolean>

  // Sprints (Scrum board / standups / burndown)
  sprintList: () => Promise<SprintList>
  sprintSave: (sprint: Sprint) => Promise<Sprint>
  /** Main changed the sprints itself (a sprint move of Argos the user confirmed). Returns
   *  the unsubscribe. */
  onSprintsChanged: (cb: () => void) => () => void
  sprintDelete: (id: string) => Promise<Sprint[]>
  standupGenerate: (payload: {
    projectPath?: string
    date: string
    boardSummary?: string
    model?: string
    accountId?: string
    /** Names the run, for plannerCancel. */
    runId?: string
  }) => Promise<{
    ok: boolean
    data?: { yesterday?: string; today?: string; blockers?: string }
    error?: string
    /** The user stopped the run (plannerCancel). */
    cancelled?: boolean
    raw?: string
    costUsd: number
    commitCount: number
    /** Set when the draft ran on Claude Code instead of the model picked, and why. */
    notice?: string
  }>
  sprintBackfill: (payload: {
    projectPath?: string
    instructions?: string
    model?: string
    accountId?: string
    /** When true, only resolve which repository the MCP is attributed to. */
    probe?: boolean
    /** Issues, pending change requests, or both. Defaults to issues. */
    kind?: BackfillKind
    /** Overrides the forge derived from the project's git remote. */
    forge?: Forge
    /** Names the run, for plannerCancel. */
    runId?: string
  }) => Promise<{
    ok: boolean
    data?: {
      items?: BackfillRow[]
      project?: string
      projectId?: number | string | null
      url?: string
      openIssueCount?: number | null
      openMrCount?: number | null
      /** Which forge the run actually used. */
      forge?: Forge
      source?: string
      note?: string
    }
    error?: string
    /** The user stopped the run (plannerCancel): nothing was read into the sprint. */
    cancelled?: boolean
    /** The run worked, but not entirely — e.g. the forge handed back the wrong kind. */
    warning?: string
    /** Set when the run went to Claude Code instead of the model picked, and why. */
    notice?: string
    raw?: string
    costUsd: number
  }>

  // Claude permissions & hooks
  getClaudePermissions: () => Promise<ClaudePermissions>
  setClaudePermissions: (perms: ClaudePermissions) => Promise<WriteResult & { permissions?: ClaudePermissions }>
  getClaudeHooks: () => Promise<ClaudeHooks>
  setClaudeHooks: (hooks: ClaudeHooks) => Promise<WriteResult & { hooks?: ClaudeHooks }>

  // SSH
  sshList: () => Promise<SshHostPublic[]>
  sshSave: (host: SshHostInput) => Promise<SshHostsWriteResult>
  sshDelete: (id: string) => Promise<SshHostsWriteResult>
  sshCredentialsList: () => Promise<SshCredentialPublic[]>
  sshCredentialSave: (cred: SshCredentialInput) => Promise<SshCredentialsWriteResult>
  sshCredentialDelete: (id: string) => Promise<SshCredentialsWriteResult>
  sshGroupsList: () => Promise<SshGroupPublic[]>
  sshGroupSave: (group: SshGroupInput) => Promise<SshGroupsWriteResult>
  sshGroupDelete: (id: string) => Promise<SshGroupDeleteResult>
  /** `explicit`: a Test button the operator pressed, not a status dot (asks about a
   *  refused changed host key again). */
  sshTest: (id: string, explicit?: boolean) => Promise<{ ok: boolean; message: string }>
  sshTestClaude: (id: string, explicit?: boolean) => Promise<{ ok: boolean; message: string }>
  sshKeysList: () => Promise<SshKeyInfo[]>
  /** `passphrase`: encrypts the new private key; none (or empty) writes it unencrypted. */
  sshKeysGenerate: (name: string, comment?: string, passphrase?: string) => Promise<GenerateKeyResult>
  sshTrustList: () => Promise<{ ok: true; items: TrustedHostKey[] } | { ok: false; error: string }>
  sshTrustForget: (storeKey: string) => Promise<{ ok: true } | { ok: false; error: string }>
  sshSecretStorage: () => Promise<SecretStorageState>
  sshSecretFlags: (hostId: string) => Promise<HostSecretFlags | null>
  forwardStart: (hostId: string, forwardId: string) => Promise<ForwardStartResult>
  forwardStop: (hostId: string, forwardId: string) => Promise<{ ok: boolean }>
  forwardsList: () => Promise<ForwardStatus[]>
  forwardsAutoStart: (hostId: string) => Promise<{ forwardId: string; result: ForwardStartResult }[]>
  onForwardsChanged: (cb: (list: ForwardStatus[]) => void) => () => void
  vpnStatus: (gatewayId: string, vpnId?: string) => Promise<VpnStatusResult>
  vpnUp: (gatewayId: string, vpnId: string) => Promise<VpnRunResult>
  vpnDown: (gatewayId: string, vpnId: string) => Promise<VpnRunResult>
  vpnKnown: () => Promise<VpnStatusEvent[]>
  onVpnChanged: (cb: (ev: VpnStatusEvent) => void) => () => void

  // SFTP (Remote Session file browser)
  sftpConnect: (
    hostId: string,
    opts?: { vpnUp?: boolean }
  ) => Promise<{ ok: boolean; home?: string; cwd?: string; error?: string; vpnDown?: VpnDownInfo }>
  sftpList: (hostId: string, dir: string) => Promise<{ ok: boolean; entries?: RemoteEntry[]; error?: string }>
  sftpRead: (
    hostId: string,
    p: string
  ) => Promise<{ ok: boolean; content?: string; tooLarge?: boolean; binary?: boolean; error?: string }>
  sftpWrite: (hostId: string, p: string, content: string) => Promise<{ ok: boolean; error?: string }>
  sftpMkdir: (hostId: string, dir: string) => Promise<{ ok: boolean; error?: string }>
  sftpRename: (hostId: string, from: string, to: string) => Promise<{ ok: boolean; error?: string }>
  sftpDelete: (hostId: string, p: string) => Promise<{ ok: boolean; error?: string }>
  sftpDownload: (
    hostId: string,
    p: string
  ) => Promise<{ ok: boolean; savedTo?: string; canceled?: boolean; error?: string }>
  sftpUpload: (
    hostId: string,
    dir: string,
    localPaths?: string[]
  ) => Promise<{ ok: boolean; uploaded?: string[]; error?: string }>
  sftpHistory: (hostId: string) => Promise<{ ok: boolean; commands?: string[]; error?: string }>
  /** The host's docker/podman containers (Remote Session's Containers pane). */
  remoteContainers: (hostId: string) => Promise<RemoteContainerList>
  /** The host's load, memory, disks, failed units and watched services (Status pane). */
  remoteStatus: (hostId: string) => Promise<RemoteStatusResult>
  /** The server sheet's specifications: the reading main keeps ('cached', no `specs` when
   *  there is none yet), or a new one taken now ('read'). */
  remoteSpecs: (hostId: string, mode: 'cached' | 'read') => Promise<ServerSpecsResult>
  /** What the server recorded of the last two days (experimental). Reads the server each time. */
  remoteActivity: (hostId: string) => Promise<ServerActivityResult>
  /** This computer's docker (or podman) containers, for the Servers screen. */
  localContainers: () => Promise<RemoteContainerList>
  /** Start, stop or restart one container. `source` is a host id, or null
   *  for this computer; main takes the runtime and sudo from its own last listing. */
  containerAction: (source: string | null, id: string, action: ContainerAction) => Promise<ContainerActionResult>
  /** The same for a whole compose project, by its name. */
  composeAction: (source: string | null, project: string, action: ContainerAction) => Promise<ContainerActionResult>
  /** The running containers' CPU and memory, keyed by listed id. */
  containerStats: (source: string | null) => Promise<ContainerStatsResult>

  // Ops runs
  /** `onBase`: the runbook as it runs added to the base intervention. */
  opsLoadRunbook: (dir: string, opts?: { onBase?: boolean }) => Promise<OpsRunbookInfo>
  /** The runbooks folder of Settings, listed (not validated): its direct subfolders with
   *  RUNBOOK.md or policy.json, by name. No folder set = `dir: null` and no entries. */
  opsScanRunbooks: () => Promise<
    { ok: true; dir: string | null; entries: { path: string; name: string }[] } | { ok: false; error: string }
  >
  /** The runbooks shipped with Argos: the read-only despiste (`path`) and the base
   *  intervention (`intervention`). */
  opsBuiltinRunbook: () => Promise<{ path: string; intervention: string }>
  opsExplainCommand: (argv: string[]) => Promise<{ ok: true; text: string } | { ok: false; error: string }>
  /** "Add to Argos": what an ended run's own runbook adds to the base intervention, in
   *  counts; null when there is nothing to propose (built-in runbook, no call, nothing new). */
  opsBaseProposal: (
    runId: string
  ) => Promise<{ ok: true; proposal: { rules: number; scripts: number; used: number } | null } | { ok: false; error: string }>
  /** Opens the prefilled GitHub issue; `viaClipboard` when the body was too long for the link. */
  opsOpenBaseIssue: (runId: string) => Promise<{ ok: true; viaClipboard: boolean } | { ok: false; error: string }>
  /** internal: English, everything; client: the sanitised Relatório Técnico; handover: the pt-PT incident file. */
  opsReport: (
    runId: string,
    kind: OpsReportKind,
    runbookPath?: string
  ) => Promise<{ ok: true; markdown: string; warnings: string[] } | { ok: false; error: string }>
  /** Writes the report as a new file: internal in the reports folder, the handover in the
   *  interventions folder as `INC-<date>-<cliente>-<tema>[-N].md`; never overwrites. The
   *  client report is not saved from here: main leaves it when an intervention closes.
   *  `runbookPath` only supplies the host roles: nothing is written under it. */
  opsSaveReport: (
    runId: string,
    kind: Exclude<OpsReportKind, 'client'>,
    runbookPath?: string
  ) => Promise<{ ok: true; path: string } | { ok: false; error: string }>
  /** Open one of the ops folders in the file manager: reports and handovers are created when
   *  missing; the runbooks folder only opens when one is set. */
  opsOpenFolder: (which: 'reports' | 'handovers' | 'runbooks' | 'audit') => Promise<{ ok: true; path: string } | { ok: false; error: string }>
  /** `imported`: the day (or, with runId, that run's file) came from a profile archive; its
   *  chain is consistent but its origin cannot be verified. `lines` counts local lines only.
   *  `interrupted`: lines an interrupted write left, the day still ok. `manifest`: the
   *  manifest's note on an ok day, or why a day whose chain held does not check out. */
  opsVerify: (
    date: string,
    runId?: string
  ) => Promise<
    | { ok: true; lines: number; interrupted?: number[]; manifest?: OpsManifestNote; imported?: OpsImportedVerify }
    | { ok: false; brokenAt?: number; reason: string; manifest?: OpsManifestProblem; imported?: OpsImportedVerify }
  >
  opsLedgerInfo: () => Promise<{ dir: string; files: number; bytes: number }>
  onOpsEvent: (cb: (data: OpsLiveEvent) => void) => () => void
  /** Every ledger line of this chat's ops runs, in order, shaped like the live `ops:event`. */
  opsSessionEvents: (
    appSessionId: string
  ) => Promise<{ ok: true; events: OpsLiveEvent[] } | { ok: false; error: string }>
  /** An ops run needs a host's sudo password (masked prompt; never stored beyond the run). */
  onOpsSecretRequest: (cb: (data: OpsSecretRequest) => void) => () => void
  /** Answer a secret request; `value: null` declines. */
  respondOpsSecret: (payload: { requestId: string; value: string | null }) => Promise<{ ok: true }>
  onHostSecretRequest: (cb: (data: HostSecretRequest) => void) => () => void
  onHostSecretCancel: (cb: (data: { requestId: string }) => void) => () => void
  respondHostSecret: (payload: { requestId: string; value: string | null; save: boolean }) => Promise<{ ok: boolean }>
  /** The model's ask_operator: a command for the operator to run in their own session and paste back. */
  onOpsOperatorRequest: (cb: (data: OpsOperatorRequest) => void) => () => void
  /** Answer an operator request with the pasted output; `output: null` declines. */
  opsOperatorResponse: (payload: { requestId: string; output: string | null }) => Promise<{ ok: true }>
  /** Every ops prompt still pending in main, as sent on its channel; pulled on mount after a reload. */
  opsPending: () => Promise<OpsPending>
  /** The interventions main is still running; pulled on mount after a reload. Main window only. */
  opsLiveInterventions: () => Promise<OpsLiveIntervention[]>
  /**
   * Open the ops run of a terminal (one run per CLI launch; run.end when the pty exits
   * or the terminal is closed). Idempotent while that run is open: the same terminal id
   * gets the same token back. `appSessionId` of its ops:event lines and approvals is
   * the terminal id. Pass `env` and `mcpConfigPath` to terminalCreate as `ops`.
   */
  opsTerminalSession: (
    terminalId: string,
    intervention: OpsIntervention
  ) => Promise<
    | {
        ok: true
        runId: string
        env: Record<string, string>
        mcpConfigPath: string
        guarantee: 'tools-and-local-shell' | 'tools-only'
        /** The CLI's first message ("Read RUNBOOK.md … then: <task>"), one line. Pass it to
         *  the terminal as initialPrompt: a local Claude launch takes it on its command
         *  line (on the --resume step for a resumed intervention). */
        initialPrompt: string
        /** Exactly one of these is set: pass it to the terminal (ChatTerminal's
         *  resumeSessionId / pinSessionId) so the CLI runs in the session run.start logged. */
        resumeSessionId?: string
        pinSessionId?: string
      }
    | { ok: false; error: string }
  >
  /** Run summaries from the ledger (newest 30 day files), newest first, only those about `hostId` when given. */
  /** History, newest first, a page at a time: pass a page's `next` back as `cursor` (with
   *  the same `hostId`) for the runs before it; no `next` means the ledger has no older. */
  opsRuns: (opts: {
    hostId?: string
    limit?: number
    cursor?: OpsRunsCursor
  }) => Promise<{ ok: true; runs: OpsRunListItem[]; next?: OpsRunsCursor } | { ok: false; error: string }>
  /** Open a valid runbook's RUNBOOK.md or policy.json in the system's default app. */
  opsOpenRunbookFile: (dir: string, which: 'RUNBOOK.md' | 'policy.json') => Promise<{ ok: true } | { ok: false; error: string }>
  /**
   * Stop a terminal's ops run: aborts a pending approval or sudo prompt and any exec in
   * flight, revokes the relay's token and logs run.end as aborted. The CLI keeps running;
   * its ops calls are refused from then on. `ok: false` = no open ops run on that terminal.
   */
  opsStop: (terminalId: string) => Promise<{ ok: boolean }>
  opsScripts: (terminalId: string) => Promise<
    | {
        ok: true
        scripts: {
          name: string
          title: string
          class: 'read' | 'mutate'
          hosts: { id: string; name: string }[]
          maxArgs: number
          argPattern?: string
        }[]
      }
    | { ok: false; error: string }
  >
  opsScriptSource: (terminalId: string, name: string) => Promise<{ ok: true; text: string; sha256: string } | { ok: false; error: string }>
  /**
   * Point a live run at an earlier intervention in its scope: logs run.referenced and
   * returns the one line to write (with `\r`) into the terminal. Errors when the run is
   * not live, the id is not a run id, or the run never touched a host this one may reach.
   */
  opsReference: (terminalId: string, refRunId: string) => Promise<{ ok: true; line: string } | { ok: false; error: string }>
  /**
   * "Run on the server" on an ask_operator card, from the operator's click (main window
   * only): logs operator.terminal and returns the server the ask is for and the command to
   * type on the terminal's line without Enter (null: not safe to type in, the operator
   * copies it). Errors when the ask is no longer open, names no saved server of this
   * intervention, the experimental features are off, or the line could not be logged.
   */
  opsOperatorTerminal: (
    terminalId: string,
    askId: string
  ) => Promise<{ ok: true; hostId: string; prefill: string | null } | { ok: false; error: string }>
  /** Write a long prompt to userData/prompts/<sessionId>.md so a terminal can be told to read it. */
  promptFileWrite: (sessionId: string, text: string) => Promise<{ ok: true; path: string } | { ok: false; error: string }>
  sftpDisconnect: (hostId: string) => Promise<{ ok: boolean }>

  // WSL
  wslList: () => Promise<WslDistro[]>
  wslTest: (distro: string) => Promise<{ ok: boolean; message: string }>
  wslTestClaude: (distro: string) => Promise<{ ok: boolean; message: string }>
  wslHidden: () => Promise<string[]>
  wslSetHidden: (distro: string, hidden: boolean) => Promise<string[]>
  wslHistory: (distro: string) => Promise<{ ok: boolean; commands?: string[]; error?: string }>
  /** The distro's $HOME, or null when it could not be asked. */
  wslHome: (distro: string) => Promise<string | null>
  /** Drive letters mapped to a WSL distro root: `{ 'z:': 'Ubuntu' }`. */
  wslDriveMap: () => Promise<Record<string, string>>
  /**
   * Whether the CLI inside this distro can read the clipboard's image itself — which
   * decides whether a pasted picture becomes an attachment or a typed path. See
   * lib/terminal-image-paste.ts.
   */
  wslClipboardImageCapable: (distro: string) => Promise<boolean>
  /** Windows paths as the distro names them (its own `wslpath`), null per path it
   *  cannot reach; null overall when the distro could not be asked. */
  wslToLinuxPaths: (distro: string, paths: string[]) => Promise<(string | null)[] | null>

  // Project names (sidebar custom display names, keyed by projectKey())
  ccProjectNames: () => Promise<Record<string, string>>
  ccSetProjectName: (key: string, name: string) => Promise<boolean>

  // Git
  gitStatus: (cwd: string) => Promise<GitStatus>
  /** Rejects on a path that is absolute or climbs out of the repo. */
  gitFileDiff: (cwd: string, filePath: string, origPath?: string) => Promise<GitFileDiff>
  gitRepoName: (cwd: string) => Promise<RepoName>

  // File system
  readDir: (dirPath: string) => Promise<FileNode[] | { error: string }>
  openFolder: (defaultPath?: string) => Promise<string | null>
  /** What is on the clipboard: an image if there is one, else text, else the paths
   *  of files copied in Explorer (Windows only). */
  clipboardRead: () => Promise<{
    text?: string
    image?: { mediaType: string; data: string }
    files?: string[]
  }>
  /** Put text on the clipboard from the main process — see the OSC 52 handler. */
  clipboardWrite: (text: string) => Promise<void>
  /** Where a dropped file lives on disk; '' for one with no path (dragged from a page). */
  pathForFile: (file: File) => string
  /**
   * Write the clipboard's image somewhere the terminal's CLI can open, and return
   * that path. For a WSL chat the file goes into the distro's own /tmp.
   */
  clipboardImageToFile: (
    wslDistro?: string,
    remoteHostId?: string
  ) => Promise<
    | { ok: true; path: string }
    | { ok: false; error: 'no-image' | 'remote' | 'failed'; message?: string }
  >
  fsReadText: (
    filePath: string
  ) => Promise<{ ok: boolean; content?: string; tooLarge?: boolean; binary?: boolean; error?: string }>
  fsWriteFile: (filePath: string, content: string) => Promise<{ ok: boolean; error?: string }>
  fsMkdir: (dirPath: string) => Promise<{ ok: boolean; error?: string }>
  fsRename: (from: string, to: string) => Promise<{ ok: boolean; error?: string }>
  fsDelete: (targetPath: string) => Promise<{ ok: boolean; error?: string }>

  // Sessions
  listSessions: () => Promise<Session[]>
  saveSession: (session: Session) => Promise<{ success: boolean; reason?: 'invalid-id' | 'write-failed' }>
  deleteSession: (id: string) => Promise<{ success: boolean }>
  /** What the startup migration of pre-2.0 chats did (null before it ever ran), and
   *  the folder their Markdown transcripts are in. */
  sessionMigrationInfo: () => Promise<{
    state: { version: string; ranAt: number; exported: number; failed: { id: string; error: string }[] } | null
    exportsDir: string
  }>
  /** Open a pre-2.0 chat's transcript (`reveal`: show it in its folder), or with no
   *  path the exports folder itself. Only paths inside that folder. */
  openChatExport: (filePath?: string, reveal?: boolean) => Promise<{ ok: boolean; error?: string }>

  // Terminal (embedded PTY)
  terminalCreate: (id: string, opts: TerminalCreateOptions) => Promise<TerminalCreateResult>
  terminalWrite: (id: string, data: string) => void
  terminalResize: (id: string, cols: number, rows: number) => void
  terminalKill: (id: string) => Promise<{ ok: boolean }>
  /** The ptys this process holds, newest first. */
  terminalList: () => Promise<TerminalInfo[]>
  /** The ids of the ptys currently producing output. */
  terminalBusyList: () => Promise<string[]>
  /** The ids of the ptys whose CLI is waiting on the user. */
  terminalWaitingList: () => Promise<TerminalWaiting[]>
  terminalStartCli: (
    id: string,
    provider: ProviderId,
    resumeSessionId?: string,
    pinSessionId?: string
  ) => Promise<{ ok: boolean }>
  onTerminalData: (cb: (data: TerminalDataEvent) => void) => () => void
  onTerminalExit: (cb: (data: TerminalExitEvent) => void) => () => void
  onTerminalBusy: (cb: (data: TerminalBusyEvent) => void) => () => void
  onTerminalNotify: (cb: (data: TerminalNotifyEvent) => void) => () => void
  /** "Send password" in a remote chat's ssh terminal: same answers as remoteShellSendSecret. */
  terminalSendSecret: (id: string, opts?: { force?: boolean }) => Promise<RemoteShellSendSecretResult>
  /** Same shape as the Remote Session hint, for a chat's ssh terminal. */
  onTerminalSecretHint: (cb: (data: RemoteShellSecretHintEvent) => void) => () => void

  // Remote shell (Remote Session SSH terminal, over the SFTP connection)
  /** `container`: run that container's shell (`exec -it`) instead of the login shell.
   *  A null host is this computer: then `container` is required and runs on a local pty.
   *  `logs` (with `container`): run `<runtime> logs` instead.
   *  `cli` (a host's login shell only, experimental features): start that CLI in it, from
   *  the path saved on the host. */
  remoteShellCreate: (
    id: string,
    hostId: string | null,
    cols: number,
    rows: number,
    container?: RemoteContainerTarget,
    logs?: ContainerLogsOptions,
    cli?: RemoteCli
  ) => Promise<{ ok: boolean; error?: string }>
  remoteShellWrite: (id: string, data: string) => void
  remoteShellResize: (id: string, cols: number, rows: number) => void
  remoteShellKill: (id: string) => Promise<{ ok: boolean }>
  onRemoteShellData: (cb: (data: RemoteShellDataEvent) => void) => () => void
  onRemoteShellExit: (cb: (data: RemoteShellExitEvent) => void) => () => void
  /** Main types the saved secret the shell's prompt asks for; `force` only after a
   *  `no-prompt` answer for the same shell, and then without Enter. */
  remoteShellSendSecret: (id: string, opts?: { force?: boolean }) => Promise<RemoteShellSendSecretResult>
  /** Types the host's elevation command and answers its password prompt once. */
  remoteShellElevate: (id: string) => Promise<RemoteShellElevateResult>
  onRemoteShellSecretHint: (cb: (data: RemoteShellSecretHintEvent) => void) => () => void
}
