/**
 * The hard denylist over a line the operator is asked to run in their own shell
 * (`ask_operator`). The gate never has to read such a line: its parser refuses anything
 * but one simple command, wrappers included. The operator's shell runs all of it, so here
 * the line is read the way a shell splits it, and the denylist (the gate's matchDenylist)
 * is applied to the command each part really runs: through `sudo`, `env`, `nohup`,
 * `timeout`, `nice` and the other wrappers the gate knows, into the line a `sh -c`,
 * `su -c`, `ssh host …` or `watch …` hands to a shell, and into `find -exec`, to a set
 * depth.
 *
 * A line whose command cannot be read from it hides it, and is refused as such: a command
 * word that is an expansion (`$X`), a shell, `su`, `at` or `source` reading its commands
 * from a pipe or a redirection, an `xargs` whose command comes from its input, quotes left
 * open, or wrappers deeper than the limit.
 *
 * Only for refusing. Nothing here builds a line that runs. Pure.
 */
import * as path from 'path'
import { matchDenylist, WRAPPERS } from './ops-gate-pure'

export type OperatorCmdVerdict = { denied: string } | { hidden: string } | null

/** How deep wrappers and `-c` lines are followed, and how many reads one line may take. */
const MAX_DEPTH = 8
const MAX_CHECKS = 2000

interface Walk {
  checks: number
}

interface SplitLine {
  commands: string[][]
  /** The text of each command substitution: a command line of its own. */
  nested: string[]
  /** A `|` or `<` outside quotes: something in the line may read its commands from stdin. */
  fed: boolean
}

/** The index of the `)` that closes a `$(` or `<(` whose text starts at `from`, or -1. */
function closingParen(line: string, from: number): number {
  let depth = 1
  for (let i = from; i < line.length; i++) {
    const ch = line[i]
    if (ch === '\\') i++
    else if (ch === "'") {
      i = line.indexOf("'", i + 1)
      if (i === -1) return -1
    } else if (ch === '"') {
      i++
      while (i < line.length && line[i] !== '"') i += line[i] === '\\' ? 2 : 1
      if (i >= line.length) return -1
    } else if (ch === '(') depth++
    else if (ch === ')' && --depth === 0) return i
  }
  return -1
}

/** The index of the backtick that closes one opened just before `from`, or -1. */
function closingBacktick(line: string, from: number): number {
  for (let i = from; i < line.length; i++) {
    if (line[i] === '\\') i++
    else if (line[i] === '`') return i
  }
  return -1
}

/**
 * The simple commands of a shell line, as words: quotes removed, split at `;`, `&`, `|`,
 * `(`, `)` and newlines. A command substitution (`$(…)`, backticks, `<(…)`) stays in its
 * word, so a command word made of one reads as an expansion, and its text is a line of
 * its own in `nested`. A redirection's target word is dropped. Null when a quote or a
 * substitution is left open.
 */
function splitLine(line: string): SplitLine | null {
  const commands: string[][] = []
  const nested: string[] = []
  let fed = false
  let words: string[] = []
  let word = ''
  let started = false
  let redirectTarget = false
  const endWord = (): void => {
    if (started) {
      if (redirectTarget) redirectTarget = false
      else words.push(word)
    }
    word = ''
    started = false
  }
  const endCommand = (): void => {
    endWord()
    redirectTarget = false
    if (words.length) commands.push(words)
    words = []
  }
  /** A substitution opened at `open` (its text starts at `from`): kept in the word, its text read on its own. */
  const substitution = (open: string, from: number, end: number): number => {
    nested.push(line.slice(from, end))
    word += `${open}${line.slice(from, end)}${open === '`' ? '`' : ')'}`
    started = true
    return end + 1
  }

  let i = 0
  while (i < line.length) {
    const ch = line[i]
    if (ch === ' ' || ch === '\t') {
      endWord()
      i++
    } else if (ch === '\n' || ch === '\r') {
      endCommand()
      i++
    } else if (ch === "'") {
      const close = line.indexOf("'", i + 1)
      if (close === -1) return null
      word += line.slice(i + 1, close)
      started = true
      i = close + 1
    } else if (ch === '"') {
      let j = i + 1
      started = true
      while (j < line.length && line[j] !== '"') {
        if (line[j] === '\\' && j + 1 < line.length && '"\\$`'.includes(line[j + 1])) {
          word += line[j + 1]
          j += 2
        } else if (line[j] === '$' && line[j + 1] === '(') {
          const end = closingParen(line, j + 2)
          if (end === -1) return null
          j = substitution('$(', j + 2, end)
        } else if (line[j] === '`') {
          const end = closingBacktick(line, j + 1)
          if (end === -1) return null
          j = substitution('`', j + 1, end)
        } else word += line[j++]
      }
      if (j >= line.length) return null
      i = j + 1
    } else if (ch === '\\') {
      if (i + 1 < line.length && line[i + 1] !== '\n') {
        word += line[i + 1]
        started = true
      }
      i += 2
    } else if (ch === '#' && !started) {
      while (i < line.length && line[i] !== '\n') i++
    } else if (ch === '$' && line[i + 1] === '(') {
      const end = closingParen(line, i + 2)
      if (end === -1) return null
      i = substitution('$(', i + 2, end)
    } else if (ch === '`') {
      const end = closingBacktick(line, i + 1)
      if (end === -1) return null
      i = substitution('`', i + 1, end)
    } else if ((ch === '<' || ch === '>') && line[i + 1] === '(') {
      // `<(…)` and `>(…)`: a file name made by a command.
      const end = closingParen(line, i + 2)
      if (end === -1) return null
      i = substitution(`${ch}(`, i + 2, end)
    } else if (ch === '<' || ch === '>') {
      if (ch === '<') fed = true
      endWord()
      let j = i
      while (j < line.length && (line[j] === '<' || line[j] === '>')) j++
      if (line[j] === '&') j++
      redirectTarget = true
      i = j
    } else if (';&|()'.includes(ch)) {
      if (ch === '|') fed = true
      endCommand()
      i++
    } else {
      word += ch
      started = true
      i++
    }
  }
  endCommand()
  return { commands, nested, fed }
}

