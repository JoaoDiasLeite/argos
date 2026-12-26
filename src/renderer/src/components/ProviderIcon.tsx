import type { ProviderId } from '../types'

// A small monochrome glyph shown before an account or tool name to signal its provider —
// simplified brand marks (Claude spark / Codex hexagon / Gemini sparkle), no colors,
// inheriting currentColor so they stay subtle against the row text.
export default function ProviderIcon({ provider, size = 13 }: { provider: ProviderId; size?: number }) {
  if (provider === 'codex') {
    return (
      <svg className="provider-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
        <polygon points="12 3 20 7.5 20 16.5 12 21 4 16.5 4 7.5" />
      </svg>
    )
  }
  if (provider === 'gemini') {
    return (
      <svg className="provider-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3c0 4.5-4.5 9-9 9 4.5 0 9 4.5 9 9 0-4.5 4.5-9 9-9-4.5 0-9-4.5-9-9z" />
      </svg>
    )
  }
  return (
    <svg className="provider-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M12 4v16M5 8l14 8M19 8l-14 8" />
    </svg>
  )
}
