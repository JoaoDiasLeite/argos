import { execFile, spawn } from 'child_process'
import { powershellExe, systemExe } from './local-exe'
import * as fs from 'fs'
import { getHiddenDistros } from './store'
import { parseHistoryLines } from './sftp-pure'
import { t } from './i18n'
import { oneShotCommand, oneShotStdin, stopChildTree, wslExecArgs, type OneShotOptions } from './wsl-oneshot-pure'
import { claudeHelpConfinesRun } from './forge-text-run-pure'
import { decodeWslOutput, distrosToProbe, parseDistroList, parseRunningNames, probeAll, probeCache, resolveRunning } from './wsl-list-pure'

export interface WslDistro {
  name: string
  isDefault: boolean
  /** The distro's VM is up right now — the STATE column of `wsl -l -v`. Mirrors the
   *  renderer-side type in src/renderer/src/types.ts. */
  running: boolean
}

const isWindows = process.platform === 'win32'

/** One wsl.exe listing call; null when it failed or printed nothing. Always bounded. */
function wslList(args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      systemExe('wsl.exe'),
      args,
      { encoding: 'buffer', windowsHide: true, timeout: 10_000 },
      (err, stdoutBuf) => {
        // A non-zero exit means there is no list to parse: on a machine where the WSL
        // feature is not enabled, wsl.exe prints its usage text (to stdout, UTF-16LE) and
        // exits 1 — every line of that help once rendered as a distro named "Usage:",
        // "Arguments:", "--install"… so never parse output from a failed call.
        if (err || !stdoutBuf?.length) return resolve(null)
        resolve(decodeWslOutput(Buffer.from(stdoutBuf)))
      }
    )
  })
}

/**
 * Enumerate installed WSL distros. Neither call starts a distro. The STATE column is
 * localised, so which distros are up comes from `--running --quiet` (names only) instead
 * of comparing a word — see wsl-list-pure.ts.
 */
export async function listDistros(): Promise<WslDistro[]> {
  if (!isWindows) return []
  const [verbose, runningText] = await Promise.all([
    wslList(['--list', '--verbose']),
    wslList(['--list', '--running', '--quiet'])
  ])
  if (verbose === null) return []
  const rows = parseDistroList(verbose)
  // With nothing running wsl.exe may exit non-zero, which reads as "unknown" here; the
  // fallback inside resolveRunning then yields "not running" for a non-English listing
  // and is right for an English one.
  const running = resolveRunning(
    rows,
    runningText === null ? null : parseRunningNames(runningText, rows.map((r) => r.name))
  )
  // `running` means "the VM is up right now", NOT "reachable" — a stopped distro is
  // perfectly usable, WSL just boots it on connect, so RemoteView must not render it as
  // an error.
  return rows.map((r) => ({ name: r.name, isDefault: r.isDefault, running: running.has(r.name) }))
}

// Run `claude`/`node` through an INTERACTIVE login shell. Per-user version managers (nvm,
// asdf, fnm) typically only initialize in interactive shells — Ubuntu's ~/.bashrc returns
// early for non-interactive ones — so a plain `bash -lc` would miss an nvm-provided node and
// fall back to a stale system node. Stdout shell-init noise is ignored by the stream parser
// (non-JSON lines are skipped); job-control warnings on stderr only surface on non-zero exit.
const CLAUDE_SHELL_FLAG = '-lic'

const SKIP_DISTROS = new Set(['docker-desktop', 'docker-desktop-data'])

/**
 * Resolve a distro's $HOME (starts the distro; times out fast if unreachable).
 *
 * Deliberately does NOT use a login shell (`bash -lc`) to read the variable. A login
 * shell sources the user's init files (~/.profile, ~/.bashrc), and on at least one real
 * distro that init runs `sudo` to start background services (postgres/redis) plus prints
 * assorted startup noise. With no tty attached, `sudo` blocks on a password prompt that
 * never resolves, so the probe hangs/fails, `wslHome` returns null, and the caller drops
 * the ENTIRE distro (its projects/sessions vanish, or its credentials path is skipped).
 * `printenv` is coreutils (always present) and reads the variable itself; `--` hands it to
 * the distro's default shell, but nothing asks that shell for a login or an interactive
 * session — no rc files, no sudo, no noise — so this stays fast and reliable regardless of
 * what a given distro's shell init does.
 */
