import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const at = vi.hoisted(() => ({ root: '', projectsDir: '', provider: 'claude' }))
vi.mock('./claude-data', () => ({
  resolveSource: async (id: string) => (id === 'local' ? { id, kind: 'local', provider: at.provider, projectsDir: at.projectsDir } : null),
  safeProjectDir: async (_: string, dir: string) => (dir.includes('..') ? null : dir),
  projectRealPath: async () => at.root
}))
vi.mock('./wsl', () => ({ wslShareRoot: () => '' }))

import { getProjectRules, setProjectRule } from './project-rules'

let tmp = ''
const file = (name: string): string => path.join(at.root, '.claude', name)
const rule = (text: string, shared = false) => ({ kind: 'allow' as const, text, shared })

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'argos-rules-'))
  at.root = path.join(tmp, 'proj')
  at.projectsDir = path.join(tmp, 'home', '.claude', 'projects')
  at.provider = 'claude'
  fs.mkdirSync(at.root)
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

describe('project rules', () => {
  it('adds to the local file, making the folder, and leaves the shared one alone', async () => {
    expect(await getProjectRules('local', 'p')).toEqual({ ok: true, rules: [] })
    expect(await setProjectRule('local', 'p', rule('Read'), true)).toEqual({ ok: true, rules: [rule('Read')] })
    expect(fs.readdirSync(path.join(at.root, '.claude'))).toEqual(['settings.local.json'])
  })

  it('takes a shared rule out of the shared file', async () => {
    fs.mkdirSync(path.join(at.root, '.claude'))
    fs.writeFileSync(file('settings.json'), '{"permissions":{"allow":["odd rule","Read"]}}')
    expect(await setProjectRule('local', 'p', rule('odd rule', true), false)).toEqual({ ok: true, rules: [rule('Read', true)] })
    expect(fs.existsSync(file('settings.local.json'))).toBe(false)
  })

  it('leaves a file it cannot read as it is', async () => {
    fs.mkdirSync(path.join(at.root, '.claude'))
    fs.writeFileSync(file('settings.local.json'), '{ // mine\n}')
    expect(await setProjectRule('local', 'p', rule('Read'), true)).toEqual({ ok: false, error: 'unreadable', detail: 'settings.local.json' })
    expect(fs.readFileSync(file('settings.local.json'), 'utf8')).toBe('{ // mine\n}')
  })

  it('refuses the home folder, an unknown project, a missing folder and a bad rule', async () => {
    expect(await setProjectRule('local', 'p', rule('npm test'), true)).toEqual({ ok: false, error: 'invalid-rule' })
    expect(await getProjectRules('other', 'p')).toEqual({ ok: false, error: 'not-found' })
    expect(await getProjectRules('local', '..')).toEqual({ ok: false, error: 'not-found' })
    at.root = path.join(tmp, 'home')
    expect(await getProjectRules('local', 'p')).toEqual({ ok: false, error: 'not-found' })
    fs.mkdirSync(at.root)
    expect(await getProjectRules('local', 'p')).toEqual({ ok: false, error: 'global' })
    at.root = os.homedir()
    expect(await getProjectRules('local', 'p')).toEqual({ ok: false, error: 'global' })
  })
})
