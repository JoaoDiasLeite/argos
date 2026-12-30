/**
 * The permission rules Claude Code keeps in a project's own `.claude` folder, addressed the
 * way the renderer addresses a project. New rules go to settings.local.json, the user's own.
 */
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { projectRealPath, resolveSource, safeProjectDir } from './claude-data'
import { posixToWslUnc } from './local-fs-pure'
import { wslShareRoot } from './wsl'
import { changeRule, readRules } from './project-rules-pure'
import { isRuleText, type ProjectRule, type ProjectRulesResult } from '../shared/project-rules'

const fileName = (shared: boolean): string => (shared ? 'settings.json' : 'settings.local.json')
const failed = (e: unknown): ProjectRulesResult => ({ ok: false, error: 'failed', detail: e instanceof Error ? e.message : String(e) })

/** Windows and macOS do not tell case apart in a path. */
const samePath = (a: string, b: string): boolean => {
  const norm = (p: string): string => (process.platform === 'linux' ? path.resolve(p) : path.resolve(p).toLowerCase())
  return norm(a) === norm(b)
}

/** The project's `.claude` folder, which may not exist yet. */
async function claudeDir(sourceId: string, encodedDir: string): Promise<string | Extract<ProjectRulesResult, { ok: false }>> {
  const src = await resolveSource(sourceId)
  if (!src || src.provider !== 'claude' || !(await safeProjectDir(sourceId, encodedDir))) return { ok: false, error: 'not-found' }
  const stored = await projectRealPath(src, encodedDir)
  const root = src.kind === 'wsl' && src.distro ? posixToWslUnc(src.distro, stored, wslShareRoot(src.distro)) : stored
  try {
    if (!fs.statSync(root).isDirectory()) return { ok: false, error: 'not-found' }
  } catch {
    return { ok: false, error: 'not-found' }
  }
  const dir = path.join(root, '.claude')
  if (samePath(dir, path.join(os.homedir(), '.claude')) || samePath(dir, path.dirname(src.projectsDir))) return { ok: false, error: 'global' }
  return dir
}

/** The file's text, or empty when there is none. Any other failure throws. */
function readText(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw e
  }
}

/** Beside it and then in its place: Claude Code may be reading it. A link stays a link. */
function writeText(file: string, text: string): void {
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const mode = fs.existsSync(target) ? fs.statSync(target).mode : undefined
  const tmp = `${target}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode })
    fs.renameSync(tmp, target)
  } catch (e) {
    fs.rmSync(tmp, { force: true })
    throw e
  }
}

function rulesIn(dir: string): ProjectRulesResult {
  const rules: ProjectRule[] = []
  for (const shared of [false, true]) {
    let text: string
    try {
      text = readText(path.join(dir, fileName(shared)))
    } catch (e) {
      return failed(e)
    }
    try {
      rules.push(...readRules(text, shared))
    } catch {
      return { ok: false, error: 'unreadable', detail: fileName(shared) }
    }
  }
  return { ok: true, rules }
}

export async function getProjectRules(sourceId: string, encodedDir: string): Promise<ProjectRulesResult> {
  const dir = await claudeDir(sourceId, encodedDir)
  return typeof dir === 'string' ? rulesIn(dir) : dir
}

/** Puts one rule in its file, or takes it out, and answers with the rules as they are then. */
export async function setProjectRule(sourceId: string, encodedDir: string, rule: ProjectRule, on: boolean): Promise<ProjectRulesResult> {
  const known = rule && ['allow', 'deny', 'ask'].includes(rule.kind) && typeof rule.text === 'string'
  // One already there may have any shape, and can still be taken out.
  if (!known || (on && !isRuleText(rule.text))) return { ok: false, error: 'invalid-rule' }
  const dir = await claudeDir(sourceId, encodedDir)
  if (typeof dir !== 'string') return dir
  const before = rulesIn(dir)
  if (!before.ok) return before
  const file = path.join(dir, fileName(rule.shared === true))
  try {
    const text = readText(file)
    const next = changeRule(text, rule.kind, rule.text, on)
    if (next !== text) writeText(file, next)
  } catch (e) {
    return failed(e)
  }
  return rulesIn(dir)
}
