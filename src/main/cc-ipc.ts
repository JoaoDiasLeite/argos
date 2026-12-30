/**
 * Claude Code's own data as the renderer reads and edits it (projects, sessions, usage,
 * search, archive, move, tags and labels), the matching of Codex and Antigravity chats to
 * their threads, and the global MCP servers. No state of its own.
 */
import * as path from 'path'
import { app, ipcMain } from 'electron'
import { isProviderEnabled } from './config'
import {
  getAllProjects,
  listSessions,
  readChatTranscript,
  getUsage,
  listSources,
  searchSessions,
  readSessionPeek
} from './claude-data'
import { writeTagsForSession } from './tags-sweep'
import {
  archiveSession,
  deleteSession,
  moveSession,
  renameSession,
  renameChatSession,
  unarchiveSession
} from './session-lifecycle'
import { deleteProject, moveProjectFolder } from './project-lifecycle'
import { getProjectRules, setProjectRule } from './project-rules'
import type { ProjectRule } from '../shared/project-rules'
import { listLiveSessions } from './live-sessions'
import { adoptTerminalSessions } from './session-adoption'
import {
  deleteLabel,
  foldIn,
  getLabels,
  labelUsage,
  mergeLabel,
  renameLabel,
  setLabelColor
} from './labels'
import { listMcpServers, upsertGlobalMcpServer, removeGlobalMcpServer } from './mcp'
import { isMcpServerConfig, isMcpServerName } from './mcp-args-pure'
import { t } from './i18n'
import { getFavoriteProjects, setProjectFavorite, setProjectArchived } from './store'
import { providerAccountConfigDir } from './provider-accounts'
import { listCodexThreads } from './codex-threads'
import { listAgyThreads } from './agy-threads'
import { pickThreadsForChats, titleForThread, type LinkableChat } from './codex-thread-link-pure'
import { getPlanUsageForIpc } from './plan-usage'
import { enableTranscriptIndex } from './transcript-index'
import { enableSearchIndex } from './search-index'
import { SEARCH_INDEX_FILE } from './search-index-pure'
import { TRANSCRIPT_INDEX_FILE } from './transcript-index-pure'
import { stateLoadText } from './json-load-pure'

export interface CcIpcDeps {
  /** Folders a run is working in right now: a project move refuses while one is. */
  busyProjectPaths: () => string[]
}

