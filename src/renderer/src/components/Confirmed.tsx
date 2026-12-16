import type { ReactNode } from 'react'

/**
 * What a control shows for a moment after its action worked: a check that fades in, then
 * the word ("Copied", "Saved"). The one confirmation in the app (SYSTEM-DESIGN.md §11);
 * pair it with `useConfirmed`. Styles are `.confirmed` in shared.css.
 */
export default function Confirmed({ children }: { children: ReactNode }) {
  return (
    <span className="confirmed">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <polyline points="20 6 9 17 4 12" />
      </svg>
      {children}
    </span>
  )
}