/** Words a command line may start with that are not the command. */
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'while', 'until', 'do', 'done', 'for', 'select', 'case', 'esac', 'function', 'coproc', '{', '}', '!', '[[', ']]'])
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/

/** How a wrapper reads its words: its options, then any operands, then the command. */
interface WrapSpec {
  /** Short flags that take a value, attached or as the next word. */
  valued?: string
  /** Short flags whose value is a line a shell runs (`su -c`, `flock -c`, `env -S`). */
  line?: string
  /** Short flags that take no value. */
  bare?: string
  /** Short flags whose optional value can only be attached (`xargs -i{}`). */
  attached?: string
  /** Flags after which nothing runs (`command -v`, `ionice -p`). */
  noRun?: string
  longValued?: string[]
  longLine?: string[]
  longBare?: string[]
  /** Words between the options and the command: timeout's duration, chroot's directory, ssh's host. */
  operands?: number
  /** The command's words are also joined into one line a shell reads (ssh, watch). */
  restIsLine?: boolean
  /** With no command, it reads one from stdin (ssh). */
  stdinWhenEmpty?: boolean
  /** Its command takes more words from stdin (xargs). */
  argsFromStdin?: boolean
  /** Short flags that make the command's words a line a shell reads (`sudo -s`, `sudo -i`). */
  shellFlags?: string
}