/** Registers the handlers; called once, from index.ts as it loads. */
export function registerCcIpc(deps: CcIpcDeps): void {
  // What the session lists learned about unchanged transcripts, kept across restarts. Read
  // in the background: a listing that comes first simply reads its transcripts itself.
  void enableTranscriptIndex(path.join(app.getPath('userData'), TRANSCRIPT_INDEX_FILE), app.getVersion())
  // Per transcript, a signature of what it can match, so a search skips the transcripts
  // that cannot hold the query (search-index-pure.ts). Read on the first search.
  enableSearchIndex(path.join(app.getPath('userData'), SEARCH_INDEX_FILE), app.getVersion())

  // ─── Claude Code data (real projects / sessions / usage, local + WSL) ──────────

  ipcMain.handle('cc:sources', () => listSources())
  ipcMain.handle('cc:list-projects', () => getAllProjects())
  ipcMain.handle('cc:list-sessions', async (_, sourceId: string, encodedDir: string, archived = false) => {
    const sessions = await listSessions(sourceId, encodedDir, archived)
    // Accumulate the vocabulary as we go, so a tag applied from outside the app (the
    // CLI, another tool) gets a colour the first time it is seen. Best-effort by
    // design — it must never cost the caller the session list.
    try {
      foldIn(sessions.flatMap((s) => s.tags))
    } catch {
      /* colours only */
    }
    return sessions
  })
  // Terminal-driven chats address a transcript by cwd + session id rather than by
  // source/encodedDir — see readChatTranscript's own doc comment for the resolution.
  ipcMain.handle(
    'cc:chat-transcript',
    (_, cwd: string, sessionId: string, preferSourceId?: string) =>
      readChatTranscript(cwd, sessionId, preferSourceId)
  )
  /**
   * Match Codex terminal chats to the conversations they started.
   *
   * The listing and the claim are both done here rather than in the renderer: the listing
   * spawns a process, and the claim has to see every chat at once to hand two chats in one
   * folder their own threads. `claimed` is the thread ids other chats already hold, so a
   * chat whose terminal is reopened cannot take one that is already spoken for.
   */
  ipcMain.handle(
    'codex:link-threads',
    async (_, chats: LinkableChat[], claimed: string[], accountId?: string) => {
      if (!Array.isArray(chats) || !chats.length) return {}
      const configDir = providerAccountConfigDir('codex', accountId)
      const threads = await listCodexThreads(chats.map((c) => c.cwd), configDir)
      if (!threads.length) return {}
      const picked = pickThreadsForChats(chats, threads, new Set(claimed))
      const byId = new Map(threads.map((t) => [t.id, t]))
      const out: Record<string, { threadId: string; title: string | null }> = {}
      for (const [chatId, threadId] of Object.entries(picked)) {
        const thread = byId.get(threadId)
        if (thread) out[chatId] = { threadId, title: titleForThread(thread) }
      }
      return out
    }
  )
  /**
   * The same for Antigravity terminal chats (agy-threads.ts). One login and one history on
   * the machine, so there is no account to choose. Nothing is read with Antigravity
   * switched off in Settings.
   */
  ipcMain.handle('agy:link-threads', async (_, chats: LinkableChat[], claimed: string[]) => {
    if (!Array.isArray(chats) || !chats.length || !isProviderEnabled('gemini')) return {}
    const usable = chats.filter((c) => c && typeof c.id === 'string' && typeof c.cwd === 'string' && Number.isFinite(c.startedAt))
    if (!usable.length) return {}
    const threads = await listAgyThreads(Math.min(...usable.map((c) => c.startedAt)))
    if (!threads.length) return {}
    const picked = pickThreadsForChats(usable, threads, new Set(Array.isArray(claimed) ? claimed : []))
    const byId = new Map(threads.map((t) => [t.id, t]))
    const out: Record<string, { threadId: string; title: string | null }> = {}
    for (const [chatId, threadId] of Object.entries(picked)) {
      const thread = byId.get(threadId)
      if (thread) out[chatId] = { threadId, title: titleForThread(thread) }
    }
    return out
  })
  ipcMain.handle('cc:usage', (_, force = false) => getUsage(force))
  ipcMain.handle('cc:plan-usage', (_, force = false) => getPlanUsageForIpc(!!force))
  // A scope narrows the sweep to one project AND narrows what counts as a hit to
  // prose — see SearchScope. The renderer passes one or it doesn't; there is no third
  // depth to pick from.
  ipcMain.handle('cc:search', (_, query: string, scope?: { sourceId: string; encodedDir: string }) =>
    searchSessions(query, 100, scope?.sourceId && scope?.encodedDir ? scope : undefined)
  )
  ipcMain.handle(
    'cc:session-peek',
    (_, sourceId: string, encodedDir: string, sessionId: string, archived = false) =>
      readSessionPeek(sourceId, encodedDir, sessionId, archived)
  )

  // ─── Session lifecycle ────────────────────────────────────────────────────────
  // Archiving is the reversible one and delete is not; both are file-level and go
  // through the same path guard as every other transcript write.

  ipcMain.handle('cc:session-archive', (_, sourceId: string, encodedDir: string, sessionId: string) =>
    archiveSession(sourceId, encodedDir, sessionId)
  )
  ipcMain.handle('cc:session-unarchive', (_, sourceId: string, encodedDir: string, sessionId: string) =>
    unarchiveSession(sourceId, encodedDir, sessionId)
  )
  ipcMain.handle(
    'cc:session-delete',
    (_, sourceId: string, encodedDir: string, sessionId: string, archived = false) =>
      deleteSession(sourceId, encodedDir, sessionId, archived)
  )
  ipcMain.handle(
    'cc:session-rename',
    (_, sourceId: string, encodedDir: string, sessionId: string, title: string, archived = false) =>
      renameSession(sourceId, encodedDir, sessionId, title, archived)
  )
  ipcMain.handle(
    'cc:chat-rename',
    (_, cwd: string, sessionId: string, title: string, preferSourceId?: string) =>
      renameChatSession(cwd, sessionId, title, preferSourceId)
  )
  ipcMain.handle(
    'cc:session-move',
    (
      _,
      sourceId: string,
      encodedDir: string,
      sessionId: string,
      toSourceId: string,
      toEncodedDir: string,
      archived = false
    ) => moveSession(sourceId, encodedDir, sessionId, toSourceId, toEncodedDir, archived)
  )
  ipcMain.handle('cc:favorites', () => getFavoriteProjects())
  ipcMain.handle('cc:set-favorite', (_, sourceId: string, encodedDir: string, on: boolean) =>
    setProjectFavorite(sourceId, encodedDir, on)
  )

  // ─── Project lifecycle ────────────────────────────────────────────────────────
  //
  // Archiving a project is a preference — organisation, not files — and orthogonal to
  // archiving a session, which moves one. Deleting a project is refused while it still
  // holds a transcript, active or archived, so it can never wipe a conversation.

  ipcMain.handle('cc:project-archive', (_, sourceId: string, encodedDir: string, on: boolean) =>
    setProjectArchived(sourceId, encodedDir, on)
  )
  ipcMain.handle('cc:project-delete', (_, sourceId: string, encodedDir: string) =>
    deleteProject(sourceId, encodedDir)
  )

  ipcMain.handle('cc:project-move', (_, sourceId: string, encodedDir: string, toPath: string) =>
    moveProjectFolder(sourceId, encodedDir, toPath, deps.busyProjectPaths())
  )

  // Claude Code's permission rules in the project's own `.claude` folder.
  ipcMain.handle('cc:project-rules', (_, sourceId: string, encodedDir: string) => getProjectRules(sourceId, encodedDir))
  ipcMain.handle('cc:project-rule-set', (_, sourceId: string, encodedDir: string, rule: ProjectRule, on: boolean) =>
    setProjectRule(sourceId, encodedDir, rule, on === true)
  )

  // ─── Live sessions ────────────────────────────────────────────────────────────
  // Read-only. Every field comes from Claude Code's own registry, and nothing here
  // sends a signal to anything.

  ipcMain.handle('cc:live-sessions', () => listLiveSessions())

  // Also read-only: matches a chat terminal's pty to the live `claude` under it. See
  // session-adoption.ts for why it refuses to guess.
  ipcMain.handle('cc:adopt-sessions', (_, terminalIds: string[]) => adoptTerminalSessions(terminalIds))

  // ─── Session tags + the label vocabulary ──────────────────────────────────────
  //
  // Conflicts come back as values, not exceptions: each one needs a different move in
  // the UI (reload, offer a merge, report a partial sweep) and a catch would flatten
  // them into one failure.

  ipcMain.handle(
    'cc:set-session-tags',
    async (_, sourceId: string, encodedDir: string, sessionId: string, tags: unknown) => {
      try {
        // Routed rather than resolved here: a Codex conversation keeps its tags in
        // Argos's store, because its rollout is read back by a typed deserialiser and
        // must not carry a line Argos invented (see store.ts).
        const clean = await writeTagsForSession(sourceId, encodedDir, sessionId, tags)
        if (!clean) return { ok: false as const, error: 'not-found' as const }
        try {
          foldIn(clean)
        } catch {
          /* colours only */
        }
        return { ok: true as const, tags: clean }
      } catch (e) {
        return { ok: false as const, error: 'invalid' as const, message: (e as Error).message }
      }
    }
  )

  ipcMain.handle('cc:labels', () => getLabels())
  ipcMain.handle('cc:label-set-color', (_, name: string, color?: string) => setLabelColor(name, color))
  ipcMain.handle('cc:label-usage', (_, name: string) => labelUsage(name))
  ipcMain.handle('cc:label-rename', (_, from: string, to: string) => renameLabel(from, to))
  ipcMain.handle('cc:label-merge', (_, from: string, into: string) => mergeLabel(from, into))
  ipcMain.handle('cc:label-delete', (_, name: string) => deleteLabel(name))

  // ─── MCP ────────────────────────────────────────────────────────────────────

  // ~/.claude.json that is there but could not be read refuses the list and every change;
  // the window shows why in the operator's language.
  const claudeJsonText = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run()
    } catch (e) {
      const said = stateLoadText(e, t, { damaged: 'main.load.claudeJson.damaged', unreadable: 'main.load.claudeJson.unreadable' }, { file: '~/.claude.json' })
      throw said === null ? e : new Error(said)
    }
  }
  ipcMain.handle('mcp:list', () => claudeJsonText(() => listMcpServers()))
  // Written into the user's ~/.claude.json, which every CLI reads: a name that is not an
  // ordinary key, or settings that are not an object, are refused before the file is read.
  ipcMain.handle('mcp:upsert', (_, name: unknown, cfg: unknown) => {
    if (!isMcpServerName(name) || !isMcpServerConfig(cfg)) throw new Error(t('main.ipc.mcp.invalidServer'))
    return claudeJsonText(() => upsertGlobalMcpServer(name, cfg))
  })
  ipcMain.handle('mcp:remove', (_, name: unknown) => {
    if (!isMcpServerName(name)) throw new Error(t('main.ipc.mcp.invalidServer'))
    return claudeJsonText(() => removeGlobalMcpServer(name))
  })
}
