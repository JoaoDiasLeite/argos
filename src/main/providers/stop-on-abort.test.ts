/**
 * The Codex and Gemini engines as a stopped run sees them: the CLI is a fake child process
 * (nothing is ever started), and stopping the run must end the CLI and whatever it started,
 * not only the process Argos spawned.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { EventEmitter } from 'events'
import { PassThrough } from 'stream'

const { spawned } = vi.hoisted(() => ({
  spawned: [] as { command: string; args: string[]; child: ReturnType<typeof makeChild> }[]
}))

function makeChild(pid: number) {
  const child = Object.assign(new EventEmitter(), {
    pid,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kills: 0,
    kill: () => {
      child.kills++
      child.exit()
      return true
    },
    exit: () => {
      child.stdout.end()
      setImmediate(() => child.emit('close', null))
    }
  })
  return child
}

vi.mock('child_process', () => ({
  spawn: (command: string, args: string[]) => {
    const child = makeChild(1000 + spawned.length)
    spawned.push({ command, args, child })
    // The tree stop: every process of the CLI's tree ends, the CLI included.
    if (/taskkill/i.test(command)) for (const s of spawned) if (s.child !== child) s.child.exit()
    return child
  }
}))
vi.mock('./cli-resolve', () => ({
  forSpawn: (c: unknown) => c,
  resolveCodex: () => ({ command: 'node', prefixArgs: ['codex.js'] }),
  resolveGemini: () => ({ command: 'node', prefixArgs: ['gemini.js'] })
}))
vi.mock('./cost', () => ({ costFromTokens: () => 0 }))
vi.mock('../i18n', () => ({ t: (key: string) => key }))

import { codexEngine } from './codex'
import { geminiEngine } from './gemini'
import { collectText } from './collect'
import type { AiEngine } from './types'

beforeEach(() => {
  spawned.length = 0
})

describe.each([
  ['codex', codexEngine],
  ['gemini', geminiEngine]
] as [string, AiEngine][])('a stopped %s run', (_name, engine) => {
  it('ends the CLI and everything under it, and the run settles', async () => {
    const abort = new AbortController()
    const run = collectText(
      engine.run({ prompt: 'hello', cwd: process.cwd(), env: {}, abortController: abort, permissionMode: 'default' } as never)
    )
    await vi.waitFor(() => expect(spawned).toHaveLength(1))
    const cli = spawned[0]
    abort.abort('cancelled')
    await run
    if (process.platform === 'win32') {
      // The whole tree by pid, forced; the CLI's own process is not merely killed.
      const stop = spawned.find((s) => /taskkill/i.test(s.command))
      expect(stop?.args).toEqual(['/pid', String(cli.child.pid), '/T', '/F'])
      expect(cli.child.kills).toBe(0)
    } else {
      expect(cli.child.kills).toBe(1)
      expect(spawned).toHaveLength(1)
    }
  })

  it('starts nothing more once the run is over', async () => {
    const abort = new AbortController()
    const run = collectText(
      engine.run({ prompt: 'hello', cwd: process.cwd(), env: {}, abortController: abort, permissionMode: 'default' } as never)
    )
    await vi.waitFor(() => expect(spawned).toHaveLength(1))
    spawned[0].child.exit()
    await run
    abort.abort('cancelled')
    expect(spawned).toHaveLength(1)
    expect(spawned[0].child.kills).toBe(0)
  })
})
