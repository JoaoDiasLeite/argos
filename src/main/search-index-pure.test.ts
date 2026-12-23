import { describe, it, expect } from 'vitest'
import {
  MAX_FILL,
  MAX_FILTER_BYTES,
  MIN_FILTER_BYTES,
  SEARCH_INDEX_FORMAT,
  SignatureBuilder,
  SignatureStore,
  entryBytes,
  inGoneProject,
  mayContain,
  parseSearchIndex,
  queryWindows,
  searchIndexBytes,
  type Signature
} from './search-index-pure'

const seg = (text: string): { text: string } => ({ text })

/** A signature of entries whose segments are the same at both depths. */
function signatureOf(texts: string[]): Signature {
  const b = new SignatureBuilder()
  for (const t of texts) b.addEntry([seg(t)], [seg(t)])
  return b.signature()
}

/** A deterministic pseudo-random text, capitals, accents and symbols included. */
function text(seed: number, length: number): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJáàãâçéêíóõôúüÇÁ0123456789 _-./:{}[],"\\\n'
  let x = seed
  let out = ''
  for (let i = 0; i < length; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0
    out += alphabet[(x >>> 8) % alphabet.length]
  }
  return out
}

/** Every substring of `t` of the given lengths, as a query, is let through by `bits`. */
function expectAllPass(bits: Uint8Array, t: string, lengths = [3, 4, 7, 12]): void {
  for (let at = 0; at + 3 <= t.length; at++) {
    for (const len of lengths) {
      if (at + len > t.length) continue
      const w = queryWindows(t.slice(at, at + len))!
      if (!mayContain(bits, w)) throw new Error(`ruled out ${JSON.stringify(t.slice(at, at + len))}`)
    }
  }
}

describe('a transcript signature', () => {
  it('never rules out a query a segment holds, in any case', () => {
    const texts = Array.from({ length: 200 }, (_, i) => text(i + 1, 300))
    const sig = signatureOf(texts)
    for (let i = 0; i < texts.length; i += 9) {
      expectAllPass(sig.all, texts[i])
      expectAllPass(sig.all, texts[i].toUpperCase())
      expectAllPass(sig.prose, texts[i])
    }
  })

  it('never rules out a query once folded small, nor at the largest size', () => {
    const unique = Array.from({ length: 5 }, (_, i) => text(i + 900, 200))
    const folded = signatureOf([...Array.from({ length: 3000 }, () => 'the same short line, again and again'), ...unique])
    expect(folded.all.length).toBeLessThanOrEqual(2048)
    const many = Array.from({ length: 4000 }, (_, i) => text(i + 5000, 400))
    const big = signatureOf(many)
    expect(big.all.length).toBe(MAX_FILTER_BYTES)
    for (const t of unique) expectAllPass(folded.all, t)
    for (let i = 0; i < many.length; i += 100) expectAllPass(big.all, many[i])
  })

  it('keeps each depth to its own segments', () => {
    const b = new SignatureBuilder()
    b.addEntry([seg('shared prose words'), seg('{ "command": "kubectl rollout" }')], [seg('shared prose words')])
    b.addEntry([seg('part one'), seg('part two')], [seg('part one\npart two')])
    const sig = b.signature()
    expect(mayContain(sig.all, queryWindows('kubectl')!)).toBe(true)
    expect(mayContain(sig.prose, queryWindows('kubectl')!)).toBe(false)
    expect(mayContain(sig.prose, queryWindows('shared prose')!)).toBe(true)
    // Text that only the prose depth joins together is in its filter.
    expect(mayContain(sig.prose, queryWindows('one\npart')!)).toBe(true)
  })

  it('rules out most queries a transcript does not hold', () => {
    const sig = signatureOf(Array.from({ length: 50 }, (_, i) => text(i + 1, 400)))
    let passed = 0
    const tries = 500
    for (let i = 0; i < tries; i++) {
      if (mayContain(sig.all, queryWindows(`qq${i}zx${i}`)!)) passed++
    }
    expect(passed / tries).toBeLessThan(0.1)
  })

  it('decides nothing for a query shorter than three characters', () => {
    expect(queryWindows('ab')).toBeNull()
    expect(queryWindows('ç')).toBeNull()
    expect(queryWindows('abc')).toHaveLength(1)
    // Quotes, backslashes and newlines are matched in decoded text: a query may hold them.
    expect(queryWindows('say "hi"')).not.toBeNull()
  })

  it('is sized to what the transcript holds, within its bounds', () => {
    expect(signatureOf(['tiny']).all.length).toBe(MIN_FILTER_BYTES)
    const sizes: number[] = []
    for (const n of [20, 200, 2000]) {
      const sig = signatureOf(Array.from({ length: n }, (_, i) => text(i + 1, 300)))
      for (const bits of [sig.all, sig.prose]) {
        expect(bits.length & (bits.length - 1)).toBe(0)
        expect(bits.length).toBeLessThanOrEqual(MAX_FILTER_BYTES)
      }
      sizes.push(sig.all.length)
    }
    expect(sizes[0]).toBeLessThan(sizes[1])
    expect(sizes[1]).toBeLessThanOrEqual(sizes[2])
    expect(MAX_FILL).toBeLessThan(0.5)
  })
})

