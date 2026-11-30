import type { query as QueryFn } from '@anthropic-ai/claude-agent-sdk'
import { sdkExecutable } from '../sdk-exe'
import { buildClaudeSdkOptions } from './claude-options-pure'
import type { AiEngine, EngineMessage, EngineRequest } from './types'

/**
 * Claude engine — wraps the Agent SDK `query()`.
 *
 * The SDK ships as ESM, so it must be reached via a runtime dynamic import that
 * survives CommonJS transpilation (a bare `import()` would be rewritten to
 * `require()` and throw). This mirrors the loader that previously lived inline in
 * index.ts / scheduler.ts — now centralized here as the single SDK entry point.
 */
const dynamicImport = new Function('specifier', 'return import(specifier)') as (
  s: string
) => Promise<unknown>

type ClaudeSdk = typeof import('@anthropic-ai/claude-agent-sdk')

let sdk: ClaudeSdk | null = null

/** The SDK module itself, for the callers that need more of it than `query` (the
 *  assistant's in-process tool server). Loaded once. */
export async function loadClaudeSdk(): Promise<ClaudeSdk> {
  if (!sdk) sdk = (await dynamicImport('@anthropic-ai/claude-agent-sdk')) as ClaudeSdk
  return sdk
}

/** Hands in the SDK module already loaded, for a runner where the dynamic import above
 *  cannot work (the assistant eval, under vitest, imports the SDK itself). */
export function provideClaudeSdk(module: ClaudeSdk): void {
  sdk = module
}

async function getQuery(): Promise<typeof QueryFn> {
  return (await loadClaudeSdk()).query
}

/**
 * This is the one place that knows the Claude Agent SDK's message shape — content
 * blocks split across `assistant`/`user` message types, `stream_event` deltas,
 * `result` usage fields. Everything else in the app consumes the neutral
 * `EngineMessage` union instead.
 */
/** What the mapping carries from one message to the next within a run. */
export interface MapState {
  value: boolean
  /** The error code of the last assistant message the CLI wrote for a failed API call
   *  (SDKAssistantMessageError: 'authentication_failed', 'rate_limit', ...). */
  errorCode?: string
}

export function* mapSdkMessage(message: any, sawPartial: MapState): Iterable<EngineMessage> {
  switch (message.type) {
    case 'system': {
      if (message.subtype === 'init') {
        yield { type: 'init', sessionId: message.session_id, tools: message.tools ?? [] }
      }
      break
    }

    case 'stream_event': {
      const ev = message.event
      if (!ev) break
      if (ev.type === 'content_block_delta') {
        if (ev.delta?.type === 'text_delta' && ev.delta.text) {
          sawPartial.value = true
          yield { type: 'text-delta', text: ev.delta.text }
        } else if (ev.delta?.type === 'thinking_delta' && ev.delta.thinking) {
          sawPartial.value = true
          yield { type: 'thinking-delta', text: ev.delta.thinking }
        }
      }
      break
    }

    case 'assistant': {
      const content = message.message?.content ?? []
      // A failed API call (signed out, a plan limit, an outage) comes back as an assistant
      // message the CLI writes itself, its text the error ("Not logged in · Please run
      // /login"). That text is not an answer: it is kept for the result, not streamed. A
      // reply cut at max_output_tokens is a real answer and goes through as one.
      if (typeof message.error === 'string' && message.error !== 'max_output_tokens') {
        sawPartial.errorCode = message.error
        break
      }
      for (const block of content) {
        if (block.type === 'tool_use') {
          yield { type: 'tool-use', id: block.id, name: block.name, input: block.input }
        } else if (!sawPartial.value && block.type === 'text' && block.text) {
          // No partials available for this run — emit the full text once.
          yield { type: 'text-delta', text: block.text }
        } else if (!sawPartial.value && block.type === 'thinking' && block.thinking) {
          yield { type: 'thinking-delta', text: block.thinking }
        }
      }
      break
    }

    case 'user': {
      const content = message.message?.content ?? []
      for (const block of content) {
        if (block.type === 'tool_result') {
          const text =
            typeof block.content === 'string'
              ? block.content
              : Array.isArray(block.content)
                ? block.content.map((c: any) => c.text ?? '').join('')
                : ''
          yield {
            type: 'tool-result',
            toolUseId: block.tool_use_id,
            content: text.slice(0, 50000),
            isError: !!block.is_error
          }
        }
      }
      break
    }

    case 'result': {
      yield {
        type: 'result',
        sessionId: message.session_id,
        // A 'success' result can still be an error: the CLI reports a failed API call as a
        // finished turn with is_error set and the error as its result.
        isError: message.subtype !== 'success' || message.is_error === true,
        errorText:
          message.subtype !== 'success' || message.is_error === true
            ? message.result || (Array.isArray(message.errors) && message.errors.join('; ')) || message.subtype
            : undefined,
        ...(sawPartial.errorCode ? { errorCode: sawPartial.errorCode } : {}),
        costUsd: message.total_cost_usd ?? 0,
        usage: {
          inputTokens: message.usage?.input_tokens ?? 0,
          outputTokens: message.usage?.output_tokens ?? 0,
          cacheReadTokens: message.usage?.cache_read_input_tokens ?? 0,
          cacheCreationTokens: message.usage?.cache_creation_input_tokens ?? 0
        }
      }
      break
    }
  }
}

export const claudeEngine: AiEngine = {
  id: 'claude',
  async *run(req: EngineRequest) {
    const query = await getQuery()

    const options = buildClaudeSdkOptions(req, sdkExecutable())

    const stream = query({ prompt: req.prompt, options })
    const sawPartial: MapState = { value: false }
    for await (const message of stream) {
      yield* mapSdkMessage(message, sawPartial)
    }
  }
}
