import { describe, it, expect } from 'vitest'
import {
  HASHES,
  MAX_FILL,
  MAX_FILTER_BYTES,
  MIN_FILTER_BYTES,
  SEARCH_INDEX_FORMAT,
  SignatureStore,
  TrigramCollector,
  inGoneProject,
  mayContain,
  parseSearchIndex,
  queryWindows,
  searchIndexText,
  type Signature
} from './search-index-pure'

function signatureOf(lines: string[]): Signature {
  const c = new TrigramCollector(lines.reduce((n, l) => n + l.length + 1, 0))
  for (const l of lines) c.addLine(l.toLowerCase())
  const sig = c.signature()
  if (!sig) throw new Error('no signature')
  return sig
}

/** A deterministic pseudo-random text, accents and symbols included. */
function text(seed: number, length: number): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyzáàãâçéêíóõôúü0123456789 _-./:{}[],'
  let x = seed
  let out = ''
  for (let i = 0; i < length; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0
    out += alphabet[(x >>> 8) % alphabet.length]
  }
  return out
}

describe('a transcript signature', () => {
  it('never rules out a query that a line holds', () => {
    const lines = Array.from({ length: 200 }, (_, i) => text(i + 1, 300).toLowerCase())
    const sig = signatureOf(lines)
    for (let i = 0; i < lines.length; i += 7) {
      for (let at = 0; at + 12 <= lines[i].length; at += 23) {
        const q = lines[i].slice(at, at + 3 + (at % 10))
        const w = queryWindows(q)
        if (w) expect(mayContain(sig, w)).toBe(true)
      }
    }
  })

  it('never rules out a query a line holds once folded small, nor at the largest size', () => {
    const unique = Array.from({ length: 5 }, (_, i) => text(i + 900, 200).toLowerCase())
    const repeated = [...Array.from({ length: 3000 }, () => 'the same short line, again and again'), ...unique]
    const folded = signatureOf(repeated)
    expect(folded.bits.length).toBeLessThanOrEqual(2048)
    const many = Array.from({ length: 3000 }, (_, i) => text(i + 5000, 300).toLowerCase())
    const capped = signatureOf(many)
    expect(capped.bits.length).toBe(MAX_FILTER_BYTES)
    for (const [sig, lines] of [[folded, unique], [capped, many.filter((_, i) => i % 50 === 0)]] as const) {
      for (const line of lines) {
        for (let at = 0; at + 3 <= line.length; at++) {
          for (const len of [3, 4, 7]) {
            const q = line.slice(at, at + len)
            const w = q.length >= 3 ? queryWindows(q) : null
            if (w) expect(mayContain(sig, w)).toBe(true)
          }
        }
      }
    }
  })

  it('compares lowercased, as the search does', () => {
    const sig = signatureOf(['{"text":"A AÇÃO de Despejo"}'])
    expect(mayContain(sig, queryWindows('ação')!)).toBe(true)
    expect(mayContain(sig, queryWindows('AÇÃO DE DESPEJO')!)).toBe(true)
  })

  it('rules out most queries a transcript does not hold', () => {
    const sig = signatureOf(Array.from({ length: 50 }, (_, i) => text(i + 1, 400)))
    let passed = 0
    const tries = 500
    for (let i = 0; i < tries; i++) {
      const w = queryWindows(`qq${i}zx${i}`)!
      if (mayContain(sig, w)) passed++
    }
    expect(passed / tries).toBeLessThan(0.05)
  })

  it('decides nothing for a query shorter than three characters', () => {
    expect(queryWindows('ab')).toBeNull()
    expect(queryWindows('ç')).toBeNull()
    expect(queryWindows('abc')).toHaveLength(1)
  })

  it('decides nothing for a query the raw line holds escaped', () => {
    for (const q of ['say "hi"', 'C:\\tools', 'one\ntwo', 'tab\there']) expect(queryWindows(q)).toBeNull()
  })

  it('is sized to what the transcript holds, within its bounds', () => {
    expect(signatureOf(['tiny']).bits.length).toBe(MIN_FILTER_BYTES)
    const sizes: number[] = []
    for (const lines of [20, 200, 2000]) {
      const sig = signatureOf(Array.from({ length: lines }, (_, i) => text(i + 1, 300)))
      const len = sig.bits.length
      expect(len & (len - 1)).toBe(0)
      expect(len).toBeLessThanOrEqual(MAX_FILTER_BYTES)
      expect(sig.k).toBe(HASHES)
      sizes.push(len)
    }
    expect(sizes[0]).toBeLessThan(sizes[1])
    expect(sizes[1]).toBeLessThan(sizes[2])
    // A long transcript that only repeats itself holds few windows: a small filter.
    const repeated = signatureOf(Array.from({ length: 5000 }, () => 'the same short line, again and again'))
    expect(repeated.bits.length).toBeLessThanOrEqual(1024)
  })

  it('is not kept for a transcript with too many distinct windows', () => {
    // Every window distinct, far more of them than the largest filter holds well.
    const pairs = 1_200_000
    let s = ''
    for (let i = 0; i < pairs; i++) s += String.fromCharCode(0x4e00 + (i % 0x5000), 0x100 + Math.floor(i / 0x5000))
    const c = new TrigramCollector(s.length * 3)
    c.addLine(s)
    expect(c.signature()).toBeNull()
    expect(MAX_FILL).toBeLessThan(1)
  })
})