export function wslHome(distro: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      systemExe('wsl.exe'),
      ['-d', distro, '--', 'printenv', 'HOME'],
      { encoding: 'utf8', windowsHide: true, timeout: 8000 },
      (err, stdout) => {
        if (err) return resolve(null)
        // printenv emits just the value, but stay defensive in case anything precedes it
        // (e.g. distro-level MOTD written to stdout) — take the first absolute-path line.
        const home = (stdout || '')
          .trim()
          .split('\n')
          .map((l) => l.trim())
          .find((l) => l.startsWith('/'))
        resolve(home ?? null)
      }
    )
  })
}

export interface WslClaudeRoot {
  distro: string
  projectsDir: string
  claudeJsonPath: string
}

export interface WslCredentialsPath {
  distro: string
  /** Windows-side UNC path to the distro's ~/.claude/.credentials.json. */
  credentialsPath: string
}

/**
 * For every reachable WSL distro, resolve the Windows-side UNC path to its
 * ~/.claude/.credentials.json — so plan-usage can read a distro's Claude Code
 * OAuth token with plain fs, the same way getWslClaudeRoots reads its projects.
 * Distros without a credentials file are skipped silently.
 */
/**
 * The Windows-side root of a distro's filesystem. `\\wsl.localhost\<distro>` is the
 * modern name, but it can stop answering for one distro while `\\wsl$\<distro>` still
 * does — seen on 2026-10-02 with Ubuntu-DevOps, where `Test-Path \\wsl.localhost\...`
 * was false and `\\wsl$\...` true, and Projects silently showed 7 of 134 transcripts.
 * Probed once a minute per distro so a flap is picked up without a restart.
 */
const shareRootCache = new Map<string, { root: string; at: number }>()
export function wslShareRoot(distro: string): string {
  const cached = shareRootCache.get(distro)
  if (cached && Date.now() - cached.at < 60_000) return cached.root
  const modern = `\\\\wsl.localhost\\${distro}`
  const legacy = `\\\\wsl$\\${distro}`
  let root = modern
  try {
    if (!fs.existsSync(modern) && fs.existsSync(legacy)) root = legacy
  } catch {
    // keep the modern name; a probe error says nothing about which works
  }
  shareRootCache.set(distro, { root, at: Date.now() })
  return root
}

export async function getWslCredentialsPaths(
  wake = true
): Promise<{ paths: WslCredentialsPath[]; sleeping: string[] }> {
  if (!isWindows) return { paths: [], sleeping: [] }
  const distros = await listDistros()
  const hidden = new Set(getHiddenDistros())
  const out: WslCredentialsPath[] = []
  // Reading a distro's files (even over the UNC share) boots its VM. A background poll
  // passes wake=false so a stopped distro stays stopped; only a user action wakes one.
  const sleeping: string[] = []
  for (const d of distros) {
    if (SKIP_DISTROS.has(d.name) || hidden.has(d.name)) continue
    if (!wake && !d.running) {
      sleeping.push(d.name)
      continue
    }
    const home = await wslHome(d.name)
    if (!home) continue
    const unc = `${wslShareRoot(d.name)}${home.replace(/\//g, '\\')}`
    const credentialsPath = `${unc}\\.claude\\.credentials.json`
    try {
      if (fs.existsSync(credentialsPath)) out.push({ distro: d.name, credentialsPath })
    } catch {
      // not reachable — skip
    }
  }
  return { paths: out, sleeping }
}

/**
 * For every reachable WSL distro that has Claude Code data, return Windows-side UNC paths
 * to its ~/.claude so the existing fs-based parsing can read it directly.
 */