describe('the saved index', () => {
  const sig = signatureOf(['deploy the app'])

  it('takes back what it saved', () => {
    const buf = searchIndexBytes('1.0.0', [['C:\\p\\ação.jsonl', 5.5, 10, sig]])
    const back = parseSearchIndex(buf, '1.0.0')
    expect(back).toHaveLength(1)
    const [file, mtime, size, got] = back[0]
    expect([file, mtime, size]).toEqual(['C:\\p\\ação.jsonl', 5.5, 10])
    expect([...got.all]).toEqual([...sig.all])
    expect([...got.prose]).toEqual([...sig.prose])
    expect(mayContain(got.all, queryWindows('deploy')!)).toBe(true)
  })

  it('holds no text of the transcript', () => {
    const buf = searchIndexBytes('1.0.0', [['a.jsonl', 5, 10, signatureOf(['supercalifragilistic'])]])
    expect(buf.toString('latin1')).not.toContain('supercali')
  })

  it('takes back nothing from another app version, another format, or a damaged file', () => {
    const buf = searchIndexBytes('1.0.0', [['a.jsonl', 5, 10, sig]])
    expect(parseSearchIndex(buf, '1.0.1')).toEqual([])
    const other = Buffer.from(buf)
    other.writeUInt32LE(SEARCH_INDEX_FORMAT + 1, 4)
    expect(parseSearchIndex(other, '1.0.0')).toEqual([])
    expect(parseSearchIndex(buf.subarray(0, buf.length - 1), '1.0.0')).toEqual([])
    expect(parseSearchIndex(Buffer.concat([buf, Buffer.from([0])]), '1.0.0')).toEqual([])
    expect(parseSearchIndex(Buffer.from('{"v":1,"app":"1.0.0","entries":[]}'), '1.0.0')).toEqual([])
    // A filter length byte the builder never writes.
    const bad = Buffer.from(buf)
    bad[12 + 5 + 4 + 2 + 'a.jsonl'.length + 16] = 30
    expect(parseSearchIndex(bad, '1.0.0')).toEqual([])
  })

  it('stays under its cap by dropping the transcripts least recently written', () => {
    const entries: [string, number, number, Signature][] = [
      ['new.jsonl', 300, 1, sig],
      ['old.jsonl', 100, 1, sig],
      ['mid.jsonl', 200, 1, sig]
    ]
    const whole = searchIndexBytes('1', entries).length
    const cap = whole - entryBytes('old.jsonl', sig)
    const buf = searchIndexBytes('1', entries, cap)
    expect(buf.length).toBeLessThanOrEqual(cap)
    expect(parseSearchIndex(buf, '1').map((e) => e[0])).toEqual(['new.jsonl', 'mid.jsonl'])
  })
})

describe('the signatures in memory', () => {
  const sig = signatureOf(['deploy the app'])

  it('give a signature only for the file as it was when it was taken', () => {
    const s = new SignatureStore()
    s.set('a', 10, 100, sig)
    expect(s.get('a', 10, 100)).toBe(sig)
    expect(s.get('a', 10, 101)).toBeUndefined()
    expect(s.size).toBe(0)
  })

  it('drop the transcripts least recently written past their budget, and do not take an older one', () => {
    let changes = 0
    const s = new SignatureStore(entryBytes('x', sig) * 2, () => changes++)
    expect(s.wouldKeep(1)).toBe(true)
    s.set('x', 200, 1, sig)
    s.set('y', 100, 1, sig)
    s.set('z', 300, 1, sig)
    expect(s.entries().map((e) => e[0]).sort()).toEqual(['x', 'z'])
    expect(s.wouldKeep(150)).toBe(false)
    expect(s.wouldKeep(250)).toBe(true)
    expect(changes).toBe(3)
  })

  it('forget the files a listing no longer has', () => {
    const s = new SignatureStore()
    s.set('C:\\p\\keep\\a.jsonl', 1, 1, sig)
    s.set('C:\\p\\gone\\b.jsonl', 1, 1, sig)
    s.prune((f) => inGoneProject(f, 'C:\\p', new Set(['keep']), '\\'))
    expect(s.entries().map((e) => e[0])).toEqual(['C:\\p\\keep\\a.jsonl'])
  })
})

describe('a project folder that is gone', () => {
  it('is recognised only below the folder that was listed', () => {
    const present = new Set(['C--a'])
    expect(inGoneProject('/h/projects/C--b/x.jsonl', '/h/projects', present, '/')).toBe(true)
    expect(inGoneProject('/h/projects/C--a/x.jsonl', '/h/projects', present, '/')).toBe(false)
    expect(inGoneProject('/other/C--b/x.jsonl', '/h/projects', present, '/')).toBe(false)
    expect(inGoneProject('/h/projects/top.jsonl', '/h/projects', present, '/')).toBe(false)
  })
})
