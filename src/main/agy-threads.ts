import { execFile } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { iterJsonl, tailJsonlEntries } from './jsonl'
import { forSpawn, resolveAgy } from './providers/cli-resolve'
import {
  agyHistoryLine,
  agyThreads,
  agyTranscriptStartMs,
  parseAgyConversationTitles,
  type AgyHistoryLine,
  type AgyTranscriptStart
} from './agy-thread-link-pure'
import type { LinkableThread } from './codex-thread-link-pure'

// Antigravity's conversations on this machine, for matching chats to them: the `agy`
// analog of codex-threads.ts. Where each fact comes from, and why three sources are
// needed, is in agy-thread-link-pure.ts. Every failure here is an empty list: a chat that
// cannot be placed keeps the name it has.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TITLES_TIMEOUT_MS = 10_000
// A conversation older than every chat asking cannot be theirs; a little room is left
// for a brain folder whose own time lags the conversation's first second.
const BRAIN_SLACK_MS = 60_000

function agyHome(): string {
  return path.join(os.homedir(), '.gemini', 'antigravity-cli')
}

/** The recent prompts. The tail is enough: a chat is matched to a conversation started
 *  after its own terminal, so only lines from this session's lifetime matter. */
async function readHistory(): Promise<AgyHistoryLine[]> {
  try {
    const entries = await tailJsonlEntries(path.join(agyHome(), 'history.jsonl'))
    return entries.map(agyHistoryLine).filter((l): l is AgyHistoryLine => l !== null)
  } catch {
    return []
  }
}

/** The first line of one conversation's transcript, read and no further. */
async function transcriptStart(id: string): Promise<AgyTranscriptStart | null> {
  const file = path.join(agyHome(), 'brain', id, '.system_generated', 'logs', 'transcript.jsonl')
  try {
    for await (const first of iterJsonl(file)) {
      const createdAtMs = agyTranscriptStartMs(first)
      return createdAtMs === null ? null : { id, createdAtMs }
    }
  } catch {
    // No transcript yet, or not readable: this conversation is placed by its history lines.
  }
  return null
}

/** Transcript starts of the conversations touched since `sinceMs`. */
async function readStarts(sinceMs: number): Promise<AgyTranscriptStart[]> {
  const brain = path.join(agyHome(), 'brain')
  let names: string[]
  try {
    names = await fs.promises.readdir(brain)
  } catch {
    return []
  }
  const recent: string[] = []
  for (const name of names) {
    if (!UUID.test(name)) continue
    try {
      const st = await fs.promises.stat(path.join(brain, name))
      if (st.isDirectory() && st.mtimeMs >= sinceMs - BRAIN_SLACK_MS) recent.push(name)
    } catch {
      // Removed between the listing and the stat.
    }
  }
  const starts = await Promise.all(recent.map(transcriptStart))
  return starts.filter((s): s is AgyTranscriptStart => s !== null)
}

/** The titles agy gave its conversations. Best effort: {} when it cannot be asked. */
function readTitles(): Promise<Record<string, string>> {
  const { command, prefixArgs } = forSpawn(resolveAgy())
  return new Promise((resolve) => {
    try {
      execFile(
        command,
        [...prefixArgs, 'conversations', 'list', '--sort', 'age', '--limit', '0'],
        { timeout: TITLES_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout) => resolve(err || typeof stdout !== 'string' ? {} : parseAgyConversationTitles(stdout))
      )
    } catch {
      resolve({})
    }
  })
}

/**
 * Antigravity's conversations that can be placed in a folder, for chats whose terminals
 * came up no earlier than `sinceMs`.
 */
export async function listAgyThreads(sinceMs: number): Promise<LinkableThread[]> {
  const [history, starts] = await Promise.all([readHistory(), readStarts(sinceMs)])
  const threads = agyThreads(history, starts)
  if (!threads.length) return []
  // Asked only once there is something to name: it starts a process.
  const titles = await readTitles()
  return threads.map((t) => (titles[t.id] ? { ...t, name: titles[t.id] } : t))
}
