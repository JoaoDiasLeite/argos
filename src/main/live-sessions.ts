import type { WaitReason } from '../shared/wait-reason'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { getSources } from './claude-data'
import { readJsonFile } from './json-file'
import { BrowserWindow } from 'electron'
import { listDistros, wslShareRoot } from './wsl'
import {
  isSameDomain,
  linuxMachineId,
  parseRegistryEntry,
  pidDomainFor,
  procStartFromStat,
  type RegistryEntry
} from './live-sessions-pure'

/**
 * Which `claude` processes are running right now, read from Claude Code's own
 * registry rather than inferred from the process table.
 *
 * The registry is a sibling of the `projects/` directory this app already reads:
 * one `<pid>.json` per live session, written by the CLI itself. That is the only
 * source of truth here — Argos never decides that some process "looks like" a
 * session, because the next step after knowing which process holds a conversation
 * is signalling it.
 *
 * Read-only, and it sends no signals. The one syscall it makes against a foreign
 * process is `process.kill(pid, 0)`, the existence probe, and even that is withheld
 * for entries from another PID space — see below.
 */

export interface LiveSession {
  pid: number
  sessionId: string
  cwd: string
  name: string
  status: 'busy' | 'idle' | 'unknown'
  waiting?: WaitReason
  kind: string
  version?: string
  startedAt: number
  updatedAt: number
  sourceId: string
  sourceLabel: string
  foreign: boolean
}

/**
 * This process's PID domain, in the registry's own shape.
 *
 * The identity half is the *machine* name, not the account name: the observed value
 * on this machine is `win32:joao-leite`, which is `os.hostname()` lower-cased —
 * `os.userInfo().username` is `JoãoLeite` and would never match. Worth stating,
 * because "pid domain" reads like it should be about the user.
 */
function ourPidDomain(): string {
  return pidDomainFor(process.platform, os.hostname())
}

/**
 * Does a process with this pid exist?
 *
 * Signal 0 performs the permission and existence checks without delivering anything.
 * `ESRCH` is the only answer that means gone: `EPERM` means the process is there and
 * owned by someone else, and reading that as "dead" would drop a real session off
 * the list.
 *
 * Only ever called for a pid in our own domain — see the caller.
 */
function pidExists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** The registry directory for a source, beside its `projects/`. */
function registryDir(projectsDir: string): string {
  return path.join(path.dirname(projectsDir), 'sessions')
}

function readEntries(dir: string): unknown[] {
  let files: string[]
  try {
    // `.json` only. The directory also holds `<pid>.<hash>.key` files belonging to
    // the CLI's messaging layer; they are not ours to read.
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'))
  } catch {
    // No registry directory means no live sessions for this source, which is the
    // normal state for a machine that has never run the CLI from it.
    return []
  }
  const out: unknown[] = []
  for (const f of files) {
    try {
      out.push(readJsonFile(path.join(dir, f)))
    } catch {
      // A file being written as we read it, or one left half-flushed by a crash.
      // Skipping it costs one row on a list that refreshes every few seconds.
    }
  }
  return out
}

/**
 * Which of a WSL source's registry entries name a process that is actually running,
 * checked against the distro's own `/proc` rather than assumed from the registry file
 * outliving it.
 *
 * A foreign pid must still never be *signalled* — that guard is unchanged. But a WSL
 * distro's filesystem is mounted right here at `\\wsl.localhost\<distro>`, and its
 * `/proc` is a plain, cheap `fs` read, not a signal into our PID space. So instead of
 * listing every entry on the strength of a file that may have outlived its process by
 * months, each one is checked against the PID space it actually names.
 */
async function liveWslEntries(distro: string, entries: RegistryEntry[]): Promise<RegistryEntry[]> {
  const root = wslShareRoot(distro)

  let machineId: string | null = null
  try {
    machineId = (await fs.promises.readFile(path.join(root, 'etc', 'machine-id'), 'utf8'))
      .trim()
      .toLowerCase()
  } catch {
    // Unreadable machine-id just means the identity check is skipped, not that the
    // distro is unreachable — the /proc read below is the one that decides that.
  }

  let pids: Set<string>
  try {
    pids = new Set(
      (await fs.promises.readdir(path.join(root, 'proc'))).filter((n) => /^\d+$/.test(n))
    )
  } catch {
    // An unreachable or stopped distro has no live claude. Returning every entry
    // unchecked here is exactly the bug being fixed — months of dead registry files
    // read as running rows — so an unreadable /proc means none of them are live.
    return []
  }

  const checks = await Promise.all(
    entries.map(async (entry): Promise<RegistryEntry | null> => {
      const entryMachineId = linuxMachineId(entry.pidDomain)
      if (entryMachineId !== null && machineId !== null && entryMachineId !== machineId) {
        return null
      }

      const pidStr = String(entry.pid)
      if (!pids.has(pidStr)) return null

      const procDir = path.join(root, 'proc', pidStr)
      if (entry.procStart) {
        try {
          const stat = await fs.promises.readFile(path.join(procDir, 'stat'), 'utf8')
          if (procStartFromStat(stat) !== entry.procStart) return null
        } catch {
          return null
        }
      } else {
        try {
          const comm = (await fs.promises.readFile(path.join(procDir, 'comm'), 'utf8')).trim()
          if (comm !== 'claude' && comm !== 'node') return null
        } catch {
          return null
        }
      }

      return entry
    })
  )

  return checks.filter((e): e is RegistryEntry => e !== null)
}

