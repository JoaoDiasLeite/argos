/**
 * What the MCP view may hand main to save in `~/.claude.json`: a server's name and its
 * settings, checked here because the file is the user's and every CLI reads it.
 */

/** Names a JSON object cannot hold as an ordinary key. */
const RESERVED_NAMES: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

/** Longer than any server name a person types; past it the request is not the view's. */
export const MCP_NAME_MAX = 200

/** A server name the view could have sent: text with something in it, of a sane length,
 *  that is an ordinary key of the file's `mcpServers`. */
export function isMcpServerName(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= MCP_NAME_MAX && !RESERVED_NAMES.has(v)
}

/** A server's settings: a plain object (what the CLIs read), never an array or a value. */
export function isMcpServerConfig(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}
