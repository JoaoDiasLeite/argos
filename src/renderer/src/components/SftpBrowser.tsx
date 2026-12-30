import { useEffect, useRef, useState, type ReactNode } from 'react'
import { RemoteEntry } from '../types'
import { useLanguage, useT } from '../i18n'
import { formatBytes } from '../lib/number-format-pure'
import { useWindowedList } from '../hooks/useWindowedList'
import { shouldWindow } from '../lib/list-window-pure'
import './SftpBrowser.css'

interface Props {
  hostId: string
  /** Current remote directory being browsed (POSIX, absolute). Owned by the parent view so
   *  its breadcrumb/path input stays in sync — this component only ever reports navigation
   *  intents up via `onNavigate`, it never holds its own notion of "current dir". */
  cwd: string
  /** The parent's editable path field, in the bar between Up and Refresh. Without it the
   *  bar just prints `cwd`. */
  pathSlot?: ReactNode
  onNavigate: (dir: string) => void
  onOpenFile: (entry: RemoteEntry) => void
  /** "cd terminal here" — a one-way affordance, not a two-way sync with the terminal. */
  onCdTerminal: (dir: string) => void
}

function posixJoin(dir: string, name: string): string {
  return dir === '/' ? `/${name}` : `${dir}/${name}`
}

function posixDirname(p: string): string {
  const i = p.lastIndexOf('/')
  return i <= 0 ? '/' : p.slice(0, i)
}

function posixBasename(p: string): string {
  return p.slice(p.lastIndexOf('/') + 1)
}

/** dataTransfer type carrying the remote path of a row being dragged within the browser. */
const ROW_DRAG_TYPE = 'application/x-argos-sftp-path'

/** Every row is this tall in the windowed list (SftpBrowser.css pins it), 2 px apart.
 *  The WSL list (LocalBrowser) draws the same rows and uses the same numbers. */
export const ROW_HEIGHT = 32
export const ROW_PITCH = ROW_HEIGHT + 2

function formatDate(ms: number, locale?: string): string {
  if (!ms) return ''
  try {
    return new Date(ms).toLocaleString(locale, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })
  } catch {
    return ''
  }
}

// ── Icons (24-unit viewBox, 2 px stroke, currentColor; SYSTEM-DESIGN.md §5). Shared with
// LocalBrowser, which draws the same toolbar and rows over a WSL share. ─────────────────

function FbSvg({ children, size = 14 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  )
}

export const FbIcon = {
  up: () => <FbSvg><path d="M12 19V5M5 12l7-7 7 7" /></FbSvg>,
  /** While it reads, the arrow gives way to the turning arc the other spinners use. */
  refresh: ({ busy = false }: { busy?: boolean }) =>
    busy ? (
      <svg className="spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <path d="M21 12a9 9 0 1 1-6.2-8.56" />
      </svg>
    ) : (
      <FbSvg><path d="M20 12a8 8 0 1 1-3-6.2M20 4v5h-5" /></FbSvg>
    ),
  newFolder: () => <FbSvg><path d="M3 6h6l2 2h10v11H3zM12 11v5M9.5 13.5h5" /></FbSvg>,
  newFile: () => <FbSvg><path d="M6 3h8l4 4v14H6zM12 11v6M9 14h6" /></FbSvg>,
  upload: () => <FbSvg><path d="M4 16v4h16v-4M12 4v12M7 9l5-5 5 5" /></FbSvg>,
  download: () => <FbSvg><path d="M4 16v4h16v-4M12 4v12M7 11l5 5 5-5" /></FbSvg>,
  rename: () => <FbSvg><path d="M4 20l4-1 11-11-3-3L5 16z" /></FbSvg>,
  trash: () => <FbSvg><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></FbSvg>,
  /** "cd the terminal here". */
  terminal: () => <FbSvg><path d="M4 17l6-5-6-5M12 19h8" /></FbSvg>,
  folder: () => <FbSvg><path d="M3 6h6l2 2h10v11H3z" /></FbSvg>,
  file: () => <FbSvg><path d="M6 3h8l4 4v14H6z" /></FbSvg>
}

