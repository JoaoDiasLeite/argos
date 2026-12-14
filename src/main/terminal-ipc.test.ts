/**
 * terminal:create as a window reaches it over IPC, for an ops terminal: the real handler of
 * terminal-ipc.ts behind the app's trust guard (test-support/ipc-harness.ts). No pty is
 * ever started: terminal.ts is a fake that records what it was asked to launch.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'

const { dir, created } = vi.hoisted(() => {
  const fs = require('fs') as typeof import('fs')
  const path = require('path') as typeof import('path')
  const os = require('os') as typeof import('os')
  return {
    dir: fs.mkdtempSync(path.join(os.tmpdir(), 'argos-terminal-ipc-')),
    /** What each createTerminal call was handed. */
    created: [] as { id: string; opts: { ops?: { env: Record<string, string>; mcpConfigPath: string } } }[]
  }
})

vi.mock('electron', async () => (await import('./test-support/ipc-harness')).fakeElectron({ userData: dir }))
vi.mock('./main-window', async () => ({
  ...(await import('./test-support/ipc-harness')).fakeMainWindow(),
  flagAttention: () => undefined,
  updateRunIndicators: () => undefined
}))
vi.mock('./chat-popout', () => ({ refreshPopoutTitle: () => undefined }))
vi.mock('./labs', () => ({ isLabsOn: () => false }))
vi.mock('./terminal', () => ({
  busyTerminals: () => [],
  waitingTerminals: () => [],
  createTerminal: async (id: string, opts: (typeof created)[number]['opts']) => {
    created.push({ id, opts })
    return { ok: true, shell: 'pwsh' }
  },
  writeTerminal: () => undefined,
  resizeTerminal: () => undefined,
  killTerminal: () => undefined,
  listTerminals: () => [],
  startCliInTerminal: () => undefined,
  agyModeForTerminal: () => undefined,
  setTerminalSecretHintSink: () => undefined,
  terminalSendSecret: async () => ({ ok: false })
}))

import { invoke } from './test-support/ipc-harness'
import { registerTerminalIpc } from './terminal-ipc'

const opsDir = path.join(dir, 'ops-mcp')
const ENV = { ARGOS_OPS_PIPE: 'pipe', ARGOS_OPS_TOKEN: 'token', MCP_TOOL_TIMEOUT: '1800000' }

beforeAll(() => {
  registerTerminalIpc({
    endTerminalOps: (async () => undefined) as never,
    liveOpsFor: () => undefined,
    forgetTerminalAlert: () => undefined,
    companionTerminalIdle: () => undefined,
    sessionsDir: () => dir
  })
})

beforeEach(() => {
  created.length = 0
})

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('an ops terminal relayed by a window', () => {
  it('launches with the config main wrote for it, and only the ops env', async () => {
    const config = path.join(opsDir, 't1', 'run-1', 'claude.json')
    const r = await invoke('terminal:create', 't1', { cols: 80, rows: 24, ops: { env: { ...ENV, SOMETHING_ELSE: 'x' }, mcpConfigPath: config } })
    expect(r).toMatchObject({ ok: true })
    expect(created).toHaveLength(1)
    expect(created[0].opts.ops).toEqual({ env: ENV, mcpConfigPath: config, onBase: false })
  })

  it('is refused, and nothing is launched, with a config main did not write for it', async () => {
    for (const mcpConfigPath of [path.join(opsDir, 't2', 'run-1', 'claude.json'), path.join(dir, 'other.json')]) {
      const r = await invoke('terminal:create', 't1', { cols: 80, rows: 24, ops: { env: ENV, mcpConfigPath } })
      expect(r).toMatchObject({ ok: false })
    }
    expect(created).toEqual([])
  })

  it('leaves a terminal with no ops launch as it was', async () => {
    const r = await invoke('terminal:create', 't3', { cols: 80, rows: 24, cwd: dir })
    expect(r).toMatchObject({ ok: true })
    expect(created[0].opts.ops).toBeUndefined()
  })
})
