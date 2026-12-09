/**
 * IPC contract: main's handlers, the preload and `ElectronAPI` (src/shared/ipc-contract.ts)
 * are three hand-kept lists. This reads all three as text and fails when they drift.
 *
 * There is a single preload (src/preload/index.ts); every window (main, popout, assistant,
 * companion, toast) loads that same file, so no handler is "owned" by another preload.
 *
 * What it cannot see: payload shapes, and whether a renderer actually calls a preload
 * member. Main sends events through helpers that take the channel as a variable, so
 * "main sends channel X" is checked as "a string literal X exists in main outside a
 * registration" rather than by following calls.
 *
 * Fixing a failure: add the missing handler/member, or delete the dead one. Adding to a
 * list below is only for something that is intentional, with the reason next to it.
 */
import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'
import {
  exposedMembers,
  interfaceMembers,
  preloadIpcMethods,
  scanMain,
  scanPreload,
  type ChannelUse,
  type SourceMap
} from './ipc-contract-pure'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')

function listTs(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) listTs(full, out)
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) out.push(full)
  }
  return out
}

function readTree(dir: string): SourceMap {
  const out: SourceMap = {}
  for (const f of listTs(path.join(ROOT, dir))) {
    out[path.relative(ROOT, f).split(path.sep).join('/')] = fs.readFileSync(f, 'utf8')
  }
  return out
}

// ─── Lists ────────────────────────────────────────────────────────────────────
// Each entry says why it is allowed. An entry that stops being needed fails the test
// (see "stale"), so these lists cannot rot into a blanket pass.

/** Channels main registers that no preload member calls. */
const KNOWN_DEAD_HANDLERS: Record<string, string> = {}

/** Channels the preload calls that main never registers. */
const KNOWN_MISSING_HANDLERS: Record<string, string> = {}

/** Channels registered more than once. */
const KNOWN_DUPLICATES: Record<string, string> = {}

/** Channels the preload subscribes to that no literal in main ever names. */
const KNOWN_UNSENT_EVENTS: Record<string, string> = {}

/** invoke on a channel main registered with `on` (or send on a `handle`). */
const KNOWN_KIND_MISMATCHES: Record<string, string> = {}

/**
 * Channel expressions the extractor cannot resolve to a string (a variable, a template with
 * `${}`). Key is `<file>: <expression text>`. Prefer a literal; list one here only with the
 * channels it can produce, and check them by hand.
 */
const KNOWN_UNRESOLVED: Record<string, string> = {}

/** Members of the preload object that are not in ElectronAPI, or the other way round. */
const KNOWN_MEMBER_GAPS: Record<string, string> = {}

// ─── Data ─────────────────────────────────────────────────────────────────────

const main = scanMain(readTree('src/main'))
const PRELOAD_FILE = 'src/preload/index.ts'
const preloadText = fs.readFileSync(path.join(ROOT, PRELOAD_FILE), 'utf8')
const contractText = fs.readFileSync(path.join(ROOT, 'src/shared/ipc-contract.ts'), 'utf8')
const preload = scanPreload(PRELOAD_FILE, preloadText, readTree('src/shared'))

const where = (u: ChannelUse<string>): string => `${u.file}:${u.line}`

function groupBy<T>(items: T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>()
  for (const i of items) m.set(key(i), [...(m.get(key(i)) ?? []), i])
  return m
}

/** Entries of `known` that no longer correspond to a real problem. */
function stale(known: Record<string, string>, actual: Iterable<string>): string[] {
  const set = new Set(actual)
  return Object.keys(known).filter((k) => !set.has(k))
}

function unlisted(found: Iterable<string>, known: Record<string, string>): string[] {
  return [...found].filter((k) => !(k in known))
}

