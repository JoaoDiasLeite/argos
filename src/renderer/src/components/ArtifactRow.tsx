import { useId } from 'react'
import { ProjectArtifact } from '../lib/project-artifacts'
import { useConfirmed } from '../hooks/useConfirmed'
import { useT } from '../i18n'
import Confirmed from './Confirmed'

interface Props {
  artifact: ProjectArtifact
  /** The project it came from, where the list spans several. */
  project?: string
  /** How long ago it was updated, worded by the view like the session rows' own. */
  age: string
  selected: boolean
  onSelect: () => void
}

/** One artifact in the Projects list: what it is, where it came from, and its link. */
export default function ArtifactRow({ artifact, project, age, selected, onSelect }: Props) {
  const t = useT()
  const [copied, confirm] = useConfirmed()
  // Both actions read the same on every row; the title is what tells them apart.
  const titleId = useId()
  const copy = (): void => {
    // The main process's clipboard when the renderer's is refused (no focus, no permission).
    navigator.clipboard
      .writeText(artifact.url)
      .catch(() => window.electronAPI.clipboardWrite(artifact.url))
      .then(
        () => confirm(),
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
        <span id={titleId} className="pv-art-title" title={title}>
          {title}
        </span>
        <span className="pv-art-session" title={artifact.session.title}>
          {project && (
            <>
              <span className="pv-art-project">{project}</span>{' · '}
            </>
          )}
          {artifact.session.title}
        </span>
      </button>
      <span className="pv-art-time">{age}</span>
      <div className="pv-art-actions">
        <button type="button" className="btn-ghost small pv-art-copy" onClick={copy} aria-describedby={titleId}>
          {copied ? <Confirmed>{t('projects.artifacts.copied')}</Confirmed> : t('projects.artifacts.copyLink')}
        </button>
        <a
          className="btn-ghost small"
          href={artifact.url}
          target="_blank"
          rel="noreferrer"
          aria-describedby={titleId}
        >
          {t('projects.artifacts.open')}
        </a>
      </div>
    </div>
  )
}
