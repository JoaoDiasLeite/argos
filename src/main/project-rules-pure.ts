/**
 * Reads and edits the permission rules in the text of a project's settings.json or
 * settings.local.json. One rule at a time, on the text as it is now: Claude Code adds rules
 * to the same file when the user answers "always allow", and one of them may be in git, so
 * everything else in it, its indentation included, stays as it was.
 */
import type { ProjectRule, RuleKind } from '../shared/project-rules'

const KINDS: RuleKind[] = ['allow', 'deny', 'ask']

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The file's object, its permissions and their lists. Throws when any is not what it should be. */
function parse(text: string): { all: Json; permissions: Json; lists: Record<RuleKind, unknown[]> } {
  const clean = text.replace(/^\uFEFF/, '')
  const all: unknown = clean.trim() ? JSON.parse(clean) : {}
  if (!isObject(all)) throw new Error('settings: not an object')
  const permissions = all.permissions ?? {}
  if (!isObject(permissions)) throw new Error('permissions: not an object')
  const list = (kind: RuleKind): unknown[] => {
    const v = permissions[kind] ?? []
    if (!Array.isArray(v)) throw new Error(`permissions.${kind}: not a list`)
    return v
  }
  return { all, permissions, lists: { allow: list('allow'), deny: list('deny'), ask: list('ask') } }
}

export function readRules(text: string, shared: boolean): ProjectRule[] {
  const { lists } = parse(text)
  return KINDS.flatMap((kind) =>
    [...new Set(lists[kind])].filter((r): r is string => typeof r === 'string' && r.trim() !== '').map((r) => ({ kind, text: r, shared }))
  )
}

/** The same file with the rule in it (`on`) or out of it; the text itself when nothing changes. */
export function changeRule(text: string, kind: RuleKind, rule: string, on: boolean): string {
  const { all, permissions, lists } = parse(text)
  const had = lists[kind]
  if (had.includes(rule) === on) return text
  const next = { ...all, permissions: { ...permissions, [kind]: on ? [...had, rule] : had.filter((r) => r !== rule) } }
  const indent = /^\uFEFF?\s*\{\r?\n([ \t]+)"/.exec(text)?.[1] ?? '  '
  const out = JSON.stringify(next, null, indent) + (text.trim() === '' || /\n\s*$/.test(text) ? '\n' : '')
  return text.includes('\r\n') ? out.replace(/\n/g, '\r\n') : out
}
