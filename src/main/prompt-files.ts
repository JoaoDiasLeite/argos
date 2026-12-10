import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { isPromptFileName, stalePromptFiles } from './prompt-files-pure'

/** userData/prompts: one file per chat session, overwritten on each use (prompts:write). */
export function promptsDir(): string {
  return path.join(app.getPath('userData'), 'prompts')
}

async function removeAll(dir: string, names: string[]): Promise<void> {
  await Promise.all(names.map((n) => fs.promises.rm(path.join(dir, n), { force: true }).catch(() => undefined)))
}

/** Writes a session's prompt file and removes the ones no chat needs any more. */
export async function writePromptFile(sessionId: string, text: string): Promise<string> {
  const dir = promptsDir()
  await fs.promises.mkdir(dir, { recursive: true })
  const file = path.join(dir, `${sessionId}.md`)
  await fs.promises.writeFile(file, text, 'utf8')
  try {
    const now = Date.now()
    const entries = await Promise.all(
      (await fs.promises.readdir(dir)).map(async (name) => ({ name, mtimeMs: (await fs.promises.stat(path.join(dir, name)).catch(() => null))?.mtimeMs ?? now }))
    )
    await removeAll(dir, stalePromptFiles(entries, now))
  } catch {
    // The sweep is housekeeping: the file just written is what the caller needs.
  }
  return file
}

/** At startup: every prompt file goes, the CLIs told to read them ended with the last session. */
export async function clearPromptFiles(): Promise<void> {
  const dir = promptsDir()
  try {
    await removeAll(dir, (await fs.promises.readdir(dir)).filter(isPromptFileName))
  } catch {
    // No folder yet.
  }
}
