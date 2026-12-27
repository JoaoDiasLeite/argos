import * as fs from 'fs'
import * as path from 'path'
import * as readline from 'readline'
import { createZstdDecompress } from 'zlib'
import { getSources } from './claude-data'
import { codexReader, countOnce, mayMatter, type CodexSession } from './codex-cost-pure'
import { getCatalog } from './config'
import { priceTokens } from './list-prices-pure'
import { InFlight } from './usage-pure'
import type { ToolUsageEntry } from '../shared/ipc-contract'

// What the Codex sessions kept on this machine used, by project and model: every account's
// home and the ones inside WSL, archived sessions included. Codex compresses older sessions
// in place (.jsonl.zst), so those are read too. What a line means is codex-cost-pure.ts.

export interface CodexSessionsUsage {
  entries: ToolUsageEntry[]
  /** Sessions that could not be read. */
  unread: number
}

const ROLLOUT = /^rollout-.*\.jsonl(\.zst)?$/

/** A session is read again only when its file changed. */
const read = new Map<string, { stamp: string; session: CodexSession }>()
const sweep = new InFlight<CodexSessionsUsage>()

async function rolloutsUnder(dir: string, depth = 0): Promise<string[]> {
  let entries: fs.Dirent[]
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true })
  } catch {
    return [] // no such folder in this home
  }
  const out: string[] = []
  for (const e of entries) {
    const full = path.join(dir, e.name)
    // sessions/<year>/<month>/<day>; the archive is flat.
    if (e.isDirectory()) {
      if (depth < 3) out.push(...(await rolloutsUnder(full, depth + 1)))
    } else if (ROLLOUT.test(e.name)) out.push(full)
  }
  return out
}

async function readSession(file: string): Promise<CodexSession> {
  const raw = fs.createReadStream(file)
  const input = file.endsWith('.zst') ? raw.pipe(createZstdDecompress()) : raw
  // pipe() does not pass errors on; without this a read that fails would never end.
  if (input !== raw) raw.on('error', (err) => input.destroy(err))
  const reader = codexReader()
  try {
    for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
      if (!mayMatter(line)) continue
      try {
        reader.add(JSON.parse(line))
      } catch {
        // The last line of a session being written.
      }
    }
    if (input.errored) throw input.errored
    return reader.session()
  } finally {
    raw.destroy()
    input.destroy()
  }
}

async function compute(): Promise<CodexSessionsUsage> {
  const files = new Map<string, string>()
  for (const src of await getSources()) {
    if (src.provider !== 'codex' || !src.codex) continue
    for (const dir of ['sessions', 'archived_sessions']) {
      for (const f of await rolloutsUnder(path.join(src.codex.home, dir))) {
        // While one is being compressed, both files are there.
        const name = path.basename(f).replace(/\.zst$/, '')
        if (!files.has(name) || !f.endsWith('.zst')) files.set(name, f)
      }
    }
  }
  const sessions: CodexSession[] = []
  let unread = 0
  // The name starts with the date, so a parent comes before its forks.
  for (const name of [...files.keys()].sort()) {
    const file = files.get(name)!
    try {
      const st = await fs.promises.stat(file)
      const stamp = `${st.mtimeMs}:${st.size}`
      let held = read.get(file)
      if (!held || held.stamp !== stamp) {
        held = { stamp, session: await readSession(file) }
        read.set(file, held)
      }
      sessions.push(held.session)
    } catch {
      unread++
    }
  }

  const catalog = getCatalog()
  const agg = new Map<string, ToolUsageEntry>()
  for (const { project, steps } of countOnce(sessions)) {
    for (const { key: _, writeTokens, ...s } of steps) {
      const costUsd = priceTokens({ ...s, writeTokens }, catalog)
      const cacheTokens = s.cacheTokens + writeTokens
      const key = JSON.stringify([s.day, s.model, project])
      const e = agg.get(key)
      if (!e) {
        agg.set(key, { ...s, cacheTokens, project, costUsd })
        continue
      }
      e.inputTokens += s.inputTokens
      e.outputTokens += s.outputTokens
      e.cacheTokens += cacheTokens
      // Same model, so both have a price or neither has.
      if (e.costUsd !== null && costUsd !== null) e.costUsd += costUsd
    }
  }
  return { entries: [...agg.values()], unread }
}

export function getCodexSessionsUsage(): Promise<CodexSessionsUsage> {
  return sweep.run(compute)
}
