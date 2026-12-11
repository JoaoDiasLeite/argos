import { describe, it, expect, vi } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import ts from 'typescript'
import { fileURLToPath } from 'url'
import { scanMain, type SourceMap } from './ipc-contract-pure'
import {
  GUARDED_CHANNELS,
  REFUSED_MESSAGE,
  approvalAnswerAllowed,
  guardRegistrar,
  isSafeExternalUrl,
  navigationStaysInApp,
  pendingFor,
  permissionGranted,
  senderMayUse,
  type IpcRegistrar,
  type WindowKind
} from './window-trust-pure'

describe('senderMayUse', () => {
  it('serves a listed channel to the main window only', () => {
    expect(senderMayUse('fs:write-file', 'main')).toBe(true)
    expect(senderMayUse('fs:write-file', 'toast')).toBe(false)
    expect(senderMayUse('fs:write-file', 'other')).toBe(false)
    expect(senderMayUse('ops:secret-response', 'toast')).toBe(false)
  })

  it('lets the toast answer approvals and read them back, nothing else', () => {
    expect(senderMayUse('agent:approval-response', 'toast')).toBe(true)
    expect(senderMayUse('ops:pending', 'toast')).toBe(true)
    expect(senderMayUse('agent:approval-response', 'other')).toBe(false)
  })

  it('serves the running interventions to the main window only', () => {
    expect(senderMayUse('ops:running', 'main')).toBe(true)
    expect(senderMayUse('ops:running', 'toast')).toBe(false)
    expect(senderMayUse('ops:running', 'other')).toBe(false)
  })

  it("opens the operator's terminal from an ask only for the main window", () => {
    expect(senderMayUse('ops:operator-terminal', 'main')).toBe(true)
    expect(senderMayUse('ops:operator-terminal', 'toast')).toBe(false)
    expect(senderMayUse('ops:operator-terminal', 'other')).toBe(false)
  })

  it('leaves a channel outside the list open to every window', () => {
    for (const kind of ['main', 'toast', 'other'] as WindowKind[]) expect(senderMayUse('clipboard:read', kind)).toBe(true)
  })
})

describe('guardRegistrar', () => {
  function fakeIpc(): IpcRegistrar & { handlers: Map<string, (...a: unknown[]) => unknown>; listeners: Map<string, (...a: unknown[]) => unknown> } {
    const handlers = new Map<string, (...a: unknown[]) => unknown>()
    const listeners = new Map<string, (...a: unknown[]) => unknown>()
    return {
      handlers,
      listeners,
      handle(channel, listener) {
        handlers.set(channel, listener as (...a: unknown[]) => unknown)
      },
      on(channel, listener) {
        listeners.set(channel, listener as (...a: unknown[]) => unknown)
        return this
      }
    }
  }
  const MAIN = { id: 'main' }
  const PET = { id: 'pet' }
  const kindOf = (sender: unknown): WindowKind => (sender === MAIN ? 'main' : 'other')

  it('refuses a guarded invoke from another window and serves the main one', async () => {
    const ipc = fakeIpc()
    guardRegistrar(ipc, kindOf)
    const real = vi.fn(() => 'done')
    ipc.handle('fs:delete', real)
    const h = ipc.handlers.get('fs:delete')!
    expect(() => h({ sender: PET }, 'x')).toThrow(REFUSED_MESSAGE)
    expect(real).not.toHaveBeenCalled()
    expect(h({ sender: MAIN }, 'x')).toBe('done')
    expect(real).toHaveBeenCalledWith({ sender: MAIN }, 'x')
  })

  it('drops a guarded send from another window', () => {
    const ipc = fakeIpc()
    guardRegistrar(ipc, kindOf)
    const real = vi.fn()
    ipc.on('ssh:secret-response', real)
    ipc.listeners.get('ssh:secret-response')!({ sender: PET }, 'pw')
    expect(real).not.toHaveBeenCalled()
    ipc.listeners.get('ssh:secret-response')!({ sender: MAIN }, 'pw')
    expect(real).toHaveBeenCalledTimes(1)
  })

  it('registers any other channel untouched', () => {
    const ipc = fakeIpc()
    guardRegistrar(ipc, kindOf)
    const real = vi.fn()
    ipc.handle('clipboard:read', real)
    ipc.on('overlay:hide', real)
    expect(ipc.handlers.get('clipboard:read')).toBe(real)
    expect(ipc.listeners.get('overlay:hide')).toBe(real)
  })
})

describe('ops prompts per window', () => {
  it('takes an approval from the main window, or from the toast only while it shows it', () => {
    expect(approvalAnswerAllowed('main', false)).toBe(true)
    expect(approvalAnswerAllowed('toast', true)).toBe(true)
    expect(approvalAnswerAllowed('toast', false)).toBe(false)
    expect(approvalAnswerAllowed('other', true)).toBe(false)
  })

  const all = {
    approvals: [{ approvalId: 'a' }, { approvalId: 'b' }],
    secrets: [{ requestId: 's' }],
    hostSecrets: [{ requestId: 'h' }],
    operatorAsks: [{ requestId: 'o' }],
    toastApprovalIds: ['b']
  }

  it('hands the main window every pending prompt', () => {
    expect(pendingFor('main', all)).toBe(all)
  })

  it('hands the toast only the approvals it shows, and no password or ask', () => {
    expect(pendingFor('toast', all)).toEqual({
      approvals: [{ approvalId: 'b' }],
      secrets: [],
      hostSecrets: [],
      operatorAsks: [],
      toastApprovalIds: ['b']
    })
  })

  it('hands any other window nothing', () => {
    expect(pendingFor('other', all)).toEqual({ approvals: [], secrets: [], hostSecrets: [], operatorAsks: [], toastApprovalIds: [] })
  })
})

