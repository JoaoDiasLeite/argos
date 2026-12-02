import { describe, expect, it } from 'vitest'
import { showsOwnLine, transcriptTail, wasAtEnd } from './assistant-transcript-pure'

const turns = [
  { role: 'user' as const, text: 'q' },
  { role: 'assistant' as const, text: 'a' }
]

describe('transcriptTail', () => {
  it('is the question in flight while asking or answering', () => {
    expect(transcriptTail({ phase: 'asking', text: '', turns })).toBe('flight')
    expect(transcriptTail({ phase: 'answering', text: 'so far', turns })).toBe('flight')
  })
  it('is nothing once the answer is the last exchange', () => {
    expect(transcriptTail({ phase: 'done', text: 'a', turns })).toBe('none')
    expect(transcriptTail({ phase: 'idle', text: '', turns: [] })).toBe('none')
  })
  it('is a cut answer when what is on screen was not kept', () => {
    expect(transcriptTail({ phase: 'done', text: 'half an ans', turns })).toBe('cut')
    expect(transcriptTail({ phase: 'done', text: 'half', turns: [] })).toBe('cut')
    expect(transcriptTail({ phase: 'done', text: '', turns })).toBe('none')
  })
  it('is an error for a question that got no answer', () => {
    expect(transcriptTail({ phase: 'error', text: '', turns })).toBe('error')
  })
})

describe('showsOwnLine', () => {
  it('never repeats the conversation', () => {
    expect(showsOwnLine({ kind: 'answer', text: 'a', streaming: false }, 'none', 2)).toBe(false)
    expect(showsOwnLine({ kind: 'asking' }, 'flight', 0)).toBe(false)
    expect(showsOwnLine({ kind: 'talk-error', reason: 'timeout' }, 'error', 0)).toBe(false)
    expect(showsOwnLine({ kind: 'note', text: 'n', fresh: true }, 'flight', 0)).toBe(false)
  })
  it('shows a resting line only on an empty list', () => {
    expect(showsOwnLine({ kind: 'none' }, 'none', 0)).toBe(true)
    expect(showsOwnLine({ kind: 'none' }, 'none', 2)).toBe(false)
    expect(showsOwnLine({ kind: 'ready' }, 'error', 0)).toBe(false)
  })
  it('always shows what Argos says or waits on', () => {
    expect(showsOwnLine({ kind: 'notice', text: 'x' }, 'none', 4)).toBe(true)
    expect(showsOwnLine({ kind: 'note', text: 'n', fresh: false }, 'cut', 2)).toBe(true)
    expect(showsOwnLine({ kind: 'ready', text: 'last note' }, 'none', 2)).toBe(true)
  })
})

describe('wasAtEnd', () => {
  it('is true at the end and within the slack of it', () => {
    expect(wasAtEnd({ scrollTop: 600, clientHeight: 400, scrollHeight: 1000 })).toBe(true)
    expect(wasAtEnd({ scrollTop: 561, clientHeight: 400, scrollHeight: 1000 })).toBe(true)
    expect(wasAtEnd({ scrollTop: 560, clientHeight: 400, scrollHeight: 1000 })).toBe(true)
  })
  it('is false once the user scrolled further up', () => {
    expect(wasAtEnd({ scrollTop: 559, clientHeight: 400, scrollHeight: 1000 })).toBe(false)
    expect(wasAtEnd({ scrollTop: 0, clientHeight: 400, scrollHeight: 1000 })).toBe(false)
  })
  it('is true when everything fits', () => {
    expect(wasAtEnd({ scrollTop: 0, clientHeight: 400, scrollHeight: 300 })).toBe(true)
  })
  it('takes another slack', () => {
    expect(wasAtEnd({ scrollTop: 590, clientHeight: 400, scrollHeight: 1000 }, 5)).toBe(false)
  })
})
