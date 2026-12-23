/**
 * Which IPC handlers in main still wait for the experimental features. index.ts and the
 * modules it registers (`*-ipc.ts`, `ops-prompts.ts`) need electron and cannot be loaded
 * here, so this reads them as text, as conventions.test.ts does: a handler's body runs from
 * its `ipcMain.handle('<channel>'` to the next `ipcMain.` call in the same file.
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

/** index.ts and the modules it registers handlers from, each read on its own. */
const SOURCES = ['index.ts', 'ops-prompts.ts', ...fs.readdirSync(HERE).filter((f) => f.endsWith('-ipc.ts'))].map((f) =>
  stripComments(fs.readFileSync(path.join(HERE, f), 'utf8'))
)

function handler(channel: string): string {
  for (const src of SOURCES) {
    const found = new RegExp(`ipcMain\\.handle\\(\\s*'${channel}'`).exec(src)
    if (!found) continue
    const start = found.index
    const next = src.indexOf('ipcMain.', start + 1)
    return src.slice(start, next === -1 ? undefined : next)
  }
  throw new Error(`no handler for ${channel}`)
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
    for (const channel of ['vpn:up', 'vpn:down', 'remote-shell:send-secret', 'remote-shell:elevate', 'terminal:send-secret', 'remote:specs', 'remote:activity', 'server-window:open']) {
      expect(handler(channel), channel).toContain(LABS_GATE)
    }
  })

  it('refuses a CLI tab with the switch off, and from any window but the main one', () => {
    const create = handler('remote-shell:create')
    expect(create).toMatch(/if \(cli !== undefined\) \{[\s\S]*getMainWindow\(\)[\s\S]*!labsActionAllowed\(isLabsOn\(\)\)/)
  })

  it('drops "bring the VPN up and retry" from a connect with the switch off', () => {
    expect(handler('sftp:connect')).toMatch(/vpnUp:\s*labsActionAllowed\(isLabsOn\(\)\)\s*&&/)
  })
})
