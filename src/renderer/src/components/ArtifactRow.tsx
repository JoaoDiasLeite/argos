import { useEffect, useState, type KeyboardEvent } from 'react'
import { ProjectArtifact } from '../lib/project-artifacts'
import { useT } from '../i18n'

interface Props {
  artifact: ProjectArtifact
  /** How long ago it was updated, worded by the view like the session rows' own. */
  age: string
  selected: boolean
  onSelect: () => void
}

/** The view's window listener resumes the peeked session on Enter; an action is not that. */
const keepKey = (e: KeyboardEvent): void => e.stopPropagation()

/** One artifact in the Projects list: what it is, where it came from, and its link. */
export default function ArtifactRow({ artifact, age, selected, onSelect }: Props) {
  const t = useT()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const id = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(id)
  }, [copied])
  const copy = (): void => {
    // The main process's clipboard when the renderer's is refused (no focus, no permission).
    navigator.clipboard
      .writeText(artifact.url)
      .catch(() => window.electronAPI.clipboardWrite(artifact.url))
      .then(
        () => setCopied(true),
        () => {}
      )
  }
  const title = artifact.title || t('projects.artifacts.untitled')

  return (
    <div data-session-row className={`pv-art ${selected ? 'sel' : ''}`}>
      <button
        type="button"
        className="pv-art-main"
        onClick={onSelect}
        aria-current={selected}
        // Tabbing to a row selects it, so the Enter that follows resumes this row's
        // session and not the one selected before.
        onKeyUp={(e) => {
          if (e.key === 'Tab') onSelect()
        }}
      >
        <span className="pv-art-title" title={title}>
          {title}
        </span>
        <span className="pv-art-session" title={artifact.session.title}>
          {artifact.session.title}
        </span>
      </button>
      <span className="pv-art-time">{age}</span>
      <div className="pv-art-actions">
        <button type="button" className="btn-ghost small pv-art-copy" onClick={copy} onKeyDown={keepKey}>
          {copied ? t('projects.artifacts.copied') : t('projects.artifacts.copyLink')}
        </button>
        <a className="btn-ghost small" href={artifact.url} target="_blank" rel="noreferrer" onKeyDown={keepKey}>
          {t('projects.artifacts.open')}
        </a>
      </div>
    </div>
  )
}
