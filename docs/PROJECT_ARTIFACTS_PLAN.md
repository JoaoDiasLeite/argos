# Artifacts in Projects: design and implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development, task by task.

**Goal:** a project in Projects lists the claude.ai artifacts its Claude Code sessions created or updated, each tied to the session it came from.

**Architecture:** `listSessions` already walks every transcript line and caches the result per file (`transcriptMetaCache`). A pure collector fed from that same loop yields each session's artifacts, which travel on `CCSessionMeta`. The renderer merges them across the project's sessions. No new IPC, no network, no login.

**Tech stack:** Electron, React, TypeScript, vitest. No new dependencies.

**Spec:** the Design section below.

## Design

**Why.** Artifacts are found again only through the chat they were made in or on claude.ai. claude.ai has the list; what Argos adds is the project and the session, one click from Resume.

**Goals**
- A `Sessions / Artifacts N` switch in the project's header, shown only when the listed sessions have at least one artifact.
- One row per artifact: title, originating session, age, "Copy link", "Open in browser". Clicking the row shows the session in the detail column.
- The detail column lists the session's own artifacts.

**What counts.** An artifact a session created or updated, not one it only read, listed or mentioned. One row per artifact, with its latest title and date.

**Non-goals.** In-app preview (Argos windows never load remote content), delete or share, a page of its own in the side bar, Codex sessions, artifacts made by subagents. Archived sessions' artifacts appear under the existing Archived scope.

**Known limit.** The list is what the transcripts say: an artifact renamed or deleted on claude.ai stays as it was.

**Added later: every project at once.** Two entries above the project list, Sessions and Artifacts, read all the listed projects as one (`lib/every-project.ts`), under the same account and archived filters. A place of their own was still not worth it: the rows, the search and the detail column are the ones of a project. The folders are read four at a time and the list fills in meanwhile. The search there matches titles and project names; the one at the top of the page is the one that reads the conversations.

### Approaches
- **A, a switch in the project (chosen):** browsable across sessions, reuses the page's search and detail column.
- **B, only inside each session:** smaller, but you must remember which session it was.
- **C, a global page:** repeats claude.ai's own list.

## Global constraints

- Transcript text is data. The only link ever produced is `https://claude.ai/artifact/<id>` or `https://claude.ai/code/artifact/<id>`, with `<id>` matching `[A-Za-z0-9_-]+`; anything else is dropped.
- Every user-facing string goes through i18n, in `en` and `pt-PT`. "Artifact" stays untranslated.
- Pure logic lives in files with no `fs` and no `electron`, with tests beside them.
- Styles use existing tokens (`--bg-*`, `--text-*`, `--border*`, `--radius*`) and shared classes (`seg-control`, `btn-ghost small`).
- Commits: Conventional Commits, lowercase subject, `git commit -s`, no AI attribution of any kind. Never push.
- Never stage `.agents/` or `AGENTS.md`.

## Review focus

1. A malformed or unexpected tool result: the session still lists, without that artifact.
2. The same artifact in several sessions, including forked transcripts with identical history: one row.
3. The same artifact named by a UUID in one call and a short id in another: one row.
4. Enter on "Open in browser" or "Copy link" acts on that control and does not resume the session.
5. Switching project or scope while on Artifacts never leaves an empty pane with no switch to leave it.

---

### Task 1: Collect artifacts from transcripts

**Files:**
- Create: `src/main/session-artifacts-pure.ts`, `src/main/session-artifacts-pure.test.ts`
- Modify: `src/shared/ipc-contract.ts` (beside `CCSessionMeta`), `src/main/claude-data.ts` (`CCSessionMeta`, `TranscriptMeta`, `listSessions`), `src/main/codex-data.ts` (where it builds a `CCSessionMeta`), `src/renderer/src/views/ProjectsView.tsx` (`hitToSession` only), `src/renderer/src/lib/session-groups.test.ts` (fixture)

**Interfaces, produces:**
```ts
// src/shared/ipc-contract.ts, and re-exported by src/renderer/src/types.ts the way its siblings are
export interface SessionArtifact {
  /** Stable across calls: the artifact's UUID when the transcript has it, else the link's last segment. */
  id: string
  /** Empty when no call ever named it. */
  title: string
  url: string
  /** Time of the last call that created or updated it, ms; 0 when unknown. */
  updatedAt: number
}
// CCSessionMeta gains, in both declarations:
artifacts: SessionArtifact[]

// src/main/session-artifacts-pure.ts
export interface ArtifactCollector {
  visit(entry: unknown): void
  /** Newest first. */
  artifacts(): SessionArtifact[]
}
export function createArtifactCollector(): ArtifactCollector
```

