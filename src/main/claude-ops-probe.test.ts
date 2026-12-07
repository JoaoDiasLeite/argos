import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { _resetClaudeOpsProbe, claudeSupportsOpsTools, type HelpRunner } from './claude-ops-probe'

const HELP_NEW = 'Usage: claude [options]\n  --tools <tools...>                    Built-in tools to make available\n'
const HELP_OLD = 'Usage: claude [options]\n  --allowedTools, --allowed-tools <tools...>\n'

/** A fake `claude --help` that answers from `answers` in turn and counts its calls. */
function runner(...answers: (string | null)[]): HelpRunner & { calls: Record<string, string>[] } {
  const calls: Record<string, string>[] = []
  const run = (async (env: Record<string, string>) => {
    calls.push(env)
    return answers[Math.min(calls.length - 1, answers.length - 1)]
  }) as HelpRunner & { calls: Record<string, string>[] }
  run.calls = calls
  return run
}

let dir: string
beforeEach(() => {
  _resetClaudeOpsProbe()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'argos-probe-'))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('claudeSupportsOpsTools', () => {
  it('asks the CLI named by CLAUDE_BIN, with the env it was given', async () => {
    const run = runner(HELP_NEW)
    expect(await claudeSupportsOpsTools('claude', { PATH: '/x' }, run)).toBe(true)
    expect(run.calls[0]).toEqual({ PATH: '/x', CLAUDE_BIN: 'claude' })
  })

  it('says no for a CLI without --tools, and for one that could not be asked', async () => {
    expect(await claudeSupportsOpsTools('claude', {}, runner(HELP_OLD))).toBe(false)
    expect(await claudeSupportsOpsTools('claude', {}, runner(null))).toBe(false)
    expect(await claudeSupportsOpsTools('claude', {}, (async () => Promise.reject(new Error('spawn'))) as HelpRunner)).toBe(false)
  })

  it('remembers a yes, but asks again after a no, so an update is seen without a restart', async () => {
    const run = runner(HELP_OLD, HELP_NEW, HELP_OLD)
    expect(await claudeSupportsOpsTools('claude', {}, run)).toBe(false)
    expect(await claudeSupportsOpsTools('claude', {}, run)).toBe(true)
    expect(await claudeSupportsOpsTools('claude', {}, run)).toBe(true)
    expect(run.calls.length).toBe(2)
  })

  it('asks again when the binary file changes', async () => {
    const bin = path.join(dir, 'claude.cmd')
    fs.writeFileSync(bin, 'v1')
    fs.utimesSync(bin, new Date(1_000_000), new Date(1_000_000))
    const run = runner(HELP_NEW, HELP_OLD)
    expect(await claudeSupportsOpsTools(bin, {}, run)).toBe(true)
    expect(await claudeSupportsOpsTools(bin, {}, run)).toBe(true)
    expect(run.calls.length).toBe(1)
    fs.utimesSync(bin, new Date(2_000_000), new Date(2_000_000))
    expect(await claudeSupportsOpsTools(bin, {}, run)).toBe(false)
  })
})
