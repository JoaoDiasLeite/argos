import { useEffect, useState, type ReactNode } from 'react'
import { FileNode } from '../types'
import { FbIcon, ROW_HEIGHT, ROW_PITCH, RowWindow } from './SftpBrowser'
import { useWindowedList } from '../hooks/useWindowedList'
import { shouldWindow } from '../lib/list-window-pure'
import { useT } from '../i18n'
import './SftpBrowser.css'

interface Props {
  /** Directory being browsed, as a real Windows path (a WSL distro's UNC share,
   *  \\wsl.localhost\<distro>\…, for the WSL "Connect" view). Owned by the parent view. */
  dir: string
  /** What opens the pane's bar, before the toolbar's icons: the session's Files / History
   *  switch. The bar is the browser's so the icons and the switch share one 37 px line. */
  barSlot?: ReactNode
  /** The parent's editable path field, on its own line under the bar. Without it the
   *  line just prints `dir`. */
  pathSlot?: ReactNode
  onNavigate: (dir: string) => void
  onOpenFile: (entry: FileNode) => void
  /** "cd terminal here" — a one-way affordance, not a two-way sync with the terminal. */
  onCdTerminal: (dir: string) => void
}

function winJoin(dir: string, name: string): string {
  return dir.endsWith('\\') ? `${dir}${name}` : `${dir}\\${name}`
}

/** The folder above `dir`, or null at a root: a drive (`C:\`) or a UNC share
 *  (`\\wsl.localhost\<distro>`), which has nothing listable above it. */
export function winParent(dir: string): string | null {
  const clean = dir.replace(/\\+$/, '')
  const i = clean.lastIndexOf('\\')
  if (i <= 0) return null
  const parent = clean.slice(0, i)
  if (/^\\\\[^\\]*$/.test(parent)) return null
  if (/^[A-Za-z]:$/.test(parent)) return `${parent}\\`
  return parent
}

/** Local/WSL-share file browser used by the WSL "Connect" session view — mirrors
 *  SftpBrowser's toolbar/actions (refresh, new folder, open→edit, rename, delete) over
 *  the local-fs IPC instead of SFTP. Upload/download are omitted for v1 (see plan notes) —
 *  a WSL share is already a plain Windows folder, reachable from Explorer directly. */
export default function LocalBrowser({ dir, barSlot, pathSlot, onNavigate, onOpenFile, onCdTerminal }: Props) {
  const t = useT()
  const parent = winParent(dir)
  const [entries, setEntries] = useState<FileNode[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busyPath, setBusyPath] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<FileNode | null>(null)
  const [renaming, setRenaming] = useState<FileNode | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [creatingFile, setCreatingFile] = useState(false)
  const [newFileName, setNewFileName] = useState('')

  // Same rule as the remote list: past a threshold only the rows near the viewport are
  // mounted, and an ordinary folder stays a plain list. The row being renamed or asked
  // about, and the one holding keyboard focus, stay mounted wherever the list is scrolled.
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

  const load = async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await window.electronAPI.readDir(dir)
      if ('error' in res) setError(res.error || t('remote.sftp.listFailed'))
      else setEntries(res)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('remote.sftp.listFailed'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
    setConfirmDelete(null)
    setRenaming(null)
    setCreatingFolder(false)
    setCreatingFile(false)
  }, [dir])

  const openEntry = (entry: FileNode) => {
    if (entry.type === 'directory') onNavigate(entry.path)
    else onOpenFile(entry)
  }

  const doDelete = async (entry: FileNode) => {
    setBusyPath(entry.path)
    const res = await window.electronAPI.fsDelete(entry.path)
    setBusyPath(null)
    setConfirmDelete(null)
    if (res.ok) load()
    else setError(res.error || t('remote.sftp.deleteFailed'))
  }

  const doRename = async () => {
    if (!renaming) return
    const name = renameValue.trim()
    if (!name || name === renaming.name) {
      setRenaming(null)
      return
    }
    const to = winJoin(dir, name)
    setBusyPath(renaming.path)
    const res = await window.electronAPI.fsRename(renaming.path, to)
    setBusyPath(null)
    setRenaming(null)
    if (res.ok) load()
    else setError(res.error || t('remote.sftp.renameFailed'))
  }

  const doMkdir = async () => {
    const name = newFolderName.trim()
    if (!name) {
      setCreatingFolder(false)
      return
    }
    const res = await window.electronAPI.fsMkdir(winJoin(dir, name))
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
    // fsWriteFile happily overwrites whatever's already there, and it doesn't know the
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
    const path = winJoin(dir, name)
    const res = await window.electronAPI.fsWriteFile(path, '')
    setCreatingFile(false)
    setNewFileName('')
    if (res.ok) {
      await load()
      onOpenFile({ name, path, type: 'file' })
    } else {
      setError(res.error || t('remote.sftp.createFailed'))
    }
  }

  return (
    <div className="fb">
      <div className="fb-toolbar">
        {barSlot}
        <span className="fb-toolbar-spacer" />
        <button
          type="button"
          className="fb-icon-btn"
          onClick={() => parent && onNavigate(parent)}
          title={t('remote.sftp.up')}
          aria-label={t('remote.sftp.up')}
          disabled={!parent}
        >
          <FbIcon.up />
        </button>
        <button type="button" className="fb-icon-btn" onClick={load} title={t('remote.sftp.refresh')} aria-label={t('remote.sftp.refresh')} disabled={loading}>
          <FbIcon.refresh />
        </button>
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
      </div>
      <div className="fb-pathrow">{pathSlot ?? <span className="fb-path" title={dir}>{dir}</span>}</div>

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

      {error && <p className="fb-error">{error}</p>}

      <div ref={rowWindow.ref} onScroll={rowWindow.onScroll} className={`fb-list fb-local${windowed ? ' fb-windowed' : ''}`}>
        {loading && entries.length === 0 && <p className="fb-empty">{t('common.loading')}</p>}
        {!loading && entries.length === 0 && !error && <p className="fb-empty">{t('remote.sftp.empty')}</p>}
        <RowWindow windowed={windowed} height={rowWindow.totalHeight} onFocusPath={setFocusPath}>
          {(windowed ? rowWindow.indices.map((i) => [i, entries[i]] as const) : entries.map((e, i) => [i, e] as const)).map(([i, entry]) => (
            <div
              key={entry.path}
              role={windowed ? 'listitem' : undefined}
              data-path={windowed ? entry.path : undefined}
              aria-posinset={windowed ? i + 1 : undefined}
              aria-setsize={windowed ? entries.length : undefined}
              style={windowed ? { top: i * ROW_PITCH } : undefined}
              className={`fb-row ${busyPath === entry.path ? 'busy' : ''}${windowed && confirmDelete?.path === entry.path ? ' confirming' : ''}`}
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
                    <span className="fb-row-icon">{entry.type === 'directory' ? <FbIcon.folder /> : <FbIcon.file />}</span>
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
                  )}
                </>
              )}
            </div>
          ))}
        </RowWindow>
      </div>
    </div>
  )
}