export async function getWslClaudeRoots(wake = true): Promise<WslClaudeRoot[]> {
  if (!isWindows) return []
  const distros = await listDistros()
  // `wake` false is a background poll: a stopped distro is left alone, since resolving its
  // $HOME or touching its share would boot it. Only a user action passes true. The homes
  // are resolved side by side (see probeAll).
  const probed = distrosToProbe(distros, { wake, skip: SKIP_DISTROS, hidden: new Set(getHiddenDistros()) })
  const roots: WslClaudeRoot[] = []
  for (const { distro: d, value: home } of await probeAll(probed, sourceHome)) {
    if (!home) continue
    const unc = `${wslShareRoot(d.name)}${home.replace(/\//g, '\\')}`
    const projectsDir = `${unc}\\.claude\\projects`
    try {
      if (fs.existsSync(projectsDir)) {
        roots.push({ distro: d.name, projectsDir, claudeJsonPath: `${unc}\\.claude.json` })
      }
    } catch {
      // not reachable — skip
    }
  }
  return roots
}

/**
 * $HOME per distro for the source probes, kept a minute. `getSources` asks for the
 * Claude Code roots and the Codex homes back to back, and each `wslHome` boots a
 * `wsl.exe`; without this every refresh paid that twice per distro. A distro that failed
 * to answer is remembered for half a minute: long enough that the second read of the same
 * refresh does not wait out its timeout again, short enough that starting it by hand shows
 * its chats on the next refresh.
 */
const sourceHome = probeCache(wslHome, { okMs: 60_000, failMs: 30_000 })

export interface WslCodexHome {
  distro: string
  /** Windows-side UNC path to the distro's ~/.codex (a CODEX_HOME). */
  home: string
}

/**
 * For every reachable WSL distro that has Codex conversations, the Windows-side UNC
 * path to its ~/.codex. A Codex chat started in a distro's shell writes there, so
 * without this its transcripts exist on disk and nothing lists them. Same skipping as
 * `getWslClaudeRoots`; a home without a `sessions` dir is no source.
 */
export async function getWslCodexHomes(wake = true): Promise<WslCodexHome[]> {
  if (!isWindows) return []
  const distros = await listDistros()
  const probed = distrosToProbe(distros, { wake, skip: SKIP_DISTROS, hidden: new Set(getHiddenDistros()) })
  const out: WslCodexHome[] = []
  for (const { distro: d, value: home } of await probeAll(probed, sourceHome)) {
    if (!home) continue
    const codexHome = `${wslShareRoot(d.name)}${home.replace(/\//g, '\\')}\\.codex`
    try {
      if (fs.existsSync(`${codexHome}\\sessions`)) out.push({ distro: d.name, home: codexHome })
    } catch {
      // not reachable — skip
    }
  }
  return out
}

/** Claude Code requires a modern Node; older majors can't even parse the CLI bundle. */
const MIN_NODE_MAJOR = 18

/**
 * Does this distro start and run a command? Nothing more. This is what the Remote & WSL
 * list's status dot reflects, so it deliberately does NOT probe Node or Claude Code — a
 * distro can be perfectly usable without them, and conflating the two meant the dot
 * answered the wrong question. Use testDistroClaude for that.
 *
 * A cold distro has to boot first, hence the same generous timeout as the Claude probe.
 */
export function testDistro(distro: string): Promise<{ ok: boolean; message: string }> {
  if (!isWindows) return Promise.resolve({ ok: false, message: t('main.wsl.windowsOnly') })
  return new Promise((resolve) => {
    const startedAt = Date.now()
    execFile(
      systemExe('wsl.exe'),
      ['-d', distro, '--', 'sh', '-c', 'printf "%s@%s" "$(whoami)" "$(hostname)"'],
      { encoding: 'utf8', windowsHide: true, timeout: 20000 },
      (err, stdout, stderr) => {
        const who = (stdout || '').trim()
        if (who) {
          return resolve({ ok: true, message: t('main.wsl.startedAs', { who, ms: Date.now() - startedAt }) })
        }
        resolve({
          ok: false,
          message: (stderr || '').trim() || (err ? err.message : t('main.wsl.noResponse'))
        })
      }
    )
  })
}

