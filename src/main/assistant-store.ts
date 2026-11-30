import * as fs from 'fs'
import * as path from 'path'
import { randomBytes } from 'crypto'
import { loadJsonFileGuarded, writeJsonFileAtomic } from './json-file'
import {
  STORE_VERSION,
  addFactTo,
  addUsageTo,
  cleanConversationDay,
  cleanFacts,
  cleanTurn,
  cleanUsage,
  dayFileName,
  dayOf,
  dayOfFileName,
  expiredFiles,
  historyOf,
  isConversationDayFile,
  isFactsFile,
  isStoreId,
  isUsageFile,
  usageSince,
  type AddFactResult,
  type HistoryList,
  type SavedFact,
  type SavedTurn,
  type UsageDay,
  type UsageFile
} from './assistant-store-pure'

// What Argos, the assistant (labs), keeps on disk, under one folder (userData/assistant).
// No electron here: main hands in the folder and the clock, so the tests run on a temp dir.
//
// Every write is atomic (a temp file renamed over the target). A file that does not parse,
// or is not the expected shape, is copied aside (`<name>.corrupt-<ms>`) and read as empty;
// the next write replaces it. A file that cannot be read at all (an antivirus or sync lock)
// is left alone, and nothing is written over it this session.
//
// Nothing here starts a model or is called by one: a turn is written after an answer the
// user asked for, a fact only from the user's click on a card (rule 8).

export interface AssistantStore {
  /** Saves a turn into its day's file. False when it was not saved (malformed, or the day's
   *  file is locked). Prunes past retention afterwards. */
  appendTurn(turn: SavedTurn, retentionDays: number): boolean
  /** The days with a conversation file, newest first. */
  listDays(): string[]
  /** Every saved conversation, grouped by the day of its latest turn. */
  history(): HistoryList
  /** One conversation's turns, oldest first; [] for an unknown id. */
  getConversation(id: string): SavedTurn[]
  /** Deletes every conversation and every fact, and the copies kept aside of them. Usage stays:
   *  the daily budget reads it. */
  forgetAll(): void
  /** Deletes what is past retention. Returns the file names deleted. */
  prune(retentionDays: number): string[]
  /** One question's cost added to the tally of its day. */
  addUsage(day: string, model: string, costUsd: number): void
  /** The whole tally, cleaned. */
  usageFile(): UsageFile
  /** The tally from `fromDay` on, newest first. */
  usage(fromDay?: string): ({ day: string } & UsageDay)[]
  listFacts(): SavedFact[]
  addFact(text: unknown): AddFactResult | { ok: false; reason: 'locked' }
  deleteFact(id: string): boolean
}

const CONVERSATIONS = 'conversations'
const FACTS = 'facts.json'
const USAGE = 'usage.json'

/** A random id with a prefix: never derived from what the user wrote. */
export const newStoreId = (prefix: string): string => `${prefix}_${Date.now().toString(36)}_${randomBytes(6).toString('hex')}`

