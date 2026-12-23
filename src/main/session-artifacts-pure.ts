/**
 * The claude.ai artifacts one session created or updated, read off its transcript.
 *
 * A transcript is data: the only link ever produced is a claude.ai artifact link
 * rebuilt from a matched id, so nothing else in a tool's output can reach the UI.
 * Fed entry by entry from the pass `listSessions` already makes.
 *
 * Pure: no `fs`, no `electron`.
 */
import type { SessionArtifact } from '../shared/ipc-contract'

export interface ArtifactCollector {
  visit(entry: unknown): void
  /** Newest first. */
  artifacts(): SessionArtifact[]
}

/** The MCP tools that write an artifact; every other one only reads. */
const MCP_WRITE = /^mcp__.*artifacts__(publish_version|publish_files|edit_version|create_from_type)$/

const LINK = /https:\/\/claude\.ai\/(?:code\/)?artifact\/([A-Za-z0-9_-]+)/

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/**
 * A field that should be a link: it has to start with one, and only the link is kept.
 * The id has to end where the match does, or the match is a cut-off piece of something
 * else.
 */
function fieldLink(v: unknown): RegExpExecArray | null {
  const m = LINK.exec(str(v))
  if (!m || m.index !== 0) return null
  const next = m.input.charAt(m[0].length)
  return next === '' || '/?#'.includes(next) ? m : null
}

function textBlocks(content: unknown): string[] {
  if (typeof content === 'string') return [content]
  if (!Array.isArray(content)) return []
  return content.flatMap((b) => (isObj(b) && b.type === 'text' ? [str(b.text)] : []))
}

function parseObj(text: string): Obj {
  try {
    const v: unknown = JSON.parse(text)
    return isObj(v) ? v : {}
  } catch {
    // Prose can follow the JSON in the same block; the link scan covers that.
    return {}
  }
}

function writesArtifact(name: string, input: Obj): boolean {
  if (name !== 'Artifact') return MCP_WRITE.test(name)
  return input.action === undefined || input.action === 'publish' || input.action === 'edit'
}

interface Row extends SessionArtifact {
  /** Every id and url the artifact has gone by, so a later call finds it by either. */
  ids: Set<string>
  urls: Set<string>
  /** The id came from the transcript itself, not from the end of a link. */
  named: boolean
}

export function createArtifactCollector(): ArtifactCollector {
  // tool_use id → the title it was called with, until its result arrives.
  const pending = new Map<string, string>()
  let rows: Row[] = []

  function record(block: Obj, entry: Obj, inputTitle: string): void {
    const meta = isObj(entry.toolUseResult) ? entry.toolUseResult : {}
    const texts = textBlocks(block.content)
    const json = parseObj(texts[0] ?? '')
    // The JSON's url before any scan: a create_from_type result also links its type.
    const link =
      fieldLink(meta.url) ?? fieldLink(json.url) ?? texts.map((t) => LINK.exec(t)).find(Boolean)
    if (!link) return

    const [url, segment] = link
    const namedId = str(meta.artifact_id) || str(json.slug)
    const id = namedId || segment
    const same = rows
      .filter((r) => r.ids.has(id) || r.ids.has(segment) || r.urls.has(url))
      .sort((a, b) => b.updatedAt - a.updatedAt)
    const named = same.find((r) => r.named)

    const row: Row = {
      id: namedId || named?.id || same[0]?.id || id,
      title:
        str(meta.title) ||
        str(json.title) ||
        inputTitle ||
        (same.find((r) => r.title)?.title ?? ''),
      url,
      updatedAt: Math.max(Date.parse(str(entry.timestamp)) || 0, ...same.map((r) => r.updatedAt)),
      // The link's end stays an alias: a later call may name the artifact by nothing else.
      ids: new Set([id, segment, ...same.flatMap((r) => [...r.ids])]),
      urls: new Set([url, ...same.flatMap((r) => [...r.urls])]),
      named: Boolean(namedId || named)
    }
    rows = [...rows.filter((r) => !same.includes(r)), row]
  }

  return {
    visit(entry) {
      if (!isObj(entry) || !isObj(entry.message)) return
      const { content } = entry.message
      if (!Array.isArray(content)) return
      for (const block of content) {
        if (!isObj(block)) continue
        if (entry.type === 'assistant' && block.type === 'tool_use') {
          const input = isObj(block.input) ? block.input : {}
          if (writesArtifact(str(block.name), input)) pending.set(str(block.id), str(input.title))
        } else if (entry.type === 'user' && block.type === 'tool_result') {
          const callId = str(block.tool_use_id)
          const title = pending.get(callId)
          if (title === undefined) continue
          pending.delete(callId)
          if (block.is_error !== true) record(block, entry, title)
        }
      }
    },
    artifacts: () =>
      rows
        .map(({ id, title, url, updatedAt }) => ({ id, title, url, updatedAt }))
        .sort((a, b) => b.updatedAt - a.updatedAt)
  }
}
