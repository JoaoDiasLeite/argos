/**
 * "Report a problem" (Settings): what goes with a report, cleaned, and the GitHub issue it
 * opens. Nothing is sent from here: the user reads the text, may change it, and confirms on
 * GitHub's own page. The Argos repo is public, so what looks private is taken out first:
 * the names and folders Argos knows of, then whatever has the shape of a key, an address, a
 * link or a path.
 */
import { ARGOS_ISSUES_URL } from './ops-proposal-pure'

/** What Argos knows to be the user's own. */
export interface PrivateWords {
  /** Replaced with `~`. */
  home: string
  /** Their project folders, WSL and remote ones included. */
  folders: string[]
  /** Account, machine, project and server names, and server addresses. */
  names: string[]
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** `folder` as a log may spell it: either slash, doubled as in JSON, any case. */
const folderPattern = (folder: string): string => folder.split(/[\\/]+/).map(escape).join('[\\\\/]{1,2}')

/** Longest first, so a folder is not cut short by its parent. */
const byLength = (list: string[], min: number): string[] =>
  [...new Set(list.map((s) => s.trim()).filter((s) => s.length >= min))].sort((a, b) => b.length - a.length)

/** The start of an absolute path: a drive, a share, `~` or `/`. */
const ROOT = '(?:[a-z]:[\\\\/]|\\\\\\\\|~[\\\\/]|/(?=[\\w.~-]))'

/** A path, less all that is not Argos's own code: what a stack is read for stays. */
function shortPath(path: string): string {
  const own = /(?:app\.asar|node_modules|out[\\/]+(?:main|preload|renderer))[\\/].*$/i.exec(path)
  if (own) return own[0].replace(/\\+/g, '/')
  const at = /:\d+(?::\d+)?$/.exec(path)
  return `[path]${at ? at[0] : ''}`
}

const RULES: [RegExp, string | ((...m: string[]) => string)][] = [
  [/-----BEGIN [^-]*-----[\s\S]*?(?:-----END [^-]*-----|$)/g, '[key]'],
  [/\bfile:\/\/\/?(?=[a-z]:|\/)/gi, ''],
  // GitHub is where updates come from; any other address may be the user's.
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)]+/gi, (url) => (/^https:\/\/(?:[\w-]+\.)*(?:github|githubusercontent)\.com(?=[/:]|$)/i.test(url) ? url.replace(/[?#].*$/, '') : '[link]')],
  [/\b(bearer|basic)\s+[\w.~+/=-]{6,}/gi, '$1 [key]'],
  [/([\w-]*(?:token|secret|passw(?:or)?d|passphrase|api[-_]?key)["']?\s*[=:]\s*["']?)[^\s"'&,}]+/gi, '$1[key]'],
  [/\b(?:sk|pk|ghp|gho|ghs|ghu|github_pat|glpat|xox[a-z]|npm|AIza|ya29)[-_.]?[\w.-]{12,}/g, '[key]'],
  [/[\w.+-]+@[\w.-]+/g, '[address]'],
  [/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '[address]'],
  [/(?<![\w:])(?:[a-f0-9]{1,4}:){3,7}(?::?[a-f0-9]{1,4})(?![\w:])|(?<![\w:])(?:[a-f0-9]{1,4}:){1,6}:(?:[a-f0-9]{1,4}(?::[a-f0-9]{1,4})*)?(?![\w:])/gi, '[address]'],
  // Between quotes or brackets a path may hold spaces; elsewhere it ends at one, unless
  // what follows still has a separator in it.
  [new RegExp(`(["'\`])(${ROOT}[^"'\`\\n]*)\\1`, 'gi'), (_, q, p) => q + shortPath(p) + q],
  [new RegExp(`\\((${ROOT}[^()\\n]*)\\)`, 'gi'), (_, p) => `(${shortPath(p)})`],
  [new RegExp(`(^|[\\s"'\`(=\\[,])(${ROOT}[^\\s"'\`()]*(?: [^\\s"'\`()\\\\/]+[\\\\/][^\\s"'\`()]*)*)`, 'gim'), (_, before, p) => before + shortPath(p)],
  // What is long and has no words in it is a key more often than not.
  [/(?<![\w/.$])(?=[\w+=-]*\d)(?=[\w+=-]*[A-Za-z])[\w+=-]{32,}(?![\w.])/g, '[key]']
]

/** `text` without what looks like, or is known to be, the user's own. */
export function cleanReport(text: string, known: PrivateWords): string {
  let out = text
  for (const f of byLength(known.folders, 4)) out = out.replace(new RegExp(`${folderPattern(f)}(?![\\w-])`, 'gi'), '/[project]')
  if (known.home.length >= 4) out = out.replace(new RegExp(`${folderPattern(known.home)}(?![\\w-])`, 'gi'), '~')
  for (const [what, instead] of RULES) out = out.replace(what, instead as string)
  // Last: a name inside a link or a path went with it, whole.
  for (const n of byLength(known.names, 3)) out = out.replace(new RegExp(`(?<![\\w-])${escape(n)}(?![\\w-])`, 'gi'), '[name]')
  return out
}

const ENTRY = /^(\d{4}-\d\d-\d\dT[\d:.]+Z) \[(\w+)\] /
const RECENT_MS = 14 * 24 * 60 * 60 * 1000

/** The last error in a log written by formatLogLine, or null when none is recent. */
export function lastError(log: string, now: number): string | null {
  let entry: string[] = []
  let found: string | null = null
  const close = (): void => {
    const head = ENTRY.exec(entry[0] ?? '')
    if (head?.[2] === 'error' && now - Date.parse(head[1]) <= RECENT_MS) found = entry.slice(0, 40).join('\n').slice(0, 2500).trimEnd()
  }
  for (const line of log.split(/\r?\n/)) {
    if (ENTRY.test(line)) {
      close()
      entry = [line]
    } else if (entry.length) entry.push(line)
  }
  close()
  return found
}

export interface ReportFacts {
  version: string
  dev: boolean
  /** The system and its version, as "Windows 11 Home (10.0.26300)". */
  os: string
  arch: string
  electron: string
  clis: { name: string; version?: string }[]
  /** The last error of each log, already cleaned. */
  errors: string[]
}

/** In English whatever the UI's language, as the issues are. */
export function reportDetails(f: ReportFacts): string {
  return [
    `Argos ${f.version}${f.dev ? ' (dev build)' : ''}`,
    `${f.os}, ${f.arch}, Electron ${f.electron}`,
    ...(f.clis.length ? [f.clis.map((c) => `${c.name} ${c.version ?? '-'}`).join(', ')] : []),
    ...f.errors.flatMap((e) => ['', e])
  ].join('\n')
}

/** The longest link the system's browser is handed. Electron documents 2081 on Windows;
 *  GitHub refuses addresses over about 8 KB. */
export function issueUrlLimit(platform: string): number {
  return platform === 'win32' ? 2000 : 7000
}

const PASTE_DETAILS = '_The details were too long for the link. Argos copied them: paste them here._'
const PASTE_ALL = '_The report was too long for the link. Argos copied it: paste it here._'

/**
 * The new-issue link with the report in it. When it does not fit, `copy` is what has to go
 * on the clipboard, and the issue says to paste it: the details, or all of it when what the
 * user wrote is itself too long.
 */
export function reportIssue(what: string, details: string, limit: number): { url: string; copy: string | null } {
  // A lone half of a two-part character cannot be written in a link.
  const whole = (s: string): string => s.replace(/\p{Surrogate}/gu, '')
  const said = whole(what).trim()
  const title = Array.from(said.split(/\r?\n/)[0]).slice(0, 80).join('')
  const rest = whole(details).trim().replace(/```/g, "'''")
  const block = rest ? `\`\`\`\n${rest}\n\`\`\`` : ''
  const link = (body: string): string => `${ARGOS_ISSUES_URL}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`
  const all = [said, block].filter(Boolean).join('\n\n')

  if (link(all).length <= limit) return { url: link(all), copy: null }
  const short = link(`${said}\n\n${PASTE_DETAILS}`)
  if (block && short.length <= limit) return { url: short, copy: block }
  return { url: link(PASTE_ALL), copy: all }
}