/**
 * Probes Node and Claude Code inside the distro — the "is Claude Code actually installed and
 * runnable over there" check, which is a separate question from whether the distro starts
 * (see testDistro).
 */
export function testDistroClaude(distro: string): Promise<{ ok: boolean; message: string }> {
  if (!isWindows) return Promise.resolve({ ok: false, message: t('main.wsl.windowsOnly') })
  return new Promise((resolve) => {
    // Probe Node and Claude together so we can blame an old/missing Node for a CLI that
    // won't start, rather than surfacing a raw SyntaxError stack trace.
    const probe = 'node -v 2>/dev/null || echo __NONODE__; echo __CLAUDE__; claude --version 2>&1 | head -5'
    execFile(
      systemExe('wsl.exe'),
      ['-d', distro, '--', 'bash', CLAUDE_SHELL_FLAG, probe],
      { encoding: 'utf8', windowsHide: true, timeout: 20000 },
      (err, stdout, stderr) => {
        const [nodePartRaw, claudePartRaw = ''] = (stdout || '').split('__CLAUDE__')
        const nodeOut = (nodePartRaw || '').trim()
        const claudeOut = claudePartRaw.trim()
        const nodeMissing = !nodeOut || nodeOut.includes('__NONODE__')
        const nodeMajorMatch = nodeOut.match(/v(\d+)\./)
        const nodeMajor = nodeMajorMatch ? parseInt(nodeMajorMatch[1], 10) : null

        const firstLine = claudeOut.split('\n')[0] ?? ''
        const looksLikeVersion = /\d+\.\d+\.\d+/.test(firstLine)
        // The signature of a too-old Node failing to parse the modern CLI bundle.
        const looksBroken = /SyntaxError|Unexpected token|cli\.js|node:module|ERR_[A-Z_]+/.test(claudeOut)

        if (looksLikeVersion && !looksBroken) {
          // `claude` works. Only note the Node version when the probe's `node` is itself
          // modern — under a version manager that node may be the stale system one while
          // claude actually runs on a newer node, so a "Node v12" note would mislead.
          const suffix = nodeMajor !== null && nodeMajor >= MIN_NODE_MAJOR ? ` · Node ${nodeOut}` : ''
          return resolve({ ok: true, message: `${firstLine}${suffix}` })
        }

        if (nodeMissing) {
          return resolve({
            ok: false,
            message: t('main.wsl.nodeMissing')
          })
        }
        if (nodeMajor !== null && nodeMajor < MIN_NODE_MAJOR) {
          return resolve({
            ok: false,
            message: t('main.wsl.nodeTooOld', { version: nodeOut, min: MIN_NODE_MAJOR })
          })
        }
        if (looksBroken) {
          return resolve({
            ok: false,
            message: !nodeMissing
              ? t('main.wsl.claudeBrokenWithNode', { version: nodeOut, min: MIN_NODE_MAJOR })
              : t('main.wsl.claudeBroken', { min: MIN_NODE_MAJOR })
          })
        }
        const notFound = !claudeOut || /not found|no such file|command not found/i.test(claudeOut)
        if (notFound) {
          return resolve({
            ok: false,
            message: t('main.wsl.claudeNotFound')
          })
        }
        resolve({
          ok: false,
          message: claudeOut.slice(0, 300) || (stderr || '').trim() || (err ? err.message : t('main.wsl.claudeNotFoundShort'))
        })
      }
    )
  })
}

