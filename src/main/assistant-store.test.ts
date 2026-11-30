import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { createAssistantStore } from './assistant-store'
import { FACTS_MAX, type SavedTurn } from './assistant-store-pure'

let dir: string
let now: number
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'argos-assistant-store-'))
  now = new Date(2026, 10, 30, 10, 0).getTime()
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const store = () => createAssistantStore(dir, () => now)
const convDir = () => path.join(dir, 'conversations')
const readJson = (p: string): Record<string, unknown> => JSON.parse(fs.readFileSync(p, 'utf-8'))

const turn = (over: Partial<SavedTurn> = {}): SavedTurn => ({
  id: 'turn_a',
  conversationId: 'conv_a',
  at: now,
  question: 'What is running?',
  answer: 'Nothing is running.',
  model: 'claude-sonnet-5-5',
  lookups: ['sprints'],
  costUsd: 0.01,
  ...over
})

describe('conversations', () => {
  it('saves a turn into its day file, with the listed fields only', () => {
    const s = store()
    expect(s.appendTurn({ ...turn(), secret: 'x' } as SavedTurn, 30)).toBe(true)
    const file = readJson(path.join(convDir(), '2026-11-30.json'))
    expect(Object.keys(file).sort()).toEqual(['day', 'turns', 'v'])
    const turns = file.turns as Record<string, unknown>[]
    expect(turns).toHaveLength(1)
    expect(Object.keys(turns[0]).sort()).toEqual(['answer', 'at', 'conversationId', 'costUsd', 'id', 'lookups', 'model', 'question'])
  })

  it('lists and reads conversations across days', () => {
    const s = store()
    const yesterday = new Date(2026, 10, 29, 23, 55).getTime()
    s.appendTurn(turn({ id: 't1', at: yesterday }), 30)
    s.appendTurn(turn({ id: 't2' }), 30)
    s.appendTurn(turn({ id: 't3', conversationId: 'conv_b', at: now + 1000 }), 30)
    expect(s.listDays()).toEqual(['2026-11-30', '2026-11-29'])
    expect(s.getConversation('conv_a').map((t) => t.id)).toEqual(['t1', 't2'])
    expect(s.getConversation('../conversations')).toEqual([])
    expect(s.getConversation('conv_none')).toEqual([])
    const h = s.history()
    expect(h.days).toHaveLength(1)
    expect(h.days[0].conversations.map((c) => [c.id, c.turns])).toEqual([
      ['conv_b', 1],
      ['conv_a', 2]
    ])
  })

  it('prunes past retention after an append, corrupt copies of old days included', () => {
    fs.mkdirSync(convDir(), { recursive: true })
    fs.writeFileSync(path.join(convDir(), '2026-10-01.json'), JSON.stringify({ v: 1, day: '2026-10-01', turns: [] }))
    fs.writeFileSync(path.join(convDir(), '2026-10-01.json.corrupt-5'), 'old words')
    fs.writeFileSync(path.join(convDir(), '2026-11-01.json'), JSON.stringify({ v: 1, day: '2026-11-01', turns: [] }))
    store().appendTurn(turn(), 30)
    expect(fs.readdirSync(convDir()).sort()).toEqual(['2026-11-01.json', '2026-11-30.json'])
  })

  it('prune with no folder does nothing and creates nothing', () => {
    expect(store().prune(30)).toEqual([])
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('tolerates a corrupt day file: kept aside, read as empty, then replaced', () => {
    fs.mkdirSync(convDir(), { recursive: true })
    const p = path.join(convDir(), '2026-11-30.json')
    fs.writeFileSync(p, '{"v": 1, "day": "2026-11-30", "tur')
    const s = store()
    expect(s.history()).toEqual({ days: [] })
    expect(s.appendTurn(turn(), 30)).toBe(true)
    expect((readJson(p).turns as unknown[]).length).toBe(1)
    expect(fs.readdirSync(convDir()).some((n) => n.startsWith('2026-11-30.json.corrupt-'))).toBe(true)
  })

  it('drops malformed turns of a file and keeps the rest', () => {
    fs.mkdirSync(convDir(), { recursive: true })
    fs.writeFileSync(
      path.join(convDir(), '2026-11-30.json'),
      JSON.stringify({ v: 1, day: '2026-11-30', turns: [turn(), { id: 'x' }, 'junk'] })
    )
    expect(store().getConversation('conv_a')).toHaveLength(1)
  })
})

describe('facts', () => {
  it('adds, lists and deletes', () => {
    const s = store()
    const r = s.addFact('Nexus is the client\nstaging')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.fact.text).toBe('Nexus is the client staging')
    expect(r.fact.id).toMatch(/^fact_/)
    expect(s.listFacts()).toEqual([r.fact])
    expect(s.deleteFact(r.fact.id)).toBe(true)
    expect(s.deleteFact(r.fact.id)).toBe(false)
    expect(s.listFacts()).toEqual([])
  })

  it('caps at 50', () => {
    const s = store()
    for (let i = 0; i < FACTS_MAX; i++) expect(s.addFact(`fact ${i}`).ok).toBe(true)
    expect(s.addFact('one more')).toEqual({ ok: false, reason: 'full' })
    expect(s.listFacts()).toHaveLength(FACTS_MAX)
  })

  it('tolerates a corrupt facts file', () => {
    fs.writeFileSync(path.join(dir, 'facts.json'), 'not json')
    const s = store()
    expect(s.listFacts()).toEqual([])
    expect(s.addFact('a fact').ok).toBe(true)
    expect(s.listFacts().map((f) => f.text)).toEqual(['a fact'])
  })
})

describe('usage and forget', () => {
  it('tallies usage', () => {
    const s = store()
    s.addUsage('2026-11-30', 'sonnet', 0.5)
    s.addUsage('2026-11-30', 'sonnet', 0.25)
    expect(s.usage()).toEqual([{ day: '2026-11-30', questions: 2, costUsd: 0.75, byModel: { sonnet: { questions: 2, costUsd: 0.75 } } }])
    expect(s.usageFile().days['2026-11-30'].costUsd).toBe(0.75)
  })

  it('tolerates a corrupt usage file', () => {
    fs.writeFileSync(path.join(dir, 'usage.json'), '{"v":1,"days":')
    const s = store()
    expect(s.usage()).toEqual([])
    s.addUsage('2026-11-30', 'sonnet', 0.1)
    expect(s.usage()[0].questions).toBe(1)
  })

  it('forget all deletes conversations and facts, their copies too, and keeps usage', () => {
    const s = store()
    s.appendTurn(turn(), 30)
    s.addFact('a fact')
    s.addUsage('2026-11-30', 'sonnet', 0.1)
    fs.writeFileSync(path.join(dir, 'facts.json.corrupt-1'), 'old fact')
    fs.writeFileSync(path.join(convDir(), '2026-11-29.json.corrupt-1'), 'old words')
    s.forgetAll()
    expect(fs.readdirSync(dir)).toEqual(['usage.json'])
    expect(s.history()).toEqual({ days: [] })
    expect(s.listFacts()).toEqual([])
    expect(s.usage()[0].costUsd).toBe(0.1)
    // And it keeps working after.
    expect(s.appendTurn(turn(), 30)).toBe(true)
  })
})