const SPECS: Record<string, WrapSpec> = {
  sudo: {
    valued: 'ugpCDhrtTUR',
    bare: 'AbBEeHiKklnNPSsVv',
    shellFlags: 'is',
    longValued: ['--user', '--group', '--prompt', '--close-from', '--chdir', '--host', '--role', '--type', '--command-timeout', '--other-user', '--chroot'],
    longBare: ['--askpass', '--background', '--bell', '--preserve-env', '--edit', '--set-home', '--login', '--remove-timestamp', '--reset-timestamp', '--list', '--non-interactive', '--preserve-groups', '--stdin', '--shell', '--validate']
  },
  doas: { valued: 'uC', bare: 'nsL' },
  pkexec: { longValued: ['--user'], longBare: ['--disable-internal-agent', '--keep-cwd'] },
  env: {
    valued: 'uC',
    line: 'S',
    bare: 'i0v',
    longValued: ['--unset', '--chdir'],
    longLine: ['--split-string'],
    longBare: ['--ignore-environment', '--null', '--debug', '--block-signal', '--default-signal', '--ignore-signal', '--list-signal-handling']
  },
  nohup: {},
  builtin: {},
  unbuffer: { bare: 'p' },
  setsid: { bare: 'cfw', longBare: ['--ctty', '--fork', '--wait'] },
  time: { valued: 'fo', bare: 'apqv', longValued: ['--format', '--output'], longBare: ['--append', '--portability', '--quiet', '--verbose'] },
  command: { bare: 'p', noRun: 'vV' },
  exec: { valued: 'a', bare: 'cl' },
  nice: { valued: 'n', longValued: ['--adjustment'] },
  ionice: { valued: 'cnpPu', bare: 't', noRun: 'pPu', longValued: ['--class', '--classdata', '--pid', '--pgid', '--uid'], longBare: ['--ignore'] },
  timeout: { valued: 'sk', bare: 'v', longValued: ['--signal', '--kill-after'], longBare: ['--preserve-status', '--foreground', '--verbose'], operands: 1 },
  stdbuf: { valued: 'ioe', longValued: ['--input', '--output', '--error'] },
  xargs: {
    valued: 'adEILnPs',
    bare: '0prtx',
    attached: 'eil',
    argsFromStdin: true,
    longValued: ['--arg-file', '--delimiter', '--max-args', '--max-procs', '--max-chars', '--max-lines', '--process-slot-var'],
    longBare: ['--null', '--eof', '--replace', '--interactive', '--no-run-if-empty', '--verbose', '--exit', '--show-limits', '--open-tty']
  },
  watch: {
    valued: 'nq',
    bare: 'bcegprtwx',
    attached: 'd',
    restIsLine: true,
    longValued: ['--interval', '--equexit'],
    longBare: ['--differences', '--beep', '--color', '--no-color', '--errexit', '--chgexit', '--exec', '--no-title', '--no-wrap', '--precise', '--no-rerun']
  },
  flock: {
    valued: 'wE',
    line: 'c',
    bare: 'sxunoF',
    operands: 1,
    longValued: ['--timeout', '--wait', '--conflict-exit-code'],
    longLine: ['--command'],
    longBare: ['--shared', '--exclusive', '--unlock', '--nonblock', '--nb', '--close', '--no-fork', '--verbose']
  },
  chroot: { longValued: ['--userspec', '--groups'], longBare: ['--skip-chdir'], operands: 1 },
  ssh: { valued: 'BbcDEeFIiJLlmOoPpQRSWw', bare: '46AaCfGgKkMNnqsTtVvXxYy', operands: 1, restIsLine: true, stdinWhenEmpty: true },
  busybox: {},
  eval: { restIsLine: true }
}

const RUNUSER: WrapSpec = { valued: 'ugGw', bare: 'lmpfP', longValued: ['--user', '--group', '--supp-group', '--whitelist-environment'] }

/** File names that are stdin: a shell or `source` given one reads its commands from its input. */
const STDIN_FILES = new Set(['/dev/stdin', '/dev/fd/0', '/proc/self/fd/0'])

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'csh', 'tcsh', 'fish', 'ash', 'mksh', 'rbash'])

/** What a wrapper runs: argvs and lines to read in turn. */
interface Unwrapped {
  inner: string[][]
  lines: string[]
  /** It names no command of its own (`sudo` alone, `sh -c` with no line). */
  bare?: boolean
  /** With no command, it reads its commands from stdin. */
  stdin?: boolean
}

/** The words as `spec` reads them, or null for an option it does not know. */
function unwrapBySpec(words: string[], spec: WrapSpec): Unwrapped | null {
  const lines: string[] = []
  let shell = false
  // Options may come before, between and after the operands (`flock FILE -c LINE`,
  // `ssh HOST -t CMD`): the command starts at the first word past them all.
  let operands = spec.operands ?? 0
  let i = 1
  while (i < words.length) {
    const w = words[i]
    if (w === '--') {
      i += 1 + operands
      break
    }
    if (!w.startsWith('-') || w === '-') {
      if (operands === 0) break
      operands--
      i++
      continue
    }
    if (w.startsWith('--')) {
      const eq = w.indexOf('=')
      const name = eq === -1 ? w : w.slice(0, eq)
      const value = eq === -1 ? words[i + 1] : w.slice(eq + 1)
      const step = eq === -1 ? 2 : 1
      if (spec.longLine?.includes(name)) {
        if (value !== undefined) lines.push(value)
        i += step
      } else if (spec.longValued?.includes(name)) i += step
      else if (spec.longBare?.includes(name)) i++
      else return null
      continue
    }
    if (/^-\d+$/.test(w)) {
      // `nice -5`
      i++
      continue
    }
    let consumed = 1
    for (let j = 1; j < w.length; j++) {
      const f = w[j]
      if (spec.noRun?.includes(f)) return { inner: [], lines: [] }
      if (spec.shellFlags?.includes(f)) shell = true
      if (spec.line?.includes(f) || spec.valued?.includes(f)) {
        const value = j + 1 < w.length ? w.slice(j + 1) : words[i + 1]
        if (j + 1 === w.length) consumed = 2
        if (spec.line?.includes(f) && value !== undefined) lines.push(value)
        break
      }
      if (spec.attached?.includes(f)) break
      if (!spec.bare?.includes(f)) return null
    }
    i += consumed
  }
  const rest = words.slice(i)
  if (rest.length === 0) {
    const none = lines.length === 0
    return { inner: [], lines, bare: none, stdin: none && (shell || spec.stdinWhenEmpty === true) }
  }
  if (spec.restIsLine || shell) lines.push(rest.join(' '))
  return { inner: spec === SPECS.eval ? [] : [rest], lines }
}

