import type { LinkableThread } from './codex-thread-link-pure'

/**
 * Antigravity's conversations, put in the shape codex-thread-link-pure.ts matches chats
 * against. Like Codex, `agy` takes no id for a new conversation, so a chat learns which
 * one it started after the fact, by folder and time; the claim itself is
 * `pickThreadsForChats`, unchanged.
 *
 * No one file says "this conversation, in this folder, since then" (measured on agy
 * 1.5.23), so it is put together from three:
 *
 * - `history.jsonl`, one line per prompt typed in the TUI: `workspace` (the folder agy was
 *   started in), `timestamp` (ms) and `display` (the prompt). A conversation's FIRST
 *   prompt is written before the conversation has an id, so that line carries none; every
 *   later prompt carries `conversationId`. A prompt given on the command line (`-i`) is
 *   not written at all.
 * - `brain/<id>/…/transcript.jsonl`, whose first line has `created_at` in whole seconds:
 *   when the conversation began, with no folder.
 * - `agy conversations list`, a table for people: the title agy gave the conversation.
 *
 * So a conversation's folder is the workspace of a line that names it, or failing that of
 * the id-less line written in the second its transcript began. One with neither (started
 * with `-i` and not typed into since) has no folder and is left out: it is claimed once
 * its second prompt is typed.
 */

/** One line of `history.jsonl`, as far as this module reads it. */
export interface AgyHistoryLine {
  workspace: string
  /** Milliseconds. */
  timestamp: number
  conversationId?: string
  display?: string
}

/** When a conversation's transcript began. */
export interface AgyTranscriptStart {
  id: string
  /** Milliseconds, though the file only says whole seconds. */
  createdAtMs: number
}

/**
 * How far an id-less history line may sit from a transcript's first second and still be
 * its first prompt. The transcript rounds down to the second and is written a moment
 * after the line, so the two are within a second or so; two seconds allows for a slow
 * disk and no more, as a wider window would hand a conversation the folder of whatever
 * was typed just before it.
 */
export const FIRST_PROMPT_SLACK_MS = 2_000

/** A usable `history.jsonl` line, or null. */
export function agyHistoryLine(obj: unknown): AgyHistoryLine | null {
  if (typeof obj !== 'object' || obj === null) return null
  const o = obj as Record<string, unknown>
  if (typeof o.workspace !== 'string' || !o.workspace) return null
  if (typeof o.timestamp !== 'number' || !Number.isFinite(o.timestamp)) return null
  return {
    workspace: o.workspace,
    timestamp: o.timestamp,
    ...(typeof o.conversationId === 'string' && o.conversationId ? { conversationId: o.conversationId } : {}),
    ...(typeof o.display === 'string' ? { display: o.display } : {})
  }
}

/** When a transcript's first line says it began, in ms, or null. */
export function agyTranscriptStartMs(firstLine: unknown): number | null {
  if (typeof firstLine !== 'object' || firstLine === null) return null
  const at = (firstLine as Record<string, unknown>).created_at
  if (typeof at !== 'string') return null
  const ms = Date.parse(at)
  return Number.isFinite(ms) ? ms : null
}

/**
 * The titles in `agy conversations list`, by conversation id. The table is:
 *
 *   ID                                    SIZE      MODIFIED          STATUS  TITLE
 *   18cce8d0-5d85-434f-9c35-545b02edda1b  3.0 MB    2026-12-02 23:16  idle    Some Title
 *
 * A row that does not read that way is skipped, and "(untitled)" is no title. It is a
 * table meant for people and may change: a chat then takes its name from its first
 * prompt instead (titleForThread's fallback), so nothing here is load-bearing.
 */
export function parseAgyConversationTitles(table: string): Record<string, string> {
  const out: Record<string, string> = {}
  const row = /^\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s+\S+\s+\S+\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+\S+\s+(.+?)\s*$/i
  for (const line of table.split(/\r?\n/)) {
    const m = row.exec(line)
    if (!m) continue
    const title = m[2]
    if (title && title !== '(untitled)') out[m[1]] = title
  }
  return out
}

/**
 * Every conversation that can be placed in a folder, as a thread to match chats against.
 * `createdAt` is in seconds, as LinkableThread has it, and is the earliest the
 * conversation is known to have existed.
 */
export function agyThreads(
  history: readonly AgyHistoryLine[],
  starts: readonly AgyTranscriptStart[],
  titles: Readonly<Record<string, string>> = {}
): LinkableThread[] {
  // What the lines that name a conversation say about it.
  const named = new Map<string, { cwd: string; firstMs: number; preview: string }>()
  for (const line of history) {
    if (!line.conversationId) continue
    const seen = named.get(line.conversationId)
    if (!seen) named.set(line.conversationId, { cwd: line.workspace, firstMs: line.timestamp, preview: line.display ?? '' })
    else if (line.timestamp < seen.firstMs) {
      seen.firstMs = line.timestamp
      seen.preview = line.display ?? seen.preview
    }
  }

  // First prompts: the id-less lines, each given to at most one transcript, the nearest.
  const firstPrompts = history.filter((l) => !l.conversationId)
  const used = new Set<AgyHistoryLine>()
  const firstPromptFor = (startMs: number): AgyHistoryLine | null => {
    let best: AgyHistoryLine | null = null
    for (const line of firstPrompts) {
      if (used.has(line)) continue
      const gap = Math.abs(line.timestamp - startMs)
      if (gap > FIRST_PROMPT_SLACK_MS) continue
      if (!best || gap < Math.abs(best.timestamp - startMs)) best = line
    }
    if (best) used.add(best)
    return best
  }

  const threads: LinkableThread[] = []
  const placed = new Set<string>()
  for (const start of [...starts].sort((a, b) => a.createdAtMs - b.createdAtMs)) {
    const later = named.get(start.id)
    const first = firstPromptFor(start.createdAtMs)
    // A line that names the conversation is the better witness of its folder.
    const cwd = later?.cwd ?? first?.workspace
    if (!cwd) continue
    placed.add(start.id)
    threads.push({
      id: start.id,
      cwd,
      preview: first?.display ?? later?.preview ?? '',
      createdAt: Math.min(start.createdAtMs, later?.firstMs ?? Infinity) / 1000,
      ...(titles[start.id] ? { name: titles[start.id] } : {})
    })
  }
  // Named in the history with no transcript read for it (the brain folder was cleaned, or
  // not looked at): still a conversation in a folder, from its first named prompt on.
  for (const [id, seen] of named) {
    if (placed.has(id)) continue
    threads.push({
      id,
      cwd: seen.cwd,
      preview: seen.preview,
      createdAt: seen.firstMs / 1000,
      ...(titles[id] ? { name: titles[id] } : {})
    })
  }
  return threads
}
