/** Gathers what goes with a problem report (problem-report-pure.ts) and opens the issue. */
import { app, shell } from 'electron'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { appLogPath } from './app-log'
import { updaterLogPath } from './updater-log'
import { localCliVersions } from './cli-updates'
import { writeClipboardText } from './clipboard-read'
import { readJsonFile } from './json-file'
import { listHosts } from './ssh'
import { getProjectNames } from './store'
import { t } from './i18n'
import { cleanReport, issueUrlLimit, lastError, reportDetails, reportIssue, type PrivateWords } from './problem-report-pure'

const TAIL_BYTES = 128 * 1024
const CLI_NAMES = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', gemini: 'Gemini CLI' } as const

/** The end of a log, or nothing when it is not there. */
function tail(file: string): string {
  try {
    const fd = fs.openSync(file, 'r')
    try {
      const size = fs.fstatSync(fd).size
      const buf = Buffer.alloc(Math.min(size, TAIL_BYTES))
      fs.readSync(fd, buf, 0, buf.length, size - buf.length)
      return buf.toString('utf8')
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return ''
  }
}

function chatFolders(): string[] {
  const dir = path.join(app.getPath('userData'), 'sessions')
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .flatMap((f) => {
        try {
          const folder = readJsonFile<{ projectPath?: unknown }>(path.join(dir, f)).projectPath
          return typeof folder === 'string' ? [folder] : []
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
}

function privateWords(): PrivateWords {
  let user = ''
  try {
    user = os.userInfo().username
  } catch {
    /* no account entry for this uid */
  }
  return {
    home: os.homedir(),
    folders: chatFolders(),
    names: [user, os.hostname(), ...Object.values(getProjectNames()), ...listHosts().flatMap((h) => [h.name, h.host])]
  }
}

/** The text the user is shown, and may change, before anything leaves. */
export async function problemDetails(): Promise<string> {
  const errors = [appLogPath(), updaterLogPath()].flatMap((f) => lastError(tail(f), Date.now()) ?? [])
  // Only when there is something to clean: it reads every chat's file.
  const known = errors.length ? privateWords() : null
  return reportDetails({
    version: app.getVersion(),
    dev: !app.isPackaged,
    os: `${os.version()} (${os.release()})`,
    arch: process.arch,
    electron: process.versions.electron,
    clis: (await localCliVersions()).map((c) => ({ name: CLI_NAMES[c.cli], version: c.version })),
    errors: known ? errors.map((e) => cleanReport(e, known)) : []
  })
}

/** Opens the prefilled issue in the browser; the link is built here, never by the renderer. */
export async function openProblemIssue(what: unknown, details: unknown): Promise<{ ok: boolean; copied?: boolean; error?: string }> {
  if (typeof what !== 'string' || !what.trim() || typeof details !== 'string') return { ok: false, error: t('main.report.empty') }
  const { url, copy } = reportIssue(what, details, issueUrlLimit(process.platform))
  // The issue tells them to paste it, so without the copy there is no point in opening it.
  if (copy !== null && !(await writeClipboardText(copy))) return { ok: false, error: t('main.report.copyFailed') }
  try {
    await shell.openExternal(url)
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
  return { ok: true, copied: copy !== null }
}
