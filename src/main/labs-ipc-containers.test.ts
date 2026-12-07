/**
 * Which IPC handlers in index.ts still wait for the experimental features, for containers.
 * index.ts needs electron and cannot be loaded here, so this reads it as text, as
 * conventions.test.ts does: a handler's body runs from its `ipcMain.handle('<channel>'` to
 * the next `ipcMain.` call.
 *
 * Containers left labs: their start, stop and restart (one or a compose project), their CPU
 * and memory, and their logs tab no longer ask for the switch. What stays behind it (a VPN
 * up or down, Send password, Elevate) is still refused in main with the switch off.
 */
import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

/** Comments describe rules; only code breaks them. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

const SRC = stripComments(fs.readFileSync(path.join(HERE, 'index.ts'), 'utf8'))

function handler(channel: string): string {
  const found = new RegExp(`ipcMain\\.handle\\(\\s*'${channel}'`).exec(SRC)
  if (!found) throw new Error(`no handler for ${channel}`)
  const start = found.index
  const next = SRC.indexOf('ipcMain.', start + 1)
  return SRC.slice(start, next === -1 ? undefined : next)
}

describe('containers, out of labs', () => {
  it('act, read their figures and open their logs without asking for the switch', () => {
    for (const channel of ['containers:action', 'containers:compose-action', 'containers:stats', 'remote-shell:create']) {
      expect(handler(channel), channel).not.toMatch(/isLabsOn|labsActionAllowed|labs-off/)
    }
  })
})

describe('what stays in labs', () => {
  it('is still refused in main with the switch off', () => {
    for (const channel of ['vpn:up', 'vpn:down', 'remote-shell:send-secret', 'remote-shell:elevate', 'terminal:send-secret']) {
      expect(handler(channel), channel).toContain('labsActionAllowed(isLabsOn())')
    }
  })
})