describe('the saved index', () => {
  const sig = signatureOf(['{"text":"deploy the app"}'])

  it('takes back what it saved', () => {
    const text = searchIndexText('1.0.0', [['C:\\p\\a.jsonl', 5, 10, sig]])
    const back = parseSearchIndex(text, '1.0.0')
    expect(back).toHaveLength(1)
    const [file, mtime, size, got] = back[0]
    expect([file, mtime, size]).toEqual(['C:\\p\\a.jsonl', 5, 10])
    expect(got.k).toBe(sig.k)
    expect([...got.bits]).toEqual([...sig.bits])
    expect(mayContain(got, queryWindows('deploy')!)).toBe(true)
  })

  it('holds no text of the transcript', () => {
    const text = searchIndexText('1.0.0', [['C:\\p\\a.jsonl', 5, 10, signatureOf(['{"text":"supercalifragilistic"}'])]])
    expect(text).not.toContain('supercali')
  })

  it('takes back nothing from another app version, another format or a broken file', () => {
    const text = searchIndexText('1.0.0', [['C:\\p\\a.jsonl', 5, 10, sig]])
    expect(parseSearchIndex(text, '1.0.1')).toEqual([])
    expect(parseSearchIndex(text.replace(`"v":${SEARCH_INDEX_FORMAT}`, '"v":999'), '1.0.0')).toEqual([])
    expect(parseSearchIndex('{not json', '1.0.0')).toEqual([])
    expect(parseSearchIndex('\ufeff' + text, '1.0.0')).toHaveLength(1)
  })

  it('drops an entry whose filter is not of a size the writer makes', () => {
    const ok = Buffer.from(sig.bits).toString('base64')
    const short = Buffer.from(sig.bits.slice(0, MIN_FILTER_BYTES - 1)).toString('base64')
    const doc = (entries: unknown[]): string => JSON.stringify({ v: SEARCH_INDEX_FORMAT, app: '1', entries })
    expect(parseSearchIndex(doc([['f', 1, 1, sig.k, ok]]), '1')).toHaveLength(1)
    expect(parseSearchIndex(doc([['f', 1, 1, sig.k, short]]), '1')).toEqual([])
    expect(parseSearchIndex(doc([['f', 1, 1, 0, ok]]), '1')).toEqual([])
    const notPow2 = Buffer.from(new Uint8Array(MIN_FILTER_BYTES * 3)).toString('base64')
    expect(parseSearchIndex(doc([['f', 1, 1, sig.k, notPow2]]), '1')).toEqual([])
    expect(parseSearchIndex(doc([['f', 1, 1, sig.k, 'not base64!']]), '1')).toEqual([])
    expect(parseSearchIndex(doc([['', 1, 1, sig.k, ok]]), '1')).toEqual([])
  })

  it('stays under its cap by dropping the transcripts least recently written', () => {
    const entries: [string, number, number, Signature][] = [
      ['new.jsonl', 300, 1, sig],
      ['old.jsonl', 100, 1, sig],
      ['mid.jsonl', 200, 1, sig]
    ]
    const whole = searchIndexText('1', entries)
    const one = Buffer.byteLength(JSON.stringify(['old.jsonl', 100, 1, sig.k, Buffer.from(sig.bits).toString('base64')])) + 1
    const text = searchIndexText('1', entries, Buffer.byteLength(whole) - one)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(Buffer.byteLength(whole) - one)
    expect(parseSearchIndex(text, '1').map((e) => e[0])).toEqual(['new.jsonl', 'mid.jsonl'])
  })
})

describe('the signatures in memory', () => {
  const sig = signatureOf(['{"text":"deploy the app"}'])

  it('give a signature only for the file as it was when it was taken', () => {
    const s = new SignatureStore()
    s.set('a', 10, 100, sig)
    expect(s.get('a', 10, 100)).toBe(sig)
    expect(s.get('a', 10, 101)).toBeUndefined()
    expect(s.size).toBe(0)
  })

  it('drop the transcripts least recently written past their budget, and do not take an older one', () => {
    let changes = 0
    const one = new SignatureStore().bytes
    const probe = new SignatureStore()
    probe.set('x', 1, 1, sig)
    const per = probe.bytes - one
    const s = new SignatureStore(per * 2, () => changes++)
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