describe('web permissions', () => {
  it('grants clipboard writes and refuses what the app never uses', () => {
    expect(permissionGranted('clipboard-sanitized-write')).toBe(true)
    for (const p of ['clipboard-read', 'geolocation', 'notifications', 'openExternal', 'display-capture', 'fullscreen', 'unknown']) {
      expect(permissionGranted(p)).toBe(false)
    }
  })
})

describe('navigation', () => {
  const dev = 'http://localhost:5173'

  it('lets a dev build reload its own dev server', () => {
    expect(navigationStaysInApp(`${dev}/index.html`, dev, true)).toBe(true)
  })

  it('never follows the dev variable in a packaged build', () => {
    expect(navigationStaysInApp(`${dev}/index.html`, dev, false)).toBe(false)
    expect(navigationStaysInApp('http://example.com/', 'http', false)).toBe(false)
  })

  it('keeps everything else out', () => {
    expect(navigationStaysInApp('http://example.com/', dev, true)).toBe(false)
    expect(navigationStaysInApp('http://example.com/', undefined, true)).toBe(false)
  })

  it('hands only web and mail links to the OS', () => {
    expect(isSafeExternalUrl('https://example.com')).toBe(true)
    expect(isSafeExternalUrl('mailto:a@b.c')).toBe(true)
    expect(isSafeExternalUrl('file:///C:/x')).toBe(false)
    expect(isSafeExternalUrl('not a url')).toBe(false)
  })
})

// ─── Against the source ───────────────────────────────────────────────────────

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

function readTree(dir: string, out: SourceMap = {}): SourceMap {
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`
    if (entry.isDirectory()) readTree(rel, out)
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out[rel] = fs.readFileSync(path.join(ROOT, rel), 'utf8')
  }
  return out
}

/** Each top-level member of the preload's exposed object -> the channels it calls. */
function preloadMemberChannels(): Map<string, Set<string>> {
  const text = fs.readFileSync(path.join(ROOT, 'src/preload/index.ts'), 'utf8')
  const sf = ts.createSourceFile('preload.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const out = new Map<string, Set<string>>()
  const visit = (n: ts.Node): void => {
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      n.expression.getText(sf) === 'contextBridge.exposeInMainWorld'
    ) {
      let obj: ts.Expression = n.arguments[1]
      while (ts.isSatisfiesExpression(obj) || ts.isAsExpression(obj) || ts.isParenthesizedExpression(obj)) obj = obj.expression
      if (!ts.isObjectLiteralExpression(obj)) return
      for (const prop of obj.properties) {
        if (!prop.name || !ts.isIdentifier(prop.name)) continue
        const channels = new Set<string>()
        const collect = (m: ts.Node): void => {
          if (
            ts.isCallExpression(m) &&
            ts.isPropertyAccessExpression(m.expression) &&
            m.expression.expression.getText(sf) === 'ipcRenderer' &&
            m.arguments[0] &&
            ts.isStringLiteralLike(m.arguments[0])
          ) {
            channels.add(m.arguments[0].text)
          }
          ts.forEachChild(m, collect)
        }
        collect(prop)
        out.set(prop.name.text, channels)
      }
      return
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

/** Every renderer file an entry reaches through relative imports. */
function reachable(entry: string, files: SourceMap): string[] {
  const seen = new Set<string>()
  const stack = [entry]
  while (stack.length) {
    const f = stack.pop()!
    if (seen.has(f) || !(f in files)) continue
    seen.add(f)
    for (const m of files[f].matchAll(/(?:from\s*|import\(\s*)'(\.[^']+)'/g)) {
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1]))
      const hit = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((c) => c in files)
      if (hit) stack.push(hit)
    }
  }
  return [...seen]
}

describe('guarded channels against the source', () => {
  // Both read and parse the whole source tree: seconds alone, more with the suite running
  // beside them, so they get more room than the default five seconds.
  const SCAN_TIMEOUT_MS = 30_000

  it('names only channels main registers', () => {
    const registered = new Set(scanMain(readTree('src/main')).registrations.map((r) => r.channel))
    const unknown = [...GUARDED_CHANNELS.keys()].filter((c) => !registered.has(c))
    expect(unknown, 'a guarded channel no handler registers (renamed or removed?)').toEqual([])
  }, SCAN_TIMEOUT_MS)

  it('none is called from a window that may not use it', () => {
    const members = preloadMemberChannels()
    expect(members.size).toBeGreaterThan(150)
    const renderer = readTree('src/renderer/src')
    // Every name a file uses after a dot counts as a call: it over-counts, which is the safe side.
    const entries: Record<string, WindowKind> = {
      'src/renderer/src/toast/main.tsx': 'toast',
      'src/renderer/src/overlay/main.tsx': 'other',
      'src/renderer/src/companion/main.tsx': 'other',
      'src/renderer/src/assistant/main.tsx': 'other',
      'src/renderer/src/popout/main.tsx': 'other'
    }
    const bad: string[] = []
    for (const [entry, kind] of Object.entries(entries)) {
      expect(entry in renderer, `${entry} is gone: update this list`).toBe(true)
      for (const file of reachable(entry, renderer)) {
        for (const m of renderer[file].matchAll(/\.\s*([A-Za-z_]\w*)/g)) {
          for (const channel of members.get(m[1]) ?? []) {
            if (!senderMayUse(channel, kind)) bad.push(`${file}: ${m[1]} (${channel})`)
          }
        }
      }
    }
    expect([...new Set(bad)], 'a small window calls a channel served to the main window only').toEqual([])
  }, SCAN_TIMEOUT_MS)
})