/** A shell: `-c` takes its first operand as the line; otherwise it runs a file, or reads stdin. */
function unwrapShell(words: string[]): Unwrapped {
  let c = false
  let s = false
  let i = 1
  while (i < words.length) {
    const w = words[i]
    if (w === '--' || w === '-') {
      i++
      break
    }
    if (!/^[-+]/.test(w)) break
    if (/^[-+][oO]$/.test(w) || w === '--rcfile' || w === '--init-file') i += 2
    else {
      if (!w.startsWith('--')) {
        if (w.slice(1).includes('c')) c = true
        if (w.slice(1).includes('s')) s = true
      }
      i++
    }
  }
  const operand = words[i]
  if (c) return operand === undefined ? { inner: [], lines: [], bare: true } : { inner: [], lines: [operand] }
  if (operand === undefined || s || STDIN_FILES.has(operand)) return { inner: [], lines: [], bare: true, stdin: true }
  // A script file: what it holds is not in the line, but nor is it hidden by the line.
  return { inner: [], lines: [] }
}

/** `su` and `runuser` without `-u`: a shell for a user, with `-c` (anywhere) as its line. */
function unwrapSu(words: string[]): Unwrapped {
  const lines: string[] = []
  for (let i = 1; i < words.length; i++) {
    const w = words[i]
    if (w === '--') break
    const long = /^--(command|session-command)(=(.*))?$/.exec(w)
    if (long) {
      const v = long[2] !== undefined ? long[3] : words[++i]
      if (v !== undefined) lines.push(v)
      continue
    }
    const at = /^-[A-Za-z]*c/.test(w) ? w.indexOf('c') : -1
    if (at !== -1) {
      const v = at + 1 < w.length ? w.slice(at + 1) : words[++i]
      if (v !== undefined) lines.push(v)
    }
  }
  return lines.length ? { inner: [], lines } : { inner: [], lines: [], bare: true, stdin: true }
}

/** `find … -exec cmd … ;`: every command its -exec, -execdir, -ok and -okdir run. */
function unwrapFind(words: string[]): Unwrapped {
  const inner: string[][] = []
  for (let i = 1; i < words.length; i++) {
    if (!['-exec', '-execdir', '-ok', '-okdir'].includes(words[i])) continue
    let j = i + 1
    while (j < words.length && words[j] !== ';' && words[j] !== '+') j++
    inner.push(words.slice(i + 1, j))
    i = j
  }
  return { inner, lines: [] }
}

