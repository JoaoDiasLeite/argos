/**
 * Which IPC handlers in main still wait for the experimental features, for containers.
 * index.ts and the modules it registers (`*-ipc.ts`, `ops-prompts.ts`) need electron and
 * cannot be loaded here, so this reads them as text, as conventions.test.ts does: a handler's
 * body runs from its `ipcMain.handle('<channel>'` to the next `ipcMain.` call in the same
 * file.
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

describe('containers, out of labs', () => {
  it('act, read their figures and open their logs without asking for the switch', () => {
    for (const channel of ['containers:action', 'containers:compose-action', 'containers:stats']) {
      expect(handler(channel), channel).not.toMatch(/isLabsOn|labsActionAllowed|labs-off/)
    }
  })

  it('open their shell without asking for the switch: only a CLI tab on that channel waits for it', () => {
    const create = handler('remote-shell:create')
    // The one gated branch, cut out whole (a Windows checkout has CRLF line ends): what is left serves shells, containers and logs.
    const cliBranch = /if \(cli !== undefined\) \{\r?\n[\s\S]*?\n {6}\}\r?\n/
    expect(create).toMatch(cliBranch)
    expect(create.match(cliBranch)?.[0]).toContain('labsActionAllowed(isLabsOn())')
    expect(create.replace(cliBranch, '')).not.toMatch(/isLabsOn|labsActionAllowed|labs-off/)
  })
})

describe('what stays in labs', () => {
  it('is still refused in main with the switch off', () => {
    for (const channel of ['vpn:up', 'vpn:down', 'remote-shell:send-secret', 'remote-shell:elevate', 'terminal:send-secret']) {
      expect(handler(channel), channel).toContain('labsActionAllowed(isLabsOn())')
    }
  })
})
