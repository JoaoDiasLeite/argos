import { describe, it, expect } from 'vitest'
import { createPcmQueue, createUtteranceTracker, pickVoice, type PcmChunk, type VoiceLike } from './assistant-speech-pure'

const v = (lang: string, localService = true, name = lang): VoiceLike => ({ lang, localService, name })

describe('pickVoice', () => {
  it('takes exactly pt-PT for pt-PT, and never a pt-BR voice', () => {
    expect(pickVoice([v('pt-BR'), v('pt-PT', true, 'Helia')], 'pt-PT')?.name).toBe('Helia')
    expect(pickVoice([v('pt-BR'), v('pt')], 'pt-PT')).toBeNull()
  })
  it('accepts the underscore spelling', () => {
    expect(pickVoice([v('pt_PT')], 'pt-PT')).not.toBeNull()
  })
  it('skips a network voice', () => {
    expect(pickVoice([v('pt-PT', false)], 'pt-PT')).toBeNull()
    expect(pickVoice([v('en-US', false)], 'en')).toBeNull()
  })
  it('prefers en-GB, then en, then any en-*', () => {
    expect(pickVoice([v('en-US'), v('en-GB')], 'en')?.lang).toBe('en-GB')
    expect(pickVoice([v('en-AU'), v('en')], 'en')?.lang).toBe('en')
    expect(pickVoice([v('en-AU')], 'en')?.lang).toBe('en-AU')
    expect(pickVoice([v('pt-PT')], 'en')).toBeNull()
  })
  it('is null with no voices', () => {
    expect(pickVoice([], 'en')).toBeNull()
  })
})

const chunk = (id: string, seq: number, last = false, n = 2): PcmChunk => ({
  id,
  lang: 'en',
  kind: 'pcm',
  seq,
  sampleRate: 22050,
  samples: new Float32Array(n),
  last
})
const seqs = (cs: PcmChunk[]): number[] => cs.map((c) => c.seq)

describe('createPcmQueue', () => {
  it('hands chunks back in order', () => {
    const q = createPcmQueue()
    expect(seqs(q.accept(chunk('a', 0)))).toEqual([0])
    expect(seqs(q.accept(chunk('a', 1)))).toEqual([1])
    expect(q.closed()).toBe(false)
    expect(seqs(q.accept(chunk('a', 2, true)))).toEqual([2])
    expect(q.closed()).toBe(true)
  })

  it('holds an early chunk until the ones before it arrive', () => {
    const q = createPcmQueue()
    expect(seqs(q.accept(chunk('a', 0)))).toEqual([0])
    expect(q.accept(chunk('a', 2))).toEqual([])
    expect(q.accept(chunk('a', 3, true))).toEqual([])
    expect(seqs(q.accept(chunk('a', 1)))).toEqual([1, 2, 3])
    expect(q.closed()).toBe(true)
  })

  it('drops a duplicate or a replay', () => {
    const q = createPcmQueue()
    q.accept(chunk('a', 0))
    expect(q.accept(chunk('a', 0))).toEqual([])
    q.accept(chunk('a', 2))
    expect(q.accept(chunk('a', 2))).toEqual([])
  })

  it('drops a chunk of an id that is not a start', () => {
    const q = createPcmQueue()
    expect(q.accept(chunk('a', 3))).toEqual([])
    expect(q.current()).toBeNull()
  })

  it('a new id starting replaces the one before, and the old one is dropped after', () => {
    const q = createPcmQueue()
    q.accept(chunk('a', 0))
    expect(seqs(q.accept(chunk('b', 0)))).toEqual([0])
    expect(q.current()).toBe('b')
    expect(q.accept(chunk('a', 1))).toEqual([])
    expect(q.accept(chunk('a', 0))).toEqual([])
  })

  it('drops what comes after a stop, even its first chunk', () => {
    const q = createPcmQueue()
    q.accept(chunk('a', 0))
    q.stop('a')
    expect(q.current()).toBeNull()
    expect(q.accept(chunk('a', 1))).toEqual([])
    expect(q.accept(chunk('a', 0))).toEqual([])
  })

  it('a stop for another id leaves the current one playing', () => {
    const q = createPcmQueue()
    q.accept(chunk('a', 0))
    q.stop('zzz')
    expect(seqs(q.accept(chunk('a', 1)))).toEqual([1])
  })

  it('drops a chunk after the last', () => {
    const q = createPcmQueue()
    q.accept(chunk('a', 0, true))
    expect(q.accept(chunk('a', 1))).toEqual([])
  })

  it('refuses malformed chunks', () => {
    const q = createPcmQueue()
    expect(q.accept({ ...chunk('a', 0), seq: -1 })).toEqual([])
    expect(q.accept({ ...chunk('a', 0), seq: 0.5 })).toEqual([])
    expect(q.accept(null as unknown as PcmChunk)).toEqual([])
  })
})

describe('createUtteranceTracker', () => {
  it('the last begun is current and an end for another id is not one', () => {
    const t = createUtteranceTracker()
    t.begin('a')
    t.begin('b')
    expect(t.isCurrent('a')).toBe(false)
    expect(t.end('a')).toBe(false)
    expect(t.isCurrent('b')).toBe(true)
  })
  it('ends once', () => {
    const t = createUtteranceTracker()
    t.begin('a')
    expect(t.end('a')).toBe(true)
    expect(t.end('a')).toBe(false)
    expect(t.current()).toBeNull()
  })
})
