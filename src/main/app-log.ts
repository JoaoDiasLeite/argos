import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { formatLogLine, LogLevel } from './updater-log-pure'

// The same rotation as updater.log: past this the file becomes main.old.log and a fresh one
// starts. Only errors main did not expect land here, so 1 MB is a long history.
const MAX_BYTES = 1024 * 1024

/** <userData>/logs/main.log, read when it is written: dev moves userData aside at startup. */
export function appLogPath(): string {
  return path.join(app.getPath('userData'), 'logs', 'main.log')
}

/**
 * One line in main.log, and on the console as before. A packaged app has no console anyone
 * sees, so an error that escaped every handler otherwise left no trace at all. Never throws:
 * logging must not be the next failure.
 */
export function appLog(level: LogLevel, ...args: unknown[]): void {
  try {
    // stderr only: in the ops relay stdout is the MCP stream.
    if (level === 'error') console.error(...args)
    else console.warn(...args)
  } catch {
    /* a closed stderr */
  }
  appLogToFile(level, ...args)
}

/**
 * The file only. What the process-wide error handlers use: a write to a closed console fails
 * later, as an error of its own, and would come straight back to them.
 */
export function appLogToFile(level: LogLevel, ...args: unknown[]): void {
  try {
    const file = appLogPath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    try {
      if (fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, file.replace(/\.log$/, '.old.log'))
    } catch {
      /* no file yet — nothing to rotate */
    }
    fs.appendFileSync(file, formatLogLine(level, args, new Date()))
  } catch {
    /* nowhere to write it */
  }
}