**Rules**
- An assistant `tool_use` block counts when its name is `Artifact` with `input.action` absent, `publish` or `edit`; or its name matches `/^mcp__.*artifacts__(publish_version|publish_files|edit_version|create_from_type)$/`.
- Its user `tool_result` (matched by `tool_use_id`; skip `is_error: true`) supplies the data. Sources, in order, for each field:
  - url: `entry.toolUseResult.url`; `url` of the first text block parsed as JSON; the first valid link in the result text. `content` may be a string or an array of `{type:'text',text}`.
  - id: `toolUseResult.artifact_id`; the parsed JSON's `slug`; the link's last segment.
  - title: `toolUseResult.title`; the parsed JSON's `title`; `input.title`; else keep the earlier title.
- `toolUseResult` may be an object, an array, a string or absent. Results with no valid link are ignored.
- Merge within a session by id, and also by url: two ids sharing a url are one artifact.
- A `create_from_type` result also holds the type's own link in its instructions, so the JSON `url` must win over a scan.
- `visit` never throws, whatever it is given.

- [ ] **Step 1: Write failing tests** in `session-artifacts-pure.test.ts`, one per case:
  - built-in publish with object `toolUseResult` gives id, title, url and `updatedAt` from the entry's `timestamp`
  - built-in publish with no `toolUseResult`, string content `Updated the Artifact at https://claude.ai/artifact/AbC123 ...` gives id `AbC123`
  - MCP `publish_files` whose first text block is JSON with `slug`, `url`, `title`
  - MCP `create_from_type` whose second text block holds another artifact link: only the created one is returned
  - an update with no title keeps the earlier title; an update with a new title replaces it; one row, latest `updatedAt`
  - the same url once with a UUID id and once with only the link: one row
  - `action: 'read'`, `'list'`, `'quickstart'` and MCP `read_artifact` give nothing
  - `is_error: true` gives nothing
  - links on another host, `http://`, or `https://claude.ai.evil.com/artifact/x` give nothing
  - `null`, a string, a message with no content, a block with `input: null`, and truncated JSON do not throw
  - artifacts come newest first
- [ ] **Step 2:** `npx vitest run src/main/session-artifacts-pure.test.ts` fails: module not found.
- [ ] **Step 3:** Implement the collector until they pass.
- [ ] **Step 4:** In `listSessions`, call `visit(obj)` for every entry of the existing loop, store `artifacts` in `TranscriptMeta` and restore it from the cache. Do not add a second read. Codex sessions and `hitToSession` get `[]`.
- [ ] **Step 5:** `npm run typecheck` and `npx vitest run` pass.
- [ ] **Step 6:** Commit `feat(projects): collect the artifacts a session made`.

### Task 2: Strings, changelog and manual checks

**Files:**
- Modify: the `projects` and `sessions` dictionaries in `src/shared/i18n/en/` and `src/shared/i18n/pt-PT/`, `src/renderer/src/components/ChangelogModal.tsx` (3.16.0), `docs/RELEASE_3.16.0_CHECKS.md` (section 4)

**Interfaces, produces** (full keys as passed to `t`; the files store them without their prefix, like their neighbours):

| Key | en | pt-PT |
|---|---|---|
| `projects.artifacts.which` | Show sessions or artifacts | Mostrar sessões ou artifacts |
| `projects.artifacts.sessionsTab` | Sessions | Sessões |
| `projects.artifacts.tab` | Artifacts | Artifacts |
| `projects.artifacts.search` | Search artifacts | Procurar artifacts |
| `projects.artifacts.noMatch` | No artifact matches “{query}”. | Nenhum artifact corresponde a “{query}”. |
| `projects.artifacts.untitled` | Untitled artifact | Artifact sem título |
| `projects.artifacts.open` | Open in browser | Abrir no browser |
| `projects.artifacts.copyLink` | Copy link | Copiar link |
| `projects.artifacts.copied` | Copied | Copiado |
| `sessions.peek.artifacts` | Artifacts from this session | Artifacts desta sessão |

