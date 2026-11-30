import { describe, expect, it } from 'vitest'
import {
  NOTICES_KEPT,
  foldNotices,
  markSeen,
  observedKey,
  toSay,
  unseenCount,
  waitKind,
  withFollowUps,
  type Notice,
  type Observed,
  type ObservedItem
} from './assistant-notices-pure'

const item = (id: string, waiting: ObservedItem['waiting'] = null, name = id): ObservedItem => ({ id, name, waiting })
const obs = (o: Partial<Observed> = {}): Observed => ({ interventions: [], chats: [], onScreen: [], followed: null, ...o })
const fold = (prev: Observed, next: Observed, list: readonly Notice[] = [], now = 1000): readonly Notice[] =>
  foldNotices(list, prev, next, now)

describe('waitKind', () => {
  it('reads an approval before an operator request, and a plan as a plan', () => {
    expect(waitKind('a', [{ appSessionId: 'a', ops: { tool: 'run' } }], [{ appSessionId: 'a' }], false)).toBe('approval')
    expect(waitKind('a', [{ appSessionId: 'a', ops: { tool: 'plan' } }], [], false)).toBe('plan')
    expect(waitKind('a', [{ appSessionId: 'a' }], [], false)).toBe('approval')
    expect(waitKind('a', [], [{ appSessionId: 'a' }], false)).toBe('ask')
  })

  it('falls back to the terminal prompt, else nothing', () => {
    expect(waitKind('a', [{ appSessionId: 'b' }], [], true)).toBe('input')
    expect(waitKind('a', [], [], false)).toBeNull()
  })
})

describe('withFollowUps', () => {
  const ended = (): readonly Notice[] => fold(obs({ interventions: [item('opsterm_a', null, 'web-01')] }), obs(), [], 1000)

  it('upgrades the notice it was asked for, and the fold keeps the flag', () => {
    const list = withFollowUps(ended(), 'intervention:opsterm_a:ended', 1000)
    expect(list[0].followUps).toBe(true)
    // Another observation changes nothing; seen or not, the flag stays.
    const same = obs({ chats: [item('c1')] })
    expect(fold(same, same, list)).toBe(list)
    expect(markSeen(list)[0].followUps).toBe(true)
    const after = fold(obs({ chats: [item('c1')] }), obs(), list, 2000)
    expect(after.find((n) => n.key === 'intervention:opsterm_a:ended')?.followUps).toBe(true)
  })

  it('is ignored when the notice under that key is another one by now', () => {
    const list = ended()
    // The same key was replaced by a newer end while main was answering.
    const newer = fold(obs({ interventions: [item('opsterm_a', null, 'web-01')] }), obs(), list, 5000)
    expect(withFollowUps(newer, 'intervention:opsterm_a:ended', 1000)).toBe(newer)
    expect(newer[0].followUps).toBeUndefined()
    // Or it is gone, or the key is not there.
    expect(withFollowUps([], 'intervention:opsterm_a:ended', 1000)).toEqual([])
    expect(withFollowUps(list, 'intervention:opsterm_b:ended', 1000)).toBe(list)
  })
})