/** A symlink (or anything else) draws as a file, in the same --text-2 as every icon: no colour. */
const entryIcon = (type: RemoteEntry['type']) => (type === 'directory' ? <FbIcon.folder /> : <FbIcon.file />)

export default function SftpBrowser({ hostId, cwd, pathSlot, onNavigate, onOpenFile, onCdTerminal }: Props) {
  const t = useT()
  const { locale } = useLanguage()
  const [entries, setEntries] = useState<RemoteEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busyPath, setBusyPath] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<RemoteEntry | null>(null)
  const [renaming, setRenaming] = useState<RemoteEntry | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [creatingFile, setCreatingFile] = useState(false)
  const [newFileName, setNewFileName] = useState('')
  /** Directory a drag is currently hovering — the list itself (cwd), a folder row, or the parent. */
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)

  // A server folder can hold tens of thousands of entries, so past a threshold only the
  // rows near the viewport are mounted; an ordinary folder stays a plain list. The row
  // being renamed or asked about stays mounted wherever the list is scrolled: tearing its
  // input down could commit a half-typed name. So does the row holding keyboard focus,
  // which would otherwise drop to the page when wheeled away.
  const windowed = shouldWindow(entries.length)
  const [focusPath, setFocusPath] = useState<string | null>(null)
  const pinnedPaths = windowed ? [renaming?.path, confirmDelete?.path, focusPath].filter((p): p is string => !!p) : []
  const rowWindow = useWindowedList<HTMLDivElement>({
    enabled: windowed,
    count: entries.length,
    pitch: ROW_PITCH,
    rowHeight: ROW_HEIGHT,
    pinned: pinnedPaths.map((p) => entries.findIndex((e) => e.path === p))
  })

  const parent = cwd === '/' ? null : posixDirname(cwd)

  // Only the latest listing may land: a slow one for a previous directory or host
  // must not overwrite the current one. Bumped on unmount too.
  const listSeq = useRef(0)

  const load = async () => {
    const seq = ++listSeq.current
    setLoading(true)
    setError(null)
    try {
      const res = await window.electronAPI.sftpList(hostId, cwd)
      if (seq !== listSeq.current) return
      if (res.ok) setEntries(res.entries ?? [])
      else setError(res.error || t('remote.sftp.listFailed'))
    } catch (e) {
      if (seq !== listSeq.current) return
      setError(e instanceof Error ? e.message : t('remote.sftp.listFailed'))
    } finally {
      if (seq === listSeq.current) setLoading(false)
    }
  }

  useEffect(() => {
    load()
    // Directory navigation resets any in-flight row actions from the previous listing.
    setConfirmDelete(null)
    setRenaming(null)
    setCreatingFolder(false)
    setCreatingFile(false)
    return () => {
      listSeq.current++
    }
  }, [hostId, cwd])

  const openEntry = (entry: RemoteEntry) => {
    if (entry.type === 'directory') onNavigate(entry.path)
    else onOpenFile(entry)
  }

  const doDelete = async (entry: RemoteEntry) => {
    setBusyPath(entry.path)
    try {
      const res = await window.electronAPI.sftpDelete(hostId, entry.path)
      if (res.ok) load()
      else setError(res.error || t('remote.sftp.deleteFailed'))
    } catch (e) {
      setError(e instanceof Error ? e.message : t('remote.sftp.deleteFailed'))
    } finally {
      setBusyPath(null)
      setConfirmDelete(null)
    }
  }

  const doRename = async () => {
    if (!renaming) return
    const name = renameValue.trim()
    if (!name || name === renaming.name) {
      setRenaming(null)
      return
    }
    const dir = cwd
    const to = posixJoin(dir, name)
    setBusyPath(renaming.path)
    try {
      const res = await window.electronAPI.sftpRename(hostId, renaming.path, to)
      if (res.ok) load()
      else setError(res.error || t('remote.sftp.renameFailed'))
    } catch (e) {
      setError(e instanceof Error ? e.message : t('remote.sftp.renameFailed'))
    } finally {
      setBusyPath(null)
      setRenaming(null)
    }
  }

  const doMkdir = async () => {
    const name = newFolderName.trim()
    if (!name) {
      setCreatingFolder(false)
      return
    }
    const res = await window.electronAPI.sftpMkdir(hostId, posixJoin(cwd, name))
    setCreatingFolder(false)
    setNewFolderName('')
    if (res.ok) load()
    else setError(res.error || t('remote.sftp.mkdirFailed'))
  }

  const doTouch = async () => {
    const name = newFileName.trim()
    if (!name) {
      setCreatingFile(false)
      return
    }
    // sftpWrite happily overwrites whatever's already there, and it doesn't know the
    // difference between "create empty file" and "truncate this one to empty" — so we
    // have to check the already-loaded listing ourselves before calling it.
    if (name.includes('/') || name.includes('\\')) {
      setError(t('remote.sftp.nameSlash'))
      return
    }
    if (entries.some((e) => e.name === name)) {
      setError(t('remote.sftp.nameExists'))
      return
    }
    const path = posixJoin(cwd, name)
    const res = await window.electronAPI.sftpWrite(hostId, path, '')
    setCreatingFile(false)
    setNewFileName('')
    if (res.ok) {
      await load()
      onOpenFile({ name, path, type: 'file', size: 0, mtime: Date.now() })
    } else {
      setError(res.error || t('remote.sftp.createFailed'))
    }
  }

  const doUpload = async () => {
    const res = await window.electronAPI.sftpUpload(hostId, cwd)
    if (res.ok) {
      if (res.uploaded && res.uploaded.length > 0) load()
    } else {
      setError(res.error || t('remote.sftp.uploadFailed'))
    }
  }

  // Files from the OS are uploaded into `dir`; a row dragged from this list is moved there.
  const dropInto = async (e: React.DragEvent, dir: string) => {
    e.preventDefault()
    e.stopPropagation()
    setDropTarget(null)
    const moved = e.dataTransfer.getData(ROW_DRAG_TYPE)
    if (moved) {
      // Dropping onto its own folder, onto itself, or into its own subtree is a no-op.
      if (posixDirname(moved) === dir || dir === moved || dir.startsWith(`${moved}/`)) return
      setBusyPath(moved)
      try {
        const res = await window.electronAPI.sftpRename(hostId, moved, posixJoin(dir, posixBasename(moved)))
        if (res.ok) load()
        else setError(res.error || t('remote.sftp.moveFailed'))
      } catch (e) {
        setError(e instanceof Error ? e.message : t('remote.sftp.moveFailed'))
      } finally {
        setBusyPath(null)
      }
      return
    }
    const paths = Array.from(e.dataTransfer.files)
      .map((f) => window.electronAPI.pathForFile(f))
      .filter(Boolean)
    if (paths.length === 0) return
    setUploading(true)
    setError(null)
    let res: Awaited<ReturnType<typeof window.electronAPI.sftpUpload>>
    try {
      res = await window.electronAPI.sftpUpload(hostId, dir, paths)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('remote.sftp.uploadFailed'))
      return
    } finally {
      setUploading(false)
    }
    if (!res.ok) setError(res.error || t('remote.sftp.uploadFailed'))
    if (dir === cwd && res.uploaded && res.uploaded.length > 0) load()
  }

  const dragOver = (e: React.DragEvent, dir: string) => {
    const types = e.dataTransfer.types
    if (!types.includes('Files') && !types.includes(ROW_DRAG_TYPE)) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = types.includes(ROW_DRAG_TYPE) ? 'move' : 'copy'
    if (dropTarget !== dir) setDropTarget(dir)
  }

  return (
    <div className="fb">
      <div className="fb-toolbar">
        <button
          type="button"
          className={`fb-icon-btn ${parent && dropTarget === parent ? 'drop-target' : ''}`}
          onClick={() => parent && onNavigate(parent)}
          onDragOver={(e) => parent && dragOver(e, parent)}
          onDragLeave={() => setDropTarget(null)}
          onDrop={(e) => parent && dropInto(e, parent)}
          title={t('remote.sftp.up')}
          aria-label={t('remote.sftp.up')}
          disabled={!parent}
        >
          <FbIcon.up />
        </button>
        {pathSlot ?? <span className="fb-path" title={cwd}>{cwd}</span>}
        <button type="button" className={`fb-icon-btn${loading ? ' refreshing' : ''}`} aria-busy={loading} onClick={load} title={t('remote.sftp.refresh')} aria-label={t('remote.sftp.refresh')} disabled={loading}>
          <FbIcon.refresh busy={loading} />
        </button>
        <span className="fb-toolbar-rule" aria-hidden="true" />
        <button
          type="button"
          className="fb-icon-btn"
          onClick={() => {
            setCreatingFolder(true)
            setCreatingFile(false)
          }}
          title={t('remote.sftp.newFolder')}
          aria-label={t('remote.sftp.newFolder')}
        >
          <FbIcon.newFolder />
        </button>
        <button
          type="button"
          className="fb-icon-btn"
          onClick={() => {
            setCreatingFile(true)
            setCreatingFolder(false)
          }}
          title={t('remote.sftp.newFile')}
          aria-label={t('remote.sftp.newFile')}
        >
          <FbIcon.newFile />
        </button>
        <button type="button" className="fb-icon-btn" onClick={doUpload} title={t('remote.sftp.uploadTitle')} aria-label={t('remote.sftp.upload')}>
          <FbIcon.upload />
        </button>
      </div>

      {creatingFolder && (
        <div className="fb-form">
          <input
            className="text-input mono"
            autoFocus
            placeholder={t('remote.sftp.newFolderPlaceholder')}
            aria-label={t('remote.sftp.newFolderName')}
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') doMkdir()
              if (e.key === 'Escape') setCreatingFolder(false)
            }}
          />
          <button type="button" className="btn-primary small" onClick={doMkdir}>{t('remote.sftp.create')}</button>
          <button type="button" className="btn-ghost small" onClick={() => setCreatingFolder(false)}>{t('common.cancel')}</button>
        </div>
      )}

      {creatingFile && (
        <div className="fb-form">
          <input
            className="text-input mono"
            autoFocus
            placeholder={t('remote.sftp.newFilePlaceholder')}
            aria-label={t('remote.sftp.newFileName')}
            value={newFileName}
            onChange={(e) => setNewFileName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') doTouch()
              if (e.key === 'Escape') setCreatingFile(false)
            }}
          />
          <button type="button" className="btn-primary small" onClick={doTouch}>{t('remote.sftp.create')}</button>
          <button type="button" className="btn-ghost small" onClick={() => setCreatingFile(false)}>{t('common.cancel')}</button>
        </div>
      )}

      {error && <p className="fb-error" role="alert">{error}</p>}
      {uploading && <p className="fb-status">{t('remote.sftp.uploading')}</p>}

      <div
        ref={rowWindow.ref}
        onScroll={rowWindow.onScroll}
        className={`fb-list ${windowed ? 'fb-windowed ' : ''}${dropTarget === cwd ? 'drop-target' : ''}`}
        onDragOver={(e) => dragOver(e, cwd)}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropTarget(null)
        }}
        onDrop={(e) => dropInto(e, cwd)}
      >
        {loading && entries.length === 0 && <p className="fb-empty">{t('common.loading')}</p>}
        {!loading && entries.length === 0 && !error && <p className="fb-empty">{t('remote.sftp.empty')}</p>}
        {entries.length > 0 && (
          <RowWindow windowed={windowed} height={rowWindow.totalHeight} onFocusPath={setFocusPath}>
            {(windowed ? rowWindow.indices : entries.map((_, i) => i)).map((i) => [i, entries[i]] as const).map(([i, entry]) => (
              <div
                key={entry.path}
                role={windowed ? 'listitem' : undefined}
                data-path={windowed ? entry.path : undefined}
                aria-posinset={windowed ? i + 1 : undefined}
                aria-setsize={windowed ? entries.length : undefined}
                style={windowed ? { top: i * ROW_PITCH } : undefined}
                className={`fb-row ${busyPath === entry.path ? 'busy' : ''} ${dropTarget === entry.path ? 'drop-target' : ''} ${
                  confirmDelete?.path === entry.path ? 'confirming' : ''
                }`}
                draggable={renaming?.path !== entry.path}
                onDragStart={(e) => {
                  e.dataTransfer.setData(ROW_DRAG_TYPE, entry.path)
                  e.dataTransfer.effectAllowed = 'move'
                }}
                onDragOver={entry.type === 'directory' ? (e) => dragOver(e, entry.path) : undefined}
                onDrop={entry.type === 'directory' ? (e) => dropInto(e, entry.path) : undefined}
              >
                {renaming?.path === entry.path ? (
                  <input
                    className="text-input mono fb-rename"
                    autoFocus
                    aria-label={t('remote.sftp.renameAria', { name: entry.name })}
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') doRename()
                      if (e.key === 'Escape') setRenaming(null)
                    }}
                    onBlur={doRename}
                  />
                ) : (
                  <>
                    <div className="fb-row-main" onDoubleClick={() => openEntry(entry)} title={entry.path}>
                      <span className="fb-row-icon">{entryIcon(entry.type)}</span>
                      <span className="fb-row-name">{entry.name}</span>
                    </div>
                    {confirmDelete?.path === entry.path ? (
                      <div className="fb-row-confirm">
                        <button type="button" className="btn-ghost small" onClick={() => setConfirmDelete(null)} autoFocus>
                          {t('remote.sftp.keep')}
                        </button>
                        <button type="button" className="btn-primary small danger" onClick={() => doDelete(entry)}>
                          {t('common.delete')}
                        </button>
                      </div>
                    ) : (
                      <>
                        <span className="fb-row-meta">
                          {[entry.type === 'file' ? formatBytes(entry.size, locale) : '', formatDate(entry.mtime, locale)].filter(Boolean).join(' · ')}
                        </span>
                        <div className="fb-row-actions">
                          {entry.type === 'directory' && (
                            <button
                              type="button"
                              className="fb-row-btn"
                              title={t('remote.sftp.cdHere')}
                              aria-label={t('remote.sftp.cdAria', { name: entry.name })}
                              onClick={() => onCdTerminal(entry.path)}
                            >
                              <FbIcon.terminal />
                            </button>
                          )}
                          {entry.type === 'file' && (
                            <button
                              type="button"
                              className="fb-row-btn"
                              title={t('remote.sftp.download')}
                              aria-label={t('remote.sftp.downloadAria', { name: entry.name })}
                              onClick={() => window.electronAPI.sftpDownload(hostId, entry.path)}
                            >
                              <FbIcon.download />
                            </button>
                          )}
                          <button
                            type="button"
                            className="fb-row-btn"
                            title={t('common.rename')}
                            aria-label={t('remote.sftp.renameAria', { name: entry.name })}
                            onClick={() => {
                              setRenaming(entry)
                              setRenameValue(entry.name)
                            }}
                          >
                            <FbIcon.rename />
                          </button>
                          <button
                            type="button"
                            className="fb-row-btn danger"
                            title={t('common.delete')}
                            aria-label={t('remote.sftp.deleteAria', { name: entry.name })}
                            onClick={() => setConfirmDelete(entry)}
                          >
                            <FbIcon.trash />
                          </button>
                        </div>
                      </>
                    )}
                  </>
                )}
              </div>
            ))}
          </RowWindow>
        )}
      </div>
    </div>
  )
}

/** In a windowed list, the block as tall as every row that the mounted rows sit in, which
 *  also notes the row holding focus so it stays mounted. A plain list gets no wrapper. */
export function RowWindow({
  windowed,
  height,
  onFocusPath,
  children
}: {
  windowed: boolean
  height: number
  onFocusPath: (path: string | null) => void
  children: ReactNode
}) {
  if (!windowed) return <>{children}</>
  return (
    <div
      className="fb-window"
      role="list"
      style={{ height }}
      onFocus={(e) => onFocusPath((e.target as HTMLElement).closest<HTMLElement>('[data-path]')?.dataset.path ?? null)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onFocusPath(null)
      }}
    >
      {children}
    </div>
  )
}
