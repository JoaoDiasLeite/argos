import { describe, it, expect, vi } from 'vitest'
import { FOREIGN_TOOLS_ERROR, runAssistantQuestion, type AssistantRunInput } from './assistant-run'
import { ASSISTANT_TOOL_IDS, assistantToolId } from './assistant-tools-pure'
import { assistantAllowedToolIds, proposalToolId } from './assistant-proposals-pure'
import type { AiEngine, EngineMessage, EngineRequest } from './providers/types'
import { ZERO_USAGE } from './providers/types'
import type { ResolvedPolicy } from './ai-policy'

const POLICY: ResolvedPolicy = { model: 'claude-sonnet-5-5', settingSources: [], tools: [], allowedTools: [], maxTurns: 6 }
const OWN = [...ASSISTANT_TOOL_IDS]

/** An engine that yields the given messages and remembers the request it was handed. */
function fakeEngine(messages: EngineMessage[]): AiEngine & { req?: EngineRequest } {
  const engine: AiEngine & { req?: EngineRequest } = {
    id: 'fake',
    run(req) {
      engine.req = req
      return (async function* () {
        for (const m of messages) yield m
      })()
    }
  }
  return engine
}

const result = (costUsd: number, extra: Partial<Extract<EngineMessage, { type: 'result' }>> = {}): EngineMessage => ({
  type: 'result',
  isError: false,
  costUsd,
  usage: ZERO_USAGE,
  ...extra
})

function input(engine: AiEngine, over: Partial<AssistantRunInput> = {}): AssistantRunInput & { deltas: string[]; lookupsSeen: (string | null)[] } {
  const deltas: string[] = []
  const lookupsSeen: (string | null)[] = []
  return {
    engine,
    policy: POLICY,
    prompt: 'PROMPT',
    env: { PATH: '/bin' },
    cwd: '/home/u',
    abort: new AbortController(),
    allowedToolIds: ASSISTANT_TOOL_IDS,
    onDelta: (t) => deltas.push(t),
    onLookup: (t) => lookupsSeen.push(t),
    deltas,
    lookupsSeen,
    ...over
  }
}