describe('foldNotices', () => {
  it('says nothing when nothing changed', () => {
    const o = obs({ chats: [item('c1')], interventions: [item('opsterm_a', 'approval')] })
    const list: Notice[] = []
    expect(fold(o, o, list)).toBe(list)
  })

  it('notices a chat that starts waiting, with what it waits on', () => {
    const [n] = fold(obs({ chats: [item('c1', null, 'Fix the build')] }), obs({ chats: [item('c1', 'approval', 'Fix the build')] }))
    expect(n).toMatchObject({ key: 'chat:c1:needs-you', kind: 'needs-you', waiting: 'approval', name: 'Fix the build', seen: false, at: 1000 })
  })

  it('notices a chat first seen already waiting', () => {
    expect(fold(obs(), obs({ chats: [item('c1', 'input')] }))).toHaveLength(1)
  })

  it('notices a chat that stops working, by the name it had', () => {
    const [n] = fold(obs({ chats: [item('c1', null, 'Fix the build')] }), obs())
    expect(n).toMatchObject({ key: 'chat:c1:ended', kind: 'ended', name: 'Fix the build' })
    expect(n.waiting).toBeUndefined()
  })

  it('does not call a chat ended when it goes from working to waiting, or is answered', () => {
    const toWaiting = fold(obs({ chats: [item('c1')] }), obs({ chats: [item('c1', 'input')] }))
    expect(toWaiting.map((n) => n.kind)).toEqual(['needs-you'])
    expect(fold(obs({ chats: [item('c1', 'input')] }), obs())).toEqual([])
  })

  it('calls an intervention ended when it leaves the list, even from waiting', () => {
    const [n] = fold(obs({ interventions: [item('opsterm_a', 'approval', 'web-01')] }), obs())
    expect(n).toMatchObject({ key: 'intervention:opsterm_a:ended', subject: 'intervention', name: 'web-01' })
  })

  it('leaves out what the orb itself shows: the intervention it follows', () => {
    // It starts waiting, and the orb turns to it.
    expect(
      fold(
        obs({ interventions: [item('opsterm_a'), item('opsterm_b')], followed: 'opsterm_b' }),
        obs({ interventions: [item('opsterm_a', 'plan'), item('opsterm_b')], followed: 'opsterm_a' })
      )
    ).toEqual([])
    // Another one starts waiting while the orb stays on the first.
    const other = fold(
      obs({ interventions: [item('opsterm_a', 'ask'), item('opsterm_b')], followed: 'opsterm_a' }),
      obs({ interventions: [item('opsterm_a', 'ask'), item('opsterm_b', 'approval')], followed: 'opsterm_a' })
    )
    expect(other.map((n) => n.key)).toEqual(['intervention:opsterm_b:needs-you'])
    // The only one ends: at rest the orb says how it went.
    expect(fold(obs({ interventions: [item('opsterm_a')], followed: 'opsterm_a' }), obs())).toEqual([])
  })

  it('says the followed intervention ended when the orb moves on to another', () => {
    const list = fold(
      obs({ interventions: [item('opsterm_a', 'approval', 'web-01'), item('opsterm_b')], followed: 'opsterm_a' }),
      obs({ interventions: [item('opsterm_b')], followed: 'opsterm_b' })
    )
    expect(list.map((n) => n.key)).toEqual(['intervention:opsterm_a:ended'])
    expect(toSay(list)).toHaveLength(1)
    expect(unseenCount(list)).toBe(1)
  })

  it('says nothing of what is on screen, before or after', () => {
    expect(fold(obs({ chats: [item('c1')], onScreen: ['c1'] }), obs())).toEqual([])
    expect(fold(obs({ chats: [item('c1')] }), obs({ chats: [item('c1', 'input')], onScreen: ['c1'] }))).toEqual([])
    expect(fold(obs({ interventions: [item('opsterm_a')], onScreen: ['opsterm_a'] }), obs())).toEqual([])
  })

  it('replaces an unseen notice of the same key instead of adding one', () => {
    const working = obs({ chats: [item('c1')] })
    const first = fold(working, obs())
    const replaced = fold(working, obs(), first, 1500)
    expect(replaced).toHaveLength(1)
    expect(replaced[0].at).toBe(1500)
    // The busy signal flaps: working again drops the unseen "ended", the real end adds one.
    const again = fold(obs(), working, first, 2000)
    expect(again).toEqual([])
    const second = fold(working, obs(), again, 3000)
    expect(second).toHaveLength(1)
    expect(second[0].at).toBe(3000)
  })

  it('drops an unseen "needs you" once the thing no longer waits', () => {
    const waiting = obs({ chats: [item('c1', 'approval')] })
    const list = fold(obs({ chats: [item('c1')] }), waiting)
    expect(fold(waiting, waiting, list)).toBe(list)
    expect(fold(waiting, obs({ chats: [item('c1')] }), list)).toEqual([])
  })

  it('keeps a seen notice as history, whatever happens next', () => {
    const waiting = obs({ chats: [item('c1', 'approval')] })
    const seen = markSeen(fold(obs({ chats: [item('c1')] }), waiting))
    const after = fold(waiting, obs({ chats: [item('c1')] }), seen)
    expect(after).toHaveLength(1)
    expect(after[0].seen).toBe(true)
  })

  it('names things on one clipped line', () => {
    const [n] = fold(obs({ chats: [item('c1', null, `a\n  b ${'x'.repeat(200)}`)] }), obs())
    expect(n.name.startsWith('a b x')).toBe(true)
    expect(n.name).toHaveLength(60)
  })

  it('keeps the latest notices only', () => {
    let list: readonly Notice[] = []
    for (let i = 0; i < NOTICES_KEPT + 5; i++) {
      list = fold(obs({ chats: [item(`c${i}`)] }), obs(), list, i)
    }
    expect(list).toHaveLength(NOTICES_KEPT)
    expect(list[list.length - 1].subjectId).toBe(`c${NOTICES_KEPT + 4}`)
  })

  it('carries nothing but the name and what happened', () => {
    const [n] = fold(obs({ chats: [item('c1', null, 'Deploy')] }), obs({ chats: [item('c1', 'approval', 'Deploy')] }))
    expect(Object.keys(n).sort()).toEqual(['at', 'key', 'kind', 'name', 'seen', 'subject', 'subjectId', 'waiting'])
  })
})

describe('seen', () => {
  it('counts the unseen and marks them', () => {
    const list = fold(obs({ interventions: [item('opsterm_a')], chats: [item('c1'), item('c2')] }), obs())
    expect(unseenCount(list)).toBe(3)
    expect(toSay(list)).toHaveLength(3)
    const seen = markSeen(list)
    expect(unseenCount(seen)).toBe(0)
    expect(toSay(seen)).toEqual([])
    expect(markSeen(seen)).toBe(seen)
  })
})

describe('observedKey', () => {
  it('is the same for the same observation and differs on any change', () => {
    const a = obs({ chats: [item('c1')], interventions: [item('opsterm_a', 'plan')], onScreen: ['x', 'c1'], followed: 'opsterm_a' })
    const same = obs({ chats: [item('c1')], interventions: [item('opsterm_a', 'plan')], onScreen: ['c1', 'x'], followed: 'opsterm_a' })
    expect(observedKey(a)).toBe(observedKey(same))
    expect(observedKey(a)).not.toBe(observedKey({ ...a, followed: null }))
    expect(observedKey(a)).not.toBe(observedKey({ ...a, chats: [item('c1', 'input')] }))
    expect(observedKey(a)).not.toBe(observedKey({ ...a, onScreen: ['c1'] }))
  })
})
