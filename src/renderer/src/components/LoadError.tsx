import { useT } from '../i18n'

/**
 * A view that could not read what it shows says so, with the short cause and a way to try
 * again: never the empty state, which would claim there is nothing there.
 */
export default function LoadError({
  title,
  cause,
  onRetry,
  inline
}: {
  title: string
  cause: string
  onRetry: () => void
  /** A strip above content that still shows, instead of the whole view's body. */
  inline?: boolean
}) {
  const t = useT()
  return (
    <div className={inline ? 'view-load-error inline' : 'view-load-error'} role="alert">
      <strong>{title}</strong>
      {cause && <span className="view-load-error-cause">{cause}</span>}
      <button type="button" className="btn-ghost" onClick={onRetry}>
        {t('common.retry')}
      </button>
    </div>
  )
}