/**
 * The script that answers "can the CLI in this distro read the clipboard image itself?".
 *
 * It is Claude Code's own list of readers, in its own order, taken out of the 2.1.250
 * bundle rather than guessed: `wl-paste`, then `xclip`, then — a branch it only adds
 * when it detects WSL — Windows' powershell over interop, falling back to the absolute
 * /mnt/c path for a distro whose PATH carries no Windows entries
 * (`appendWindowsPath = false`).
 *
 * The powershell branches are *run*, not merely located, because locating them proves
 * nothing: a distro can have /mnt/c mounted with `interop.enabled = false`, where the
 * .exe sits right there and executing it fails. `-Command exit` starts and stops it
 * with no work and no window, in about half a second.
 *
 * Every command is written as a literal, never through a variable: `command -v` in a
 * `sh` assignment came back empty on a distro where the same substitution inside `echo`
 * printed the path, and a `"$ps"` built that way failed to execute what a bare
 * `powershell.exe` on the very same line ran fine.
 */
const CLIPBOARD_IMAGE_PROBE = [
  'command -v wl-paste >/dev/null 2>&1 && exit 0',
  'command -v xclip >/dev/null 2>&1 && exit 0',
  'powershell.exe -NoProfile -NonInteractive -Command exit >/dev/null 2>&1 && exit 0',
  '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -NoProfile -NonInteractive -Command exit >/dev/null 2>&1'
].join('\n')

/** Answered once per distro, for as long as the answer is yes — see below. */
const clipboardImageCapable = new Map<string, Promise<boolean>>()

/**
 * Whether the CLI running inside `distro` can reach the Windows clipboard's image on
 * its own.
 *
 * This is what decides whether a picture pasted into a WSL terminal becomes a proper
 * attachment (`[Image #1]`) or a path typed at the prompt: when the distro can read the
 * clipboard, the gesture is handed to the CLI as its own Alt+V; when it cannot, Argos
 * writes the image into the distro's /tmp instead (see `clipboard:image-to-file`).
 *
 * A "no" is not remembered: installing `wl-clipboard` is the obvious fix for a distro
 * that answers no, and it would be an odd fix that needed the app restarted to take.
 * A "yes" cannot go stale in any way that matters, so it is kept.
 */
export function wslClipboardImageCapable(distro: string): Promise<boolean> {
  if (!isWindows) return Promise.resolve(false)
  const cached = clipboardImageCapable.get(distro)
  if (cached) return cached
  const probe = new Promise<boolean>((resolve) => {
    execFile(
      systemExe('wsl.exe'),
      ['-d', distro, '--', 'sh', '-c', CLIPBOARD_IMAGE_PROBE],
      // Same generous timeout as the other probes: a cold distro has to boot first.
      { encoding: 'utf8', windowsHide: true, timeout: 20000 },
      (err) => resolve(!err)
    )
  })
  clipboardImageCapable.set(distro, probe)
  void probe.then((ok) => {
    if (!ok) clipboardImageCapable.delete(distro)
  })
  return probe
}

/** Distros whose Claude Code listed every flag of a confined run. A "no" is not kept:
 *  updating Claude Code in the distro is the fix, and it should take without a restart. */
const confinedRunCapable = new Set<string>()

/**
 * Whether the distro's `claude` takes every flag runWslOneShot confines a run with
 * (claudeHelpConfinesRun), read from its `--help`. False when the help cannot be read.
 */
export function wslClaudeConfinesRun(distro: string): Promise<boolean> {
  if (!isWindows) return Promise.resolve(false)
  if (confinedRunCapable.has(distro)) return Promise.resolve(true)
  return new Promise((resolve) => {
    execFile(
      systemExe('wsl.exe'),
      ['-d', distro, '--', 'bash', CLAUDE_SHELL_FLAG, 'claude --help'],
      // A cold distro has to boot first, as in the other probes.
      { encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        const ok = !err && claudeHelpConfinesRun(stdout || '')
        if (ok) confinedRunCapable.add(distro)
        resolve(ok)
      }
    )
  })
}

