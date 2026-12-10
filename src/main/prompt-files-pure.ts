/**
 * The long prompts a chat is told to read from a file (userData/prompts/<session>.md: the
 * standup's board and history). A CLI reads one soon after it is written, maybe after the
 * turn it is busy with, so a file is kept for a day and then removed; each startup removes
 * them all, since the CLIs that were told to read them went with the last session.
 */

/** How long a prompt file is kept after it was last written. */
export const PROMPT_FILE_TTL_MS = 24 * 60 * 60 * 1000

/** The prompt files among a folder's entries: what prompts:write names them. */
export function isPromptFileName(name: string): boolean {
  return /^[A-Za-z0-9_-]{1,128}\.md$/.test(name)
}

/** Which of the folder's files to remove now: prompt files last written more than the TTL ago. */
export function stalePromptFiles(entries: readonly { name: string; mtimeMs: number }[], now: number, ttlMs = PROMPT_FILE_TTL_MS): string[] {
  return entries.filter((e) => isPromptFileName(e.name) && now - e.mtimeMs > ttlMs).map((e) => e.name)
}
