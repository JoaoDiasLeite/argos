import { describe, it, expect } from 'vitest'
import { isStatusQuery, statusAnswer, waitReasonOf } from './terminal-status-pure'

const ESC = String.fromCharCode(27)

describe('waitReasonOf', () => {
  // The first of each group is as the real CLI wrote it.
  it('says what a stopped CLI waits for', () => {
    expect(waitReasonOf('state=blocked:app=claude-code:kind=question:msg=YW5zd2VyOiBEbyB5b3U=')).toBe('question')
    expect(waitReasonOf('state=blocked:app=codex:kind=permission')).toBe('permission')
    expect(waitReasonOf('state=blocked:kind=auth')).toBe('signin')
    expect(waitReasonOf('state=error:app=codex')).toBe('error')
  })

  it('falls back to a plain wait when the kind is missing or new', () => {
    expect(waitReasonOf('state=blocked')).toBe('input')
    expect(waitReasonOf('state=blocked:kind=something')).toBe('input')
  })

  it('needs nobody while working, done or at rest', () => {
    expect(waitReasonOf('state=working:app=codex')).toBeNull()
    expect(waitReasonOf('state=done:app=antigravity:msg=b2s=')).toBeNull()
    expect(waitReasonOf('state=idle:app=claude-code')).toBeNull()
    expect(waitReasonOf('state=clear')).toBeNull()
  })

  it('leaves things as they are for what it does not know', () => {
    expect(waitReasonOf('state=dancing')).toBeUndefined()
    expect(waitReasonOf('')).toBeUndefined()
    expect(waitReasonOf('?')).toBeUndefined()
  })

  it('does not take the end of an inner task for the end of the turn', () => {
    expect(waitReasonOf('state=done:id=task-1')).toBeUndefined()
    expect(waitReasonOf('state=blocked:id=task-1:kind=permission')).toBe('permission')
  })
})

describe('statusAnswer', () => {
  const plain = statusAnswer('linux', 'claude') as string

  it('is one OSC 7501 sequence off Windows, for every CLI', () => {
    expect(plain.startsWith(`${ESC}]7501;?:states=`)).toBe(true)
    expect(plain.endsWith(`${ESC}\\`)).toBe(true)
    expect(statusAnswer('darwin', 'gemini')).toBe(plain)
  })

  it('spells the same answer in key records on Windows', () => {
    const records = statusAnswer('win32', 'gemini') as string
    const spelled = [...records.matchAll(/\x1b\[0;0;(\d+);1;0;1_/g)].map((m) => String.fromCharCode(Number(m[1]))).join('')
    expect(spelled).toBe(plain)
    expect(records.replace(/\x1b\[0;0;\d+;1;0;1_/g, '')).toBe('')
  })

  it('does not answer Claude Code on Windows, which cannot read it', () => {
    expect(statusAnswer('win32', 'claude')).toBeNull()
  })
})

describe('isStatusQuery', () => {
  it('tells the question from a report', () => {
    expect(isStatusQuery('?')).toBe(true)
    expect(isStatusQuery('state=idle')).toBe(false)
  })
})