/** A wrapper the specs do not cover, or an option they do not know: every later word may start the command. */
function unwrapByGuess(words: string[]): Unwrapped {
  const inner: string[][] = []
  for (let k = 1; k < words.length; k++) inner.push(words.slice(k))
  return { inner, lines: words.slice(1).filter((w) => /[\s;&|`]|\$\(/.test(w)) }
}

/** What the head of `words` wraps, or null when it runs no other command. */
function unwrap(words: string[]): (Unwrapped & { guessed?: boolean }) | null {
  const name = path.posix.basename(words[0])
  if (SHELLS.has(name)) return unwrapShell(words)
  if (name === 'su') return unwrapSu(words)
  if (name === 'runuser') {
    // `runuser -u USER -- CMD` runs CMD; without -u it is su.
    if (!words.some((w) => w === '-u' || w.startsWith('--user'))) return unwrapSu(words)
    return unwrapBySpec(words, RUNUSER) ?? { ...unwrapByGuess(words), guessed: true }
  }
  if (name === 'find') return unwrapFind(words)
  if (name === 'source' || name === '.' || name === 'at' || name === 'batch') {
    // They run what a file or stdin holds; the file is named, stdin is not.
    const file = name === 'source' || name === '.' ? words.length > 1 && !STDIN_FILES.has(words[1]) : words.includes('-f')
    return file ? { inner: [], lines: [] } : { inner: [], lines: [], bare: true, stdin: true }
  }
  if (name === 'sudoedit') return null
  const spec = SPECS[name]
  if (spec) return unwrapBySpec(words, spec) ?? { ...unwrapByGuess(words), guessed: true }
  if (WRAPPERS.has(name)) return { ...unwrapByGuess(words), guessed: true }
  return null
}

function hidden(why: string): OperatorCmdVerdict {
  return { hidden: why }
}

/** What a command is read under: whether stdin may carry commands, and the words xargs fills in. */
interface Reading {
  fed: boolean
  /** xargs' replace strings (`-I {}`): a command word holding one comes from xargs' input. */
  holes: string[]
}

/** The replace string of `xargs -I R`, `-iR`, `-i` or `--replace[=R]`, if any. */
function xargsReplace(words: string[]): string | null {
  for (let i = 1; i < words.length; i++) {
    const w = words[i]
    if (w === '-I') return words[i + 1] ?? null
    const m = /^-I(.+)$/.exec(w) ?? /^-i(.*)$/.exec(w) ?? /^--replace(?:=(.*))?$/.exec(w)
    if (m) return m[1] || '{}'
    if (!w.startsWith('-')) break
  }
  return null
}

/** One simple command: the denylist on it, then on whatever it wraps. */
function checkWords(raw: string[], at: Reading, depth: number, walk: Walk, guess = false): OperatorCmdVerdict {
  if (++walk.checks > MAX_CHECKS || depth > MAX_DEPTH) return hidden('it wraps commands deeper than Argos reads')
  let words = raw
  while (words.length && (ASSIGNMENT.test(words[0]) || KEYWORDS.has(words[0]))) words = words.slice(1)
  if (words.length === 0) return null
  const hit = matchDenylist(words)
  if (hit) return { denied: hit }
  if (!guess) {
    if (/[$`]/.test(words[0])) return hidden(`its command word '${words[0]}' is an expansion`)
    // A glob or brace expansion names the command only once the shell expands it.
    if (words[0] !== '[' && /[*?]|\[.*\]|\{[^}]*(,|\.\.)[^}]*\}/.test(words[0])) {
      return hidden(`its command word '${words[0]}' is a pattern the shell expands`)
    }
    if (at.holes.some((h) => words[0].includes(h))) return hidden(`its command word '${words[0]}' is filled in by xargs`)
  }

  const u = unwrap(words)
  if (!u) return null
  const name = path.posix.basename(words[0])
  let inner = at
  if (!u.guessed) {
    if (u.stdin && at.fed) return hidden(`'${name}' reads the commands it runs from its input`)
    if (SPECS[name]?.argsFromStdin && u.inner.length) {
      if (isBare(u.inner[0], depth + 1, walk)) return hidden(`'${name}' takes the command it runs from its input`)
      const hole = xargsReplace(words)
      if (hole) inner = { ...at, holes: [...at.holes, hole] }
    }
  }
  for (const w of u.inner) {
    const v = checkWords(w, inner, depth + 1, walk, u.guessed)
    if (v) return v
  }
  for (const line of u.lines) {
    const v = checkLine(line, inner, depth + 1, walk)
    if (v) return v
  }
  return null
}

/** Whether `words` name no command of their own once unwrapped (`sudo`, `sh -c`, `env -i`). */
function isBare(raw: string[], depth: number, walk: Walk): boolean {
  if (++walk.checks > MAX_CHECKS || depth > MAX_DEPTH) return true
  let words = raw
  while (words.length && ASSIGNMENT.test(words[0])) words = words.slice(1)
  if (words.length === 0) return true
  const u = unwrap(words)
  if (!u || u.guessed || u.lines.length) return false
  return u.inner.length === 0 ? u.bare === true : u.inner.every((w) => isBare(w, depth + 1, walk))
}

function checkLine(line: string, outer: Reading, depth: number, walk: Walk): OperatorCmdVerdict {
  if (++walk.checks > MAX_CHECKS || depth > MAX_DEPTH) return hidden('it wraps commands deeper than Argos reads')
  const split = splitLine(line)
  if (!split) return hidden('a quote is left open, so where its words end cannot be read')
  const at = { ...outer, fed: outer.fed || split.fed }
  for (const words of split.commands) {
    const v = checkWords(words, at, depth, walk)
    if (v) return v
  }
  for (const n of split.nested) {
    const v = checkLine(n, at, depth + 1, walk)
    if (v) return v
  }
  return null
}

/**
 * The denylist over a line for the operator: the name of the shape it runs, a reason the
 * command it runs cannot be read from it, or null.
 */
export function operatorLineVerdict(line: string): OperatorCmdVerdict {
  return checkLine(line, { fed: false, holes: [] }, 0, { checks: 0 })
}