describe('ipc contract: channel extraction', () => {
  it('has a single preload and reads a believable number of channels', () => {
    // Guards the extractor itself: a refactor that makes it read nothing must not pass.
    expect(main.registrations.length).toBeGreaterThan(150)
    expect(preload.length).toBeGreaterThan(150)
    const preloads = Object.keys(readTree('src/preload'))
    expect(preloads).toEqual([PRELOAD_FILE])
  })

  it('resolves every channel name statically, or the expression is listed', () => {
    const unresolved = [...main.registrations, ...preload]
      .filter((u) => u.channel === null)
      .map((u) => `${u.file}: ${u.expr}`)
    const missing = unlisted(unresolved, KNOWN_UNRESOLVED)
    expect(
      missing,
      `Channel names the test cannot resolve (use a string literal or a const, or add the expression to KNOWN_UNRESOLVED with the channels it can produce): ${missing.join(' | ')}`
    ).toEqual([])
    expect(stale(KNOWN_UNRESOLVED, unresolved), 'stale KNOWN_UNRESOLVED entries').toEqual([])
  })

  it('does not use ipcRenderer methods the extractor does not read', () => {
    const read = new Set(['invoke', 'send', 'on', 'once', 'removeListener'])
    const other = [...preloadIpcMethods(preloadText)].filter((m) => !read.has(m))
    expect(other, `ipcRenderer.${other.join(', ')} is not covered by the contract test; teach ipc-contract-pure.ts`).toEqual([])
  })

  it('does not use ipcMain methods the extractor does not read', () => {
    const src = Object.values(readTree('src/main')).join('\n')
    const used = new Set([...src.matchAll(/ipcMain\.(\w+)\(/g)].map((m) => m[1]))
    const unread = [...used].filter((m) => !['handle', 'handleOnce', 'on', 'once'].includes(m))
    expect(unread, `ipcMain.${unread.join(', ')} is not covered by the contract test`).toEqual([])
  })
})

describe('ipc contract: preload -> main', () => {
  const handled = new Map(main.registrations.filter((r) => r.channel).map((r) => [r.channel!, r]))
  const calls = preload.filter((u) => u.kind !== 'subscribe' && u.channel)

  it('every invoke/send in the preload has a handler in main', () => {
    const found = [...new Set(calls.filter((c) => !handled.has(c.channel!)).map((c) => c.channel!))]
    const missing = unlisted(found, KNOWN_MISSING_HANDLERS)
    expect(
      missing.map((c) => `${c} (${where(calls.find((x) => x.channel === c)!)})`),
      'preload calls a channel main never registers: the call would hang or be dropped'
    ).toEqual([])
    expect(stale(KNOWN_MISSING_HANDLERS, found), 'stale KNOWN_MISSING_HANDLERS entries').toEqual([])
  })

  it('invoke pairs with handle and send pairs with on', () => {
    const found = [
      ...new Set(
        calls
          .filter((c) => {
            const h = handled.get(c.channel!)
            return h && (c.kind === 'invoke' ? h.kind !== 'handle' : h.kind !== 'on')
          })
          .map((c) => c.channel!)
      )
    ]
    const bad = unlisted(found, KNOWN_KIND_MISMATCHES)
    expect(bad, 'invoke needs ipcMain.handle, send needs ipcMain.on').toEqual([])
    expect(stale(KNOWN_KIND_MISMATCHES, found), 'stale KNOWN_KIND_MISMATCHES entries').toEqual([])
  })

  it('every handler in main is used by the preload', () => {
    const used = new Set(calls.map((c) => c.channel!))
    const dead = [...handled.keys()].filter((c) => !used.has(c))
    const missing = unlisted(dead, KNOWN_DEAD_HANDLERS)
    expect(
      missing.map((c) => `${c} (${where(handled.get(c)!)})`),
      'main registers a handler no preload member calls: delete it or expose it'
    ).toEqual([])
    expect(stale(KNOWN_DEAD_HANDLERS, dead), 'stale KNOWN_DEAD_HANDLERS entries').toEqual([])
  })

  it('no channel is registered twice', () => {
    const dups = [...groupBy(main.registrations.filter((r) => r.channel), (r) => r.channel!)]
      .filter(([, rs]) => rs.length > 1)
      .map(([c]) => c)
    const bad = unlisted(dups, KNOWN_DUPLICATES)
    expect(
      bad.map((c) => `${c} (${main.registrations.filter((r) => r.channel === c).map(where).join(', ')})`),
      'a channel registered twice: a second handle throws at startup, a second on fires both'
    ).toEqual([])
    expect(stale(KNOWN_DUPLICATES, dups), 'stale KNOWN_DUPLICATES entries').toEqual([])
  })
})

describe('ipc contract: main -> preload events', () => {
  it('every channel the preload subscribes to is named somewhere in main', () => {
    const subs = preload.filter((u) => u.kind === 'subscribe' && u.channel)
    const found = [...new Set(subs.filter((s) => !main.literals.has(s.channel!)).map((s) => s.channel!))]
    const bad = unlisted(found, KNOWN_UNSENT_EVENTS)
    expect(
      bad.map((c) => `${c} (${where(subs.find((x) => x.channel === c)!)})`),
      'preload listens on a channel main never sends (checked as a string literal anywhere in src/main)'
    ).toEqual([])
    expect(stale(KNOWN_UNSENT_EVENTS, found), 'stale KNOWN_UNSENT_EVENTS entries').toEqual([])
  })
})

describe('ipc contract: preload object vs ElectronAPI', () => {
  const exposed = exposedMembers(preloadText)
  const iface = interfaceMembers(contractText, 'ElectronAPI')

  it('finds both sides and reads every key as a plain name', () => {
    expect(exposed, 'no exposeInMainWorld(<name>, { ... }) in the preload').not.toBeNull()
    expect(iface, 'no interface ElectronAPI in src/shared/ipc-contract.ts').not.toBeNull()
    expect(iface!.extendsOther, 'ElectronAPI extends something: teach interfaceMembers about it').toBe(false)
    const odd = [...exposed!, ...iface!.members].map((m) => m.name).filter((n) => /^(\.\.\.|<computed)/.test(n))
    expect(odd, 'spread or computed keys cannot be compared').toEqual([])
  })

  it('every preload member is in ElectronAPI and every ElectronAPI member is exposed', () => {
    const e = new Set(exposed!.map((m) => m.name))
    const i = new Set(iface!.members.map((m) => m.name))
    const gaps = [
      ...[...e].filter((n) => !i.has(n)).map((n) => `${n}: exposed by the preload, missing from ElectronAPI`),
      ...[...i].filter((n) => !e.has(n)).map((n) => `${n}: in ElectronAPI, not exposed by the preload`)
    ]
    expect(unlisted(gaps, KNOWN_MEMBER_GAPS)).toEqual([])
    expect(stale(KNOWN_MEMBER_GAPS, gaps), 'stale KNOWN_MEMBER_GAPS entries').toEqual([])
  })

  it('no member is declared twice on either side', () => {
    const dup = (names: string[]): string[] => names.filter((n, idx) => names.indexOf(n) !== idx)
    expect(dup(exposed!.map((m) => m.name))).toEqual([])
    expect(dup(iface!.members.map((m) => m.name))).toEqual([])
  })

  it('ElectronAPI has no optional members (an optional one is not enforced by `satisfies`)', () => {
    expect(iface!.members.filter((m) => m.optional).map((m) => m.name)).toEqual([])
  })
})
