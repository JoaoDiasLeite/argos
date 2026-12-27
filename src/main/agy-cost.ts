import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { DatabaseSync } from 'node:sqlite'
import { getCatalog } from './config'
import { agyConversation, type AgyConversation } from './agy-cost-pure'
import { priceTokens } from './list-prices-pure'
import { InFlight } from './usage-pure'
import type { ToolUsageEntry, ToolUsageReport } from '../shared/ipc-contract'

// What Antigravity's own conversations on this machine used, priced from the catalogue. The
// desktop app and the `agy` CLI each keep a folder of them, one database per conversation.
// They are opened read-only; reading what is in them is agy-cost-pure.ts.

const HOMES = ['antigravity', 'antigravity-cli']

/** A conversation is read again only when its files changed. */
const read = new Map<string, { stamp: string; conversation: AgyConversation | null }>()
const sweep = new InFlight<ToolUsageReport>()

async function databases(): Promise<string[]> {
  const out: string[] = []
  for (const home of HOMES) {
    const dir = path.join(os.homedir(), '.gemini', home, 'conversations')
    try {
      for (const f of await fs.promises.readdir(dir)) if (f.endsWith('.db')) out.push(path.join(dir, f))
    } catch {
      // That one was never used here.
    }
  }
  return out
}

/** Changes with the database or with what is still in its write-ahead log. */
async function stampOf(file: string): Promise<string> {
  const parts = await Promise.all(
    [file, `${file}-wal`].map((f) => fs.promises.stat(f).then((s) => `${s.mtimeMs}:${s.size}`, () => ''))
  )
  return parts.join('|')
}

function readConversation(file: string): AgyConversation | null {
  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(file, { readOnly: true })
    const blobs = (sql: string): Uint8Array[] =>
      db!.prepare(sql).all().flatMap((r) => Object.values(r).filter((v) => v instanceof Uint8Array))
    return agyConversation({
      responses: blobs('SELECT data FROM gen_metadata ORDER BY idx'),
      steps: blobs('SELECT metadata FROM steps'),
      meta: blobs('SELECT data FROM trajectory_metadata_blob LIMIT 1')[0] ?? null
    })
  } catch {
    return null // locked, damaged, or laid out differently by a newer agy
  } finally {
    db?.close()
  }
}

async function compute(): Promise<ToolUsageReport> {
  const files = await databases()
  const byId = new Map<string, AgyConversation>()
  let unread = 0
  for (const file of files) {
    const stamp = await stampOf(file)
    let held = read.get(file)
    if (!held || held.stamp !== stamp) {
      held = { stamp, conversation: readConversation(file) }
      // One that failed is tried again next time: it may only have been locked.
      if (held.conversation) read.set(file, held)
      else read.delete(file)
      // Each read blocks; let the app breathe between two.
      await new Promise((r) => setImmediate(r))
    }
    if (held.conversation) byId.set(path.basename(file, '.db'), held.conversation)
    else unread++
  }

  const catalog = getCatalog()
  const agg = new Map<string, ToolUsageEntry>()
  for (const c of byId.values()) {
    const project = c.project ?? (c.parent ? byId.get(c.parent)?.project : null) ?? null
    for (const r of c.responses) {
      const costUsd = priceTokens(r, catalog)
      const key = JSON.stringify([r.day, r.model, project])
      const e = agg.get(key)
      if (!e) {
        agg.set(key, { ...r, project, costUsd })
        continue
      }
      e.inputTokens += r.inputTokens
      e.outputTokens += r.outputTokens
      e.cacheTokens += r.cacheTokens
      // Same model, so both have a price or neither has.
      if (e.costUsd !== null && costUsd !== null) e.costUsd += costUsd
    }
  }
  return {
    provider: 'gemini',
    state: files.length > 0 && unread === files.length ? 'failed' : 'ok',
    entries: [...agg.values()],
    unread,
    readAt: Date.now()
  }
}

/** Always current: only conversations that changed are read, so there is nothing to force. */
export function getAgyCost(): Promise<ToolUsageReport> {
  return sweep.run(compute)
}