export function createAssistantStore(dir: string, now: () => number = Date.now): AssistantStore {
  const convDir = path.join(dir, CONVERSATIONS)
  const factsPath = path.join(dir, FACTS)
  const usagePath = path.join(dir, USAGE)
  /** Files that could not be read this session: never written over. */
  const locked = new Set<string>()

  const ensure = (d: string): void => {
    fs.mkdirSync(d, { recursive: true })
  }

  const readDay = (day: string): { turns: SavedTurn[]; writable: boolean } => {
    const p = path.join(convDir, dayFileName(day))
    if (locked.has(p)) return { turns: [], writable: false }
    const r = loadJsonFileGuarded(p, isConversationDayFile)
    if (r.kind === 'ok') return { turns: cleanConversationDay(r.value), writable: true }
    if (r.kind === 'unreadable') {
      locked.add(p)
      return { turns: [], writable: false }
    }
    return { turns: [], writable: true }
  }

  const listDays = (): string[] => {
    let names: string[]
    try {
      names = fs.readdirSync(convDir)
    } catch {
      return []
    }
    return names
      .flatMap((n) => dayOfFileName(n) ?? [])
      .sort()
      .reverse()
  }

  const readFacts = (): { facts: SavedFact[]; writable: boolean } => {
    if (locked.has(factsPath)) return { facts: [], writable: false }
    const r = loadJsonFileGuarded(factsPath, isFactsFile)
    if (r.kind === 'ok') return { facts: cleanFacts(r.value.facts), writable: true }
    if (r.kind === 'unreadable') {
      locked.add(factsPath)
      return { facts: [], writable: false }
    }
    return { facts: [], writable: true }
  }

  const readUsage = (): { usage: UsageFile; writable: boolean } => {
    const empty: UsageFile = { v: STORE_VERSION, days: {} }
    if (locked.has(usagePath)) return { usage: empty, writable: false }
    const r = loadJsonFileGuarded(usagePath, isUsageFile)
    if (r.kind === 'ok') return { usage: cleanUsage(r.value), writable: true }
    if (r.kind === 'unreadable') {
      locked.add(usagePath)
      return { usage: empty, writable: false }
    }
    return { usage: empty, writable: true }
  }

  const removeQuiet = (p: string): void => {
    try {
      fs.rmSync(p, { recursive: true, force: true })
    } catch {
      // Locked or already gone: the next prune or forget tries again.
    }
  }

  const prune = (retentionDays: number): string[] => {
    let names: string[]
    try {
      names = fs.readdirSync(convDir)
    } catch {
      return []
    }
    const gone = expiredFiles(names, now(), retentionDays)
    for (const n of gone) removeQuiet(path.join(convDir, n))
    return gone
  }

  return {
    appendTurn(raw, retentionDays) {
      const turn = cleanTurn(raw)
      if (!turn) return false
      const day = dayOf(turn.at)
      const { turns, writable } = readDay(day)
      if (!writable) return false
      ensure(convDir)
      writeJsonFileAtomic(path.join(convDir, dayFileName(day)), {
        v: STORE_VERSION,
        day,
        turns: [...turns.filter((t) => t.id !== turn.id), turn]
      })
      prune(retentionDays)
      return true
    },

    listDays,

    history() {
      return historyOf(listDays().flatMap((day) => readDay(day).turns))
    },

    getConversation(id) {
      if (!isStoreId(id)) return []
      // The id is looked for in the files, never used to name one.
      return listDays()
        .flatMap((day) => readDay(day).turns.filter((t) => t.conversationId === id))
        .sort((a, b) => a.at - b.at)
    },

    forgetAll() {
      removeQuiet(convDir)
      let names: string[] = []
      try {
        names = fs.readdirSync(dir)
      } catch {
        // No folder: nothing kept.
      }
      // facts.json, the corrupt copies kept aside of it and any temp file left by a crash.
      for (const n of names) if (n === FACTS || n.startsWith(`${FACTS}.`)) removeQuiet(path.join(dir, n))
      locked.clear()
    },

    prune,

    addUsage(day, model, costUsd) {
      const { usage, writable } = readUsage()
      if (!writable) return
      ensure(dir)
      writeJsonFileAtomic(usagePath, addUsageTo(usage, day, model, costUsd, now()))
    },

    usageFile: () => readUsage().usage,

    usage: (fromDay) => usageSince(readUsage().usage, fromDay),

    listFacts: () => readFacts().facts,

    addFact(text) {
      const { facts, writable } = readFacts()
      if (!writable) return { ok: false, reason: 'locked' }
      const r = addFactTo(facts, text, newStoreId('fact'), now())
      if (r.ok && r.facts.length !== facts.length) {
        ensure(dir)
        writeJsonFileAtomic(factsPath, { v: STORE_VERSION, facts: r.facts })
      }
      return r
    },

    deleteFact(id) {
      if (!isStoreId(id)) return false
      const { facts, writable } = readFacts()
      if (!writable) return false
      const left = facts.filter((f) => f.id !== id)
      if (left.length === facts.length) return false
      writeJsonFileAtomic(factsPath, { v: STORE_VERSION, facts: left })
      return true
    }
  }
}
