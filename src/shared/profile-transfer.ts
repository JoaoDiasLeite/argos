/**
 * The contract between the main process and the renderer for moving Argos to another
 * machine: one `.argos` file carrying the profile (preferences, accounts without their
 * logins, sprints, planner, companion todos and notes, servers, ops ledger) and the chats of the projects the user
 * picks. Secrets travel only when the user sets a passphrase.
 */

export const PROFILE_FILE_EXTENSION = 'argos'

/**
 * What a `.argos` file is for. `personal`: moving your own Argos to another machine, with
 * everything (secrets and the ops ledger only under a passphrase). `team`: handing a
 * colleague the servers you work on, with no server keys, no secrets, no logins and no ledger;
 * chats only when ticked.
 */
export type ExportMode = 'personal' | 'team'

/** What an import refused from a team file because a team file must never carry it, by kind. */
export interface TeamRefusals {
  /** Pinned server keys (the SSH trust store). */
  hostKeys: number
  /** The encrypted secrets envelope, and any password, passphrase or elevation password on a server. */
  secrets: number
  /** Shared credentials, and links from a server or a group to one. */
  credentials: number
  /** Days of the ops ledger, sealed or in the clear. */
  ledger: number
  /** CLI accounts and Argos's login state. */
  accounts: number
  /** Settings (config.json, store.json). */
  settings: number
  /** Anything else a team file does not carry: sprints, planner, companion and assistant files,
   *  files of a project that are not transcripts. */
  other: number
}

/** One project the export dialog offers, per source (a Claude or Codex account, or a WSL distro). */
export interface ExportCandidate {
  /** Stable id for the selection: `${sourceId}::${encodedDir}`. */
  key: string
  sourceId: string
  sourceLabel: string
  provider: 'claude' | 'codex'
  kind: 'local' | 'wsl'
  realPath: string
  name: string
  /** Transcripts, archived ones included. */
  sessionCount: number
  bytes: number
  lastActive: number
}

export interface ExportCandidates {
  projects: ExportCandidate[]
  /** Argos chats whose project folder is not on this machine's disk (SSH hosts). */
  remoteChatCount: number
  /** What Argos, the assistant, keeps here and may travel if the user ticks it. Absent while
   *  labs or the assistant is off: the dialog then does not offer it. */
  assistant?: { days: number; facts: number }
  /** Days of ops ledger on this machine. It travels only inside the passphrase, so the dialog
   *  says what happens to it. */
  ledgerDays: number
}

export interface ExportRequest {
  /** ExportCandidate keys. */
  projects: string[]
  includeRemoteChats: boolean
  /** Add Argos's (the assistant's) saved conversations and facts. Off unless ticked; honoured
   *  only while labs and the assistant are on. Its spend tally never travels. */
  includeAssistant?: boolean
  /** Empty or absent: secrets stay behind and servers travel without their passwords.
   *  Ignored in team mode, which carries no secrets. */
  passphrase?: string
  /** Absent: personal. */
  mode?: ExportMode
}

export interface ExportCounts {
  projects: number
  transcripts: number
  chats: number
  sprints: number
  servers: number
  secrets: boolean
  /** The ops ledger: 'sealed' travelled under the passphrase, 'left-out' stayed behind for
   *  want of one, 'none' there was none to move. */
  ledger: 'sealed' | 'left-out' | 'none'
  mode: ExportMode
}

export type ExportResult =
  | { ok: true; path: string; bytes: number; counts: ExportCounts }
  | { ok: false; canceled: true }
  | { ok: false; canceled?: false; error: string }

export interface ImportProjectPreview {
  name: string
  provider: 'claude' | 'codex'
  sourceLabel: string
  /** Path as exported. */
  fromPath: string
  /** Path after the home folder is remapped to this machine's. */
  toPath: string
  /** toPath exists on this machine. */
  exists: boolean
  /** The source (account or WSL distro) has no counterpart here; these chats are skipped. */
  unresolved: boolean
  /** The destination folder name is over 255 characters (NTFS limit); this project's transcripts will be skipped. */
  tooLong: boolean
  transcripts: number
}

/** A folder setting the file carries (where reports, handovers and runbooks are, the
 *  Obsidian vault), after the home folder is remapped. */
export interface ImportFolder {
  /** The setting, as `ops.reportsDir` or `companion.obsidianVault`. */
  key: string
  path: string
  /** A network or device path: not imported, this machine's setting stays. */
  refused: boolean
}

export interface ImportPreview {
  /** The file the user picked; passed back to profileImport. */
  path: string
  createdAt: number
  appVersion: string
  platform: string
  /** platform differs from this machine's: paths are not remapped. */
  crossPlatform: boolean
  fromHome: string
  toHome: string
  projects: ImportProjectPreview[]
  chats: number
  sprints: number
  servers: number
  accounts: string[]
  hasSecrets: boolean
  /** The file carries an ops ledger: `sealed` under the passphrase, or in the clear (a file
   *  from an older build). Absent when it carries none. */
  ledger?: { days: number; sealed: boolean }
  /** The file carries Argos's conversations (day files) and facts; absent when it does not. */
  assistant?: { days: number; facts: number }
  /** The folder settings the file carries, so the user sees where Argos will read and write. */
  folders: ImportFolder[]
  /** As the file's header says. A team file is imported under the team rules whatever it holds. */
  mode: ExportMode
  /** Team files only: what the file carries that a team file must not, and will be refused. */
  teamRefused?: TeamRefusals
}

export type ImportPreviewResult =
  | { ok: true; preview: ImportPreview }
  | { ok: false; canceled: true }
  | { ok: false; canceled?: false; error: string }

export interface ImportRequest {
  path: string
  passphrase?: string
}

export interface ImportSkip {
  /** A project folder, chat or file name. */
  name: string
  reason: string
}

/**
 * With nothing skipped the app relaunches right after replying. With skips it stays up so
 * the renderer can show them, and relaunches through profileRelaunch.
 */
export type ImportResult =
  | { ok: true; backupDir: string; skipped: ImportSkip[] }
  | { ok: false; error: 'bad-passphrase' | string }
