// Argos speaking, in the window (phase 6), the parts with no audio in them: which system voice
// says a language, and the bookkeeping for a PCM stream (in order, one utterance, late chunks
// of a stopped one dropped). The player (assistant-speech.ts) wires them to Web Speech and an
// AudioContext.

import type { AssistantSpeakMessage } from '../types'

export type SpeechLang = 'en' | 'pt-PT'

export interface VoiceLike {
  lang: string
  localService: boolean
  name?: string
}

const norm = (lang: string): string => lang.replace(/_/g, '-').toLowerCase()

/**
 * The system voice for a language: installed on this computer (a network voice would send
 * the answer away), and, for pt-PT, exactly pt-PT. Never a pt-BR voice for pt-PT: it reads
 * another language's sounds and spelling. English takes en-GB, en, or any en-*. Null when
 * there is none.
 */
export function pickVoice<V extends VoiceLike>(voices: readonly V[], lang: SpeechLang): V | null {
  const local = voices.filter((v) => v.localService === true && typeof v.lang === 'string')
  if (lang === 'pt-PT') return local.find((v) => norm(v.lang) === 'pt-pt') ?? null
  return (
    local.find((v) => norm(v.lang) === 'en-gb') ??
    local.find((v) => norm(v.lang) === 'en') ??
    local.find((v) => norm(v.lang).startsWith('en-')) ??
    null
  )
}

export type PcmChunk = Extract<AssistantSpeakMessage, { kind: 'pcm' }>

/**
 * One local-engine utterance as it arrives: chunks are handed back in `seq` order from 0
 * (a chunk that comes early waits for the ones before it), only for the utterance being
 * played. A chunk 0 of a new id replaces the one before; a chunk of an id that is not current
 * and is not a new start, or that was stopped, is dropped.
 */
export function createPcmQueue(): {
  accept(chunk: PcmChunk): PcmChunk[]
  stop(id?: string): void
  current(): string | null
  /** The last chunk was handed back. */
  closed(): boolean
} {
  let id: string | null = null
  let next = 0
  let last = false
  let held = new Map<number, PcmChunk>()
  const stopped: string[] = []
  const markStopped = (s: string): void => {
    if (!stopped.includes(s)) stopped.push(s)
    if (stopped.length > 16) stopped.shift()
  }
  const reset = (): void => {
    id = null
    next = 0
    last = false
    held = new Map()
  }
  return {
    accept(chunk) {
      if (!chunk || typeof chunk.id !== 'string' || !Number.isInteger(chunk.seq) || chunk.seq < 0) return []
      if (stopped.includes(chunk.id)) return []
      if (chunk.id !== id) {
        if (chunk.seq !== 0) return []
        if (id) markStopped(id)
        reset()
        id = chunk.id
      }
      if (last || chunk.seq < next || held.has(chunk.seq)) return []
      held.set(chunk.seq, chunk)
      const out: PcmChunk[] = []
      for (let c = held.get(next); c; c = held.get(next)) {
        held.delete(next)
        next++
        out.push(c)
        if (c.last) {
          last = true
          held.clear()
          break
        }
      }
      return out
    },
    stop(s) {
      const target = s ?? id
      if (!target) return
      markStopped(target)
      if (target === id) reset()
    },
    current: () => id,
    closed: () => last
  }
}

/**
 * The one utterance the window is on. `begin` makes a message current (the last one wins);
 * a message, a stop or an end for any other id is not current. `end` is true once only, for
 * the current id: the window reports an ending once.
 */
export function createUtteranceTracker(): {
  begin(id: string): void
  isCurrent(id: string): boolean
  end(id: string): boolean
  current(): string | null
} {
  let cur: string | null = null
  return {
    begin(id) {
      cur = id
    },
    isCurrent: (id) => cur === id,
    end(id) {
      if (cur !== id) return false
      cur = null
      return true
    },
    current: () => cur
  }
}
