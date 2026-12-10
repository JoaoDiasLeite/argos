/**
 * The app's own chat records (userData/sessions): their folder, the pre-2.0 migration that
 * session:list waits on, a chat's name for the companion's bubble, and the handlers that
 * list, save and delete them. The folders are functions, so nothing reads userData when
 * this module loads.
 */
import { app, ipcMain, shell } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { readJsonFile } from './json-file'
import { refreshJumpList } from './jumplist'
import { getSessionMigration, setSessionMigration } from './store'
import { migrateLegacySessions, type MigrationState } from './session-migrate'
import { t } from './i18n'

export function sessionsDir(): string {
  return path.join(app.getPath('userData'), 'sessions')
}
// Where the pre-2.0 migration puts each SDK chat's transcript, and its original JSON.
function chatExportsDir(): string {
  return path.join(app.getPath('userData'), 'exports', 'chats')
}
function sessionsBackupDir(): string {
  return path.join(app.getPath('userData'), 'sessions-pre-2.0')
}

export function ensureDirs(): void {
  if (!fs.existsSync(sessionsDir())) fs.mkdirSync(sessionsDir(), { recursive: true })
}

/**
 * The pre-2.0 chat migration (plan §3): started once at startup, right after ensureDirs.
 * session:list waits on it, so the renderer never sees a session in the old shape.
 * Never rejects: a file that fails is left as it was and retried next launch.
 */
let sessionsMigrated: Promise<void> = Promise.resolve()

export function startSessionMigration(): void {
  sessionsMigrated = migrateLegacySessions({
    sessionsDir: sessionsDir(),
    backupDir: sessionsBackupDir(),
    exportsDir: chatExportsDir(),
    writeState: (state) => setSessionMigration(state)
  })
    .then((r) => {
      if (r.exported || r.upgraded || r.failed.length) {
        console.log(`[sessions] pre-2.0 migration: ${r.exported} exported, ${r.upgraded} upgraded, ${r.failed.length} failed`)
      }
    })
    .catch((e) => console.warn('[sessions] pre-2.0 migration failed:', e))
}

/** A chat's name from its session file, for the bubble's title. */
export function chatName(sessionId: string): string {
  try {
    const s = readJsonFile<{ name?: unknown }>(path.join(sessionsDir(), `${sessionId}.json`))
    if (typeof s.name === 'string' && s.name.trim()) return s.name.trim()
  } catch {
    /* no file yet: the chat was never saved */
  }
  return t('main.companion.terminal.untitled')
}

/** Registers the handlers; called once, from index.ts as it loads. */
export function registerSessionsIpc(): void {
  // ─── Sessions ─────────────────────────────────────────────────────────────────

  ipcMain.handle('session:list', async () => {
    await sessionsMigrated
    try {
      return fs
        .readdirSync(sessionsDir())
        .filter((f) => f.endsWith('.json'))
        .flatMap((f) => {
          try { return [readJsonFile<any>(path.join(sessionsDir(), f))] }
          catch { console.warn(`[sessions] Could not read ${f}`); return [] }
        })
        .sort((a, b) => b.updatedAt - a.updatedAt)
    } catch {
      return []
    }
  })

  ipcMain.handle('session:save', (_, session: unknown) => {
    const s = session as { id?: unknown } | null
    if (!s || typeof s.id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(s.id) || s.id.length === 0 || s.id.length > 128) {
      return { success: false, reason: 'invalid-id' }
    }
    const filename = path.join(sessionsDir(), `${s.id}.json`)
    // A full disk or a locked file is an answer, not a rejection: most callers do not wait for
    // it, and the periodic save shows it.
    try {
      fs.writeFileSync(`${filename}.tmp`, JSON.stringify(session, null, 2))
      fs.renameSync(`${filename}.tmp`, filename)
    } catch {
      return { success: false, reason: 'write-failed' }
    }
    // Keep the "Recent projects" Jump List current. Debounced inside refreshJumpList,
    // so a burst of saves only rebuilds once.
    if (process.platform !== 'darwin') refreshJumpList()
    return { success: true }
  })

  // The pre-2.0 migration's record and where its transcripts are (Settings → General).
  ipcMain.handle('sessions:migration-info', async () => {
    await sessionsMigrated
    return { state: getSessionMigration<MigrationState>(), exportsDir: chatExportsDir() }
  })

  /**
   * Open a migrated chat's transcript, show it in its folder, or (no path) open the
   * folder itself. Only inside the exports folder: this is not a general file opener.
   */
  ipcMain.handle('sessions:open-export', async (_, filePath?: string, reveal?: boolean) => {
    const target = typeof filePath === 'string' && filePath ? path.resolve(filePath) : chatExportsDir()
    const rel = path.relative(chatExportsDir(), target)
    if (rel.startsWith('..') || path.isAbsolute(rel)) return { ok: false, error: t('main.ipc.exports.notChatExport') }
    if (!fs.existsSync(target)) return { ok: false, error: t('main.ipc.exports.fileGone') }
    if (reveal) {
      shell.showItemInFolder(target)
      return { ok: true }
    }
    const error = await shell.openPath(target)
    return error ? { ok: false, error } : { ok: true }
  })

  ipcMain.handle('session:delete', (_, sessionId: string) => {
    if (typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(sessionId) || sessionId.length === 0 || sessionId.length > 128) {
      return { success: false, reason: 'invalid-id' }
    }
    const filePath = path.join(sessionsDir(), `${sessionId}.json`)
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath)
    return { success: true }
  })
}