/** Is any app window visible and not minimised? Absent the signal, assume it is. */
function windowOnScreen(): boolean {
  try {
    const windows = BrowserWindow.getAllWindows()
    return windows.length === 0 || windows.some((w) => !w.isDestroyed() && w.isVisible() && !w.isMinimized())
  } catch {
    return true
  }
}

/**
 * Every live session across every configured source.
 *
 * **`procStart` is deliberately not verified here.** The registry records the
 * process's start time, which is what tells a live session apart from an unrelated
 * process that inherited its pid — but reading a process's real start time costs a
 * PowerShell spawn per pid, and this list refreshes on a timer. Being wrong here
 * shows a stale row for a few seconds, which is cheap. (A WSL entry's is checked,
 * because there it is a plain file read — see `liveWslEntries`.)
 *
 * Never throws. A registry that cannot be read yields fewer rows, not a failed IPC
 * call — a status view that disappears because one file was mid-write is worse than
 * one that is briefly incomplete.
 */
export async function listLiveSessions(): Promise<LiveSession[]> {
  const ourDomain = ourPidDomain()
  const found = new Map<string, LiveSession>()

  let sources: Awaited<ReturnType<typeof getSources>>
  try {
    // This is a timer's call: it must not boot a stopped distro, so discovery skips them.
    sources = await getSources(false, false)
  } catch {
    return []
  }

  // Reading a distro's registry over its share boots it, and the source list may be a
  // minute old, so ask which distros are up right now. Nothing at all is read from a WSL
  // source while no window is on screen: nobody is looking at the list.
  const awake = windowOnScreen() ? await listDistros().catch(() => []) : []
  const runningDistros = new Set(awake.filter((d) => d.running).map((d) => d.name))

  for (const src of sources) {
    if (src.kind === 'wsl' && !(src.distro && runningDistros.has(src.distro))) continue
    // The registry is Claude Code's. A Codex source's sibling `sessions` dir is its
    // rollout tree, and for a distro's Codex home the check below would read /proc over
    // the share for nothing.
    if (src.provider === 'codex') continue
    let entries = readEntries(registryDir(src.projectsDir))
      .map(parseRegistryEntry)
      .filter((e): e is RegistryEntry => e !== null)

    if (src.kind === 'wsl' && src.distro) {
      entries = await liveWslEntries(src.distro, entries)
    }

    for (const entry of entries) {
      const foreign = !isSameDomain(entry.pidDomain, ourDomain)
      // A foreign pid is never signalled. In our PID space that same number belongs
      // to an unrelated process — `process.kill` on it would land on a stranger, not
      // the session it claims to be. A WSL source's own `/proc` is a different story:
      // it is a plain file read of the distro's own PID space, not a signal into
      // ours, which is why `liveWslEntries` above can check those entries for real
      // instead of listing every one on the strength of a file that outlived it.
      if (!foreign && !pidExists(entry.pid)) continue

      // Keyed by source too: two sources can hold entries for the same pid number,
      // and in different domains they are different processes.
      const key = `${src.id}:${entry.pid}`
      const existing = found.get(key)
      if (existing && existing.updatedAt >= entry.updatedAt) continue

      found.set(key, {
        pid: entry.pid,
        sessionId: entry.sessionId,
        cwd: entry.cwd,
        name: entry.name,
        status: entry.status,
        waiting: entry.waiting,
        kind: entry.kind,
        version: entry.version,
        startedAt: entry.startedAt,
        updatedAt: entry.updatedAt,
        sourceId: src.id,
        sourceLabel: src.label,
        foreign
      })
    }
  }

  // Most recently active first: on a list of running things, the one that just did
  // something is the one being looked for.
  return [...found.values()].sort((a, b) => b.updatedAt - a.updatedAt)
}
