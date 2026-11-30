import { describe, expect, it } from 'vitest'
import { presenceKey, presenceOf, unseenBadge } from './assistant-presence-pure'

const base = { waiting: false, working: false, talk: 'idle' as const, unseen: 0, needsYou: false }

describe('presenceOf', () => {
  it('rests when nothing goes on', () => {
    expect(presenceOf(base)).toEqual({ state: 'idle', unseen: 0, needsYou: false })
  })

  it('listens while the followed intervention waits, whatever is asked', () => {
    expect(presenceOf({ ...base, waiting: true, talk: 'answering' })).toEqual({ state: 'listen', unseen: 0, needsYou: true })
  })

  it('thinks on a question and speaks while its answer streams', () => {
    expect(presenceOf({ ...base, talk: 'asking' }).state).toBe('think')
    expect(presenceOf({ ...base, talk: 'answering', working: true }).state).toBe('speak')
  })

  it('thinks while the intervention works, and rests after an answer is done', () => {
    expect(presenceOf({ ...base, working: true }).state).toBe('think')
    expect(presenceOf({ ...base, talk: 'done' }).state).toBe('idle')
    expect(presenceOf({ ...base, talk: 'error' }).state).toBe('idle')
  })

  it('carries the unseen count, whole and not negative, and what waits elsewhere', () => {
    expect(presenceOf({ ...base, unseen: 3.7, needsYou: true })).toEqual({ state: 'idle', unseen: 3, needsYou: true })
    expect(presenceOf({ ...base, unseen: -2 }).unseen).toBe(0)
    expect(presenceOf({ ...base, unseen: NaN }).unseen).toBe(0)
  })
})

describe('presenceKey', () => {
  it('differs exactly when a field does', () => {
    const a = presenceOf(base)
    expect(presenceKey(a)).toBe(presenceKey({ ...a }))
    expect(presenceKey(a)).not.toBe(presenceKey({ ...a, unseen: 1 }))
    expect(presenceKey(a)).not.toBe(presenceKey({ ...a, needsYou: true }))
    expect(presenceKey(a)).not.toBe(presenceKey({ ...a, state: 'think' }))
  })
})

describe('unseenBadge', () => {
  it('shows nothing at 0 and caps at 99+', () => {
    expect(unseenBadge(0)).toBe('')
    expect(unseenBadge(1)).toBe('1')
    expect(unseenBadge(99)).toBe('99')
    expect(unseenBadge(100)).toBe('99+')
  })
})
