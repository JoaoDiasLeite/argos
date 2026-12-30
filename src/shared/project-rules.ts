/** Claude Code's permission rules of one project (its `.claude` folder). */

export type RuleKind = 'allow' | 'deny' | 'ask'

export interface ProjectRule {
  kind: RuleKind
  /** `Bash(npm test *)`, `Edit(src/**)`, `mcp__github`. */
  text: string
  /** In settings.json, which goes with the repository, and not in settings.local.json. */
  shared: boolean
}

/**
 * Why the rules could not be read or changed. `global`: the project is the home folder,
 * whose `.claude` holds the user's own settings. `unreadable`: a file is there and cannot
 * be understood, so it is left alone.
 */
export type ProjectRulesRefusal = 'not-found' | 'global' | 'unreadable' | 'invalid-rule' | 'failed'

export type ProjectRulesResult = { ok: true; rules: ProjectRule[] } | { ok: false; error: ProjectRulesRefusal; detail?: string }

/** A tool's name, and in brackets what of it. */
export function isRuleText(text: string): boolean {
  return /^[A-Za-z][\w.*-]*(\(.+\))?$/.test(text)
}