- [ ] **Step 1:** Add the keys. If a glossary or i18n test rejects a wording, follow the test and report the change.
- [ ] **Step 2:** Add a `Projects` section to the 3.16.0 changelog, after `Chats`, with this item: `A project lists the claude.ai artifacts its Claude Code sessions created or updated: switch from Sessions to Artifacts to search them, open one in the browser, copy its link, or go back to the session it came from.`
- [ ] **Step 3:** Add one item to section 4 of the checks file, in that file's own format: open a project with artifacts, switch to Artifacts, open one, copy a link, press Enter on each button (it must not resume the session), and confirm a project without artifacts has no switch.
- [ ] **Step 4:** `npm run typecheck` and `npx vitest run src/shared` pass.
- [ ] **Step 5:** Commit `docs(projects): add the artifacts strings, changelog and check`.

### Task 3: The Artifacts pane

**Files:**
- Create: `src/renderer/src/lib/project-artifacts.ts`, `src/renderer/src/lib/project-artifacts.test.ts`, `src/renderer/src/components/ArtifactRow.tsx`
- Modify: `src/renderer/src/views/ProjectsView.tsx`, `src/renderer/src/views/ProjectsView.css`, `src/renderer/src/lib/session-groups.ts`, `src/renderer/src/components/SessionPeek.tsx`, `src/renderer/src/components/SessionPeek.css`

**Interfaces**
- Consumes: `SessionArtifact` and `CCSessionMeta.artifacts` (Task 1), the keys of Task 2.
- Produces:
```ts
// project-artifacts.ts
export interface ProjectArtifact extends SessionArtifact { session: CCSessionMeta }
/** One entry per artifact across sessions, newest first. */
export function projectArtifacts(sessions: CCSessionMeta[]): ProjectArtifact[]
/** Case- and accent-insensitive match on the artifact's title or its session's title. */
export function filterArtifacts(list: ProjectArtifact[], query: string): ProjectArtifact[]

// session-groups.ts: the banding of groupByAge, generalised; groupByAge keeps its signature and delegates
export function groupItemsByAge<T extends { updatedAt: number }>(items: T[], t: TFunction, now?: number): { label: string; items: T[] }[]
```

**Rules**
- Merge by id or url. The entry with the latest `updatedAt` wins; on a tie (a forked transcript repeats its history, `createdAt` included) the first in list order wins. An entry that matches one row by id and another by url folds them into one. An empty title takes any non-empty title from the others.
- `ProjectsView` state: `pane: 'sessions' | 'artifacts'` and the selected artifact's id. The pane on screen is `artifacts` only while there is at least one artifact, so losing them all falls back to sessions. Changing project resets to `sessions`.
- The switch is a `seg-control` that replaces the `pv-count` text when there are artifacts, reading `Sessions <em>n</em>` and `Artifacts <em>n</em>`. With filters or a search on, the sessions count shows `shown/total`. With no artifacts the header is unchanged.
- On Artifacts: the search field uses `projects.artifacts.search` and filters locally from the first character, without calling `ccSearch`; the sort select and the tag bar are hidden; the Active/Archived control stays. Switching panes clears the search.
- Rows are grouped by age with the same captions as sessions. Click selects the row and calls `setPeeked(session)`; the row container carries `data-session-row`, so the detail column swaps instead of closing.
- Row markup: a container with a `<button>` (title over session title), the age, a "Copy link" `<button>` and an "Open in browser" `<a href target="_blank" rel="noreferrer">`. No nested interactive elements. The view's window listener resumes the peeked session on Enter, so it ignores Enter on a `button` or `a` (the row's title button excepted); no control stops `keydown` propagation.
- "Copy link" uses `navigator.clipboard.writeText`, falling back to `window.electronAPI.clipboardWrite`, and shows `Copied` for 1.5 s; the timer is cleared on unmount.
- Arrow keys walk the visible artifacts when that pane is on screen.
- `SessionPeek` gets a `sp-sec` section after the tags, only when `session.artifacts` is not empty: each title with an "Open in browser" link. Past five it scrolls inside the section.

- [ ] **Step 1: Write failing tests** in `project-artifacts.test.ts`: newest first across sessions; one entry for the same id in two sessions, owned by the later update; a tie goes to the first in list order; same url with different ids is one entry; a title is kept from an older entry when the latest is empty; filter matches the artifact title, the session title and ignores accents and case; an empty query returns everything. Add to `session-groups.test.ts` one `groupItemsByAge` test with a fixed `now`.
- [ ] **Step 2:** Run them; they fail for missing exports.
- [ ] **Step 3:** Implement both functions; tests pass, and the existing `groupByAge` tests are untouched.
- [ ] **Step 4:** Build the pane, the row and the `SessionPeek` section.
- [ ] **Step 5:** `npm run typecheck`, `npx vitest run` and `npm run build` pass.
- [ ] **Step 6:** Commit `feat(projects): list a project's artifacts`.
