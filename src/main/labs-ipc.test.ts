/**
 * Which IPC handlers in index.ts still wait for the experimental features. index.ts needs
 * electron and cannot be loaded here, so this reads it as text, as conventions.test.ts does:
 * a handler's body runs from its `ipcMain.handle('<channel>'` to the next `ipcMain.` call.
 *
 * Tunnels left labs: starting one, and the autoStart ones when a session connects, no longer
 * ask for the switch, and turning the switch off no longer closes them. What stays behind it
 * (a VPN up or down, "bring the VPN up and retry", Send password, Elevate) is still refused
 * in main with the switch off.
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

const LABS_GATE = 'labsActionAllowed(isLabsOn())'

describe('tunnels, out of labs', () => {
  it('start, stop, list and autoStart without asking for the switch', () => {
    for (const channel of ['ssh:forward-start', 'ssh:forward-stop', 'ssh:forwards-list', 'ssh:forwards-autostart']) {
      expect(handler(channel), channel).not.toMatch(/isLabsOn|labsActionAllowed|mayAutoStartForwards/)
    }
  })

  it('stay open when the switch or developer mode is turned off', () => {
    for (const channel of ['config:set-labs', 'config:set-dev-mode']) {
      expect(handler(channel), channel).not.toContain('stopAllForwards')
    }
  })
})

describe('what stays in labs', () => {
  it('is still refused in main with the switch off', () => {
    for (const channel of ['vpn:up', 'vpn:down', 'remote-shell:send-secret', 'remote-shell:elevate', 'terminal:send-secret']) {
      expect(handler(channel), channel).toContain(LABS_GATE)
    }
  })

  it('drops "bring the VPN up and retry" from a connect with the switch off', () => {
    expect(handler('sftp:connect')).toMatch(/vpnUp:\s*labsActionAllowed\(isLabsOn\(\)\)\s*&&/)
  })
})