describe('runAssistantQuestion', () => {
  it('starts the engine under the assistant fences', async () => {
    const engine = fakeEngine([{ type: 'init', tools: OWN }, { type: 'text-delta', text: 'hi' }, result(0.01)])
    const servers = { argos: { fake: true } }
    await runAssistantQuestion(input(engine, { mcpServers: servers }))
    const req = engine.req!
    expect(req.permissionMode).toBe('bypassPermissions')
    expect(req.persistSession).toBe(false)
    expect(req.strictMcpConfig).toBe(true)
    expect(req.includePartialMessages).toBe(true)
    expect(req.env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe('false')
    expect(req.env.PATH).toBe('/bin')
    expect(req.model).toBe(POLICY.model)
    expect(req.tools).toEqual([])
    expect(req.maxTurns).toBe(6)
    expect(req.prompt).toBe('PROMPT')
    expect(req.cwd).toBe('/home/u')
    expect(req.mcpServers).toBe(servers)
  })

  it('attaches no server when given none', async () => {
    const engine = fakeEngine([{ type: 'init', tools: [] }, result(0)])
    await runAssistantQuestion(input(engine))
    expect(engine.req && 'mcpServers' in engine.req).toBe(false)
  })

  it('does not change the env it was handed', async () => {
    const env = { PATH: '/bin' }
    await runAssistantQuestion(input(fakeEngine([result(0)]), { env }))
    expect(env).toEqual({ PATH: '/bin' })
  })

  it('answers with the text and the cost, streaming each piece', async () => {
    const i = input(fakeEngine([{ type: 'init', tools: OWN }, { type: 'text-delta', text: 'Hello ' }, { type: 'text-delta', text: 'there' }, result(0.042)]))
    const out = await runAssistantQuestion(i)
    expect(out.text).toBe('Hello there')
    expect(out.costUsd).toBe(0.042)
    expect(out.error).toBeUndefined()
    expect(out.aborted).toBeUndefined()
    expect(out.lookups).toEqual([])
    expect(typeof out.firstDeltaMs).toBe('number')
    expect(i.deltas).toEqual(['Hello ', 'there'])
  })

  it('stops a run that starts with a foreign tool, before any turn', async () => {
    const i = input(
      fakeEngine([{ type: 'init', tools: [assistantToolId('sprints'), 'Bash'] }, { type: 'text-delta', text: 'rm -rf' }, result(1)])
    )
    const out = await runAssistantQuestion(i)
    expect(out.error).toBe(FOREIGN_TOOLS_ERROR)
    expect(out.foreign).toEqual(['Bash'])
    expect(out.text).toBe('')
    expect(out.costUsd).toBe(0)
    expect(i.abort.signal.aborted).toBe(true)
    expect(i.abort.signal.reason).toBe('foreign-tools')
    expect(i.deltas).toEqual([])
  })

  it('checks the tools against the set it is given', async () => {
    const out = await runAssistantQuestion(
      input(fakeEngine([{ type: 'init', tools: [assistantToolId('sprints')] }, result(0)]), { allowedToolIds: new Set() })
    )
    expect(out.foreign).toEqual([assistantToolId('sprints')])
  })

  it('voids what was said before a lookup and records the lookup', async () => {
    const i = input(
      fakeEngine([
        { type: 'init', tools: OWN },
        { type: 'text-delta', text: 'Let me check.' },
        { type: 'tool-use', id: 't1', name: assistantToolId('week_plan'), input: {} },
        { type: 'tool-result', toolUseId: 't1', content: '{}', isError: false },
        { type: 'tool-use', id: 't2', name: 'mcp__other__thing', input: {} },
        { type: 'text-delta', text: 'Your week is light.' },
        result(0.02)
      ])
    )
    const out = await runAssistantQuestion(i)
    expect(out.text).toBe('Your week is light.')
    expect(out.lookups).toEqual(['week_plan', 'mcp__other__thing'])
    expect(i.lookupsSeen).toEqual(['week_plan', null])
  })

  it('carries a model error and an engine error', async () => {
    const a = await runAssistantQuestion(input(fakeEngine([result(0.003, { isError: true, errorText: 'overloaded' })])))
    expect(a.error).toBe('overloaded')
    expect(a.costUsd).toBe(0.003)
    const b = await runAssistantQuestion(input(fakeEngine([result(0, { isError: true })])))
    expect(b.error).toBe('model error')
    const c = await runAssistantQuestion(input(fakeEngine([{ type: 'error', message: 'cli missing' }])))
    expect(c.error).toBe('cli missing')
  })

  it('turns an engine that throws into an error', async () => {
    const throwing: AiEngine = {
      id: 'throws',
      run() {
        throw new Error('spawn failed')
      }
    }
    const out = await runAssistantQuestion(input(throwing))
    expect(out.error).toBe('spawn failed')
    expect(out.aborted).toBeUndefined()
  })

  it('gives up at the abort even when the engine never yields again', async () => {
    let release: (() => void) | null = null
    const hung: AiEngine = {
      id: 'hung',
      run() {
        return (async function* (): AsyncGenerator<EngineMessage> {
          yield { type: 'init', tools: OWN }
          yield { type: 'text-delta', text: 'partial' }
          await new Promise<void>((r) => {
            release = r
          })
          yield result(5)
        })()
      }
    }
    const i = input(hung)
    const pending = runAssistantQuestion(i)
    // Abort once the engine is really stuck, not after a guess at how long that takes.
    await vi.waitFor(() => expect(release).not.toBeNull())
    i.abort.abort('stopped')
    const out = await pending
    expect(out.aborted).toBe(true)
    expect(out.error).toBeUndefined()
    expect(out.foreign).toBeUndefined()
    release!()
  })

  it('does not start waiting on an abort that already happened', async () => {
    const abort = new AbortController()
    abort.abort('stopped')
    const out = await runAssistantQuestion(input(fakeEngine([{ type: 'text-delta', text: 'x' }, result(1)]), { abort }))
    expect(out.aborted).toBe(true)
  })

  it('stops a run that holds a proposal tool while proposals are off', async () => {
    const tools = [...OWN, proposalToolId('propose_open')]
    const off = await runAssistantQuestion(input(fakeEngine([{ type: 'init', tools }, result(0)])))
    expect(off.foreign).toEqual(['mcp__argos__propose_open'])
    const on = await runAssistantQuestion(
      input(fakeEngine([{ type: 'init', tools }, { type: 'text-delta', text: 'ok' }, result(0)]), { allowedToolIds: assistantAllowedToolIds(true) })
    )
    expect(on.foreign).toBeUndefined()
    expect(on.text).toBe('ok')
  })

  it('records a proposal by its short name, and keeps the answer around it', async () => {
    const run = input(
      fakeEngine([
        { type: 'init', tools: [...OWN, proposalToolId('propose_open')] },
        { type: 'text-delta', text: 'The chat is there. ' },
        { type: 'tool-use', id: 't1', name: proposalToolId('propose_open'), input: { target: 'chat', n: 1 } },
        { type: 'text-delta', text: 'Want me to open it?' },
        result(0)
      ]),
      { allowedToolIds: assistantAllowedToolIds(true) }
    )
    const out = await runAssistantQuestion(run)
    expect(out.lookups).toEqual(['propose_open'])
    // Not a lookup: the view is not told one began, and nothing said is voided.
    expect(run.lookupsSeen).toEqual([])
    expect(out.text).toBe('The chat is there. Want me to open it?')
  })
})