/**
 * Run a one-shot headless `claude -p` inside a distro and capture its full output — used
 * for the forge backfill when the forge's MCP server is defined inside WSL. The run gets
 * that one server (`mcpServers`) and the tools in `allowedTools`, and nothing of the
 * distro's own configuration (see oneShotCommand). Call wslClaudeConfinesRun first: a CLI
 * that does not know those flags is not to be given the run.
 * Returns the concatenated assistant text (or the final result string). `signal` stops the
 * run (and everything under wsl.exe) when it aborts, as the bound does.
 */
export function runWslOneShot(
  distro: string,
  prompt: string,
  opts: OneShotOptions & { mcpServers: Record<string, unknown>; timeoutMs?: number; signal?: AbortSignal }
): Promise<{ ok: boolean; text: string; error?: string }> {
  if (!isWindows) return Promise.resolve({ ok: false, text: '', error: t('main.wsl.windowsOnly') })
  if (opts.signal?.aborted) return Promise.resolve({ ok: false, text: '', error: String(opts.signal.reason) })
  return new Promise((resolve) => {
    const cmd = oneShotCommand(opts)
    const child = spawn(systemExe('wsl.exe'), wslExecArgs(distro, ['bash', CLAUDE_SHELL_FLAG, cmd]), {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    const stop = () =>
      stopChildTree(child, process.platform, (args) =>
        spawn(systemExe('taskkill.exe'), args, { windowsHide: true, stdio: 'ignore' }).on('error', () => {})
      )
    let out = ''
    let stderr = ''
    let done = false
    const onAbort = () => {
      stop()
      finish({ ok: false, text: '', error: String(opts.signal?.reason) })
    }
    const finish = (r: { ok: boolean; text: string; error?: string }) => {
      if (done) return
      done = true
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      resolve(r)
    }
    const timer = setTimeout(() => {
      stop()
      finish({ ok: false, text: '', error: t('main.wsl.timedOut', { s: (opts.timeoutMs ?? 120000) / 1000 }) })
    }, opts.timeoutMs ?? 120000)
    opts.signal?.addEventListener('abort', onAbort, { once: true })

    child.stdout?.on('data', (d: Buffer) => (out += d.toString('utf8')))
    child.stderr?.on('data', (d: Buffer) => (stderr += d.toString('utf8')))
    child.on('error', (e) => {
      clearTimeout(timer)
      finish({ ok: false, text: '', error: e.message })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      // Parse the stream-json lines: accumulate assistant text; honour the final result.
      let text = ''
      let resultErr: string | undefined
      for (const line of out.split('\n')) {
        const t = line.trim()
        if (!t.startsWith('{')) continue
        try {
          const msg = JSON.parse(t)
          if (msg.type === 'assistant') {
            for (const b of msg.message?.content ?? []) if (b.type === 'text') text += b.text
          } else if (msg.type === 'result') {
            if (msg.subtype && msg.subtype !== 'success') resultErr = msg.result ?? msg.subtype
            else if (typeof msg.result === 'string' && !text.trim()) text = msg.result
          }
        } catch {
          /* non-JSON shell noise — skip */
        }
      }
      if (resultErr) return finish({ ok: false, text, error: resultErr })
      if (code && code !== 0 && !text.trim()) {
        return finish({ ok: false, text: '', error: stderr.trim().slice(0, 500) || t('main.wsl.claudeExited', { code }) })
      }
      finish({ ok: true, text })
    })

    child.stdin?.end(oneShotStdin(opts.mcpServers, prompt))
  })
}

const HISTORY_FILES = ['.bash_history', '.zsh_history']

/**
 * Read a WSL distro's shell history for the "Connect" session view — the WSL analog of
 * sftpHistory in sftp.ts. Resolves $HOME first (wslHome, which deliberately avoids a login
 * shell — see its own comment), then `cat`s the history file directly via an argv array
 * (no shell string built from user input). Reuses parseHistoryLines (sftp-pure.ts) to parse.
 */
export async function wslHistory(distro: string): Promise<{ ok: boolean; commands?: string[]; error?: string }> {
  if (!isWindows) return { ok: false, error: t('main.wsl.windowsOnly') }
  const home = await wslHome(distro)
  if (!home) return { ok: false, error: t('main.files.noHomeDir') }

  for (const name of HISTORY_FILES) {
    const filePath = `${home}/${name}`
    const raw = await new Promise<string | null>((resolve) => {
      execFile(
        systemExe('wsl.exe'),
        wslExecArgs(distro, ['cat', '--', filePath]),
        { encoding: 'utf8', windowsHide: true, timeout: 8000 },
        (err, stdout) => resolve(err ? null : stdout)
      )
    })
    if (raw !== null) return { ok: true, commands: parseHistoryLines(raw) }
  }
  return { ok: true, commands: [] }
}

/**
 * Windows paths as `distro` names them, in the same order — null for one it cannot reach
 * (a drive it has not mounted). Null for the whole call when the distro could not be
 * asked, so the caller can fall back to its own reading.
 *
 * The distro's own `wslpath` answers rather than a `/mnt/<letter>` rule of ours, because
 * where drives are mounted is the distro's choice: `[automount] root` in its wsl.conf
 * moves them, and only the distro knows. One spawn for every path, and `-e` rather than
 * `--`, which hands the command line to the default shell and loses the quoting.
 */
export function wslToLinuxPaths(distro: string, paths: string[]): Promise<(string | null)[] | null> {
  if (!isWindows || !paths.length) return Promise.resolve(null)
  return new Promise((resolve) => {
    execFile(
      systemExe('wsl.exe'),
      ['-d', distro, '-e', 'sh', '-c', 'for p; do wslpath -u "$p" 2>/dev/null || echo; done', 'sh', ...paths],
      // Generous, like the other probes: a cold distro has to boot first.
      { encoding: 'utf8', windowsHide: true, timeout: 20000 },
      (err, stdout) => {
        const lines = String(stdout ?? '').split('\n')
        if (err || lines.length < paths.length) return resolve(null)
        resolve(paths.map((_, i) => lines[i] || null))
      }
    )
  })
}

/** Convert a \\wsl.localhost\<distro>\home\… (or \\wsl$\…) UNC path to its Linux path. */
export function uncToWslPath(p: string | undefined): string | null {
  if (!p) return null
  const m = p.match(/^\\\\wsl(?:\.localhost|\$)\\[^\\]+\\(.*)$/i)
  if (!m) return null
  return '/' + m[1].replace(/\\/g, '/')
}

/**
 * Drive letters mapped to a WSL distro's root, as `{ 'z:': 'Ubuntu-DevOps' }`.
 *
 * `net use` would answer this too, but its columns are localised and its rows wrap, so
 * a long distro name could break the parse on one machine and not another. `Get-PSDrive`
 * is asked for exactly the two fields we want, in a shape we choose.
 *
 * Used by the sidebar to recognise that `Z:\home\me\proj` and
 * `\\wsl.localhost\Ubuntu-DevOps\home\me\proj` are the same project.
 */
export function listWslDriveMap(): Promise<Record<string, string>> {
  if (!isWindows) return Promise.resolve({})
  return new Promise((resolve) => {
    execFile(
      powershellExe(),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "Get-PSDrive -PSProvider FileSystem | Where-Object DisplayRoot | ForEach-Object { $_.Name + '=' + $_.DisplayRoot }"
      ],
      { windowsHide: true, timeout: 10_000 },
      (err, stdout) => {
        if (err && !stdout) return resolve({})
        const map: Record<string, string> = {}
        for (const line of String(stdout).split(/\r?\n/)) {
          // `Z=\\wsl.localhost\Ubuntu-DevOps` — anything not pointing at a distro root
          // (an ordinary SMB share, say) is none of this map's business.
          const m = line.trim().match(/^([A-Za-z])=\\\\wsl(?:\.localhost|\$)\\([^\\]+)\\?$/i)
          if (m) map[`${m[1].toLowerCase()}:`] = m[2]
        }
        resolve(map)
      }
    )
  })
}
