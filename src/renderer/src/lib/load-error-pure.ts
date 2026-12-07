/**
 * The short cause to show next to "could not load": what the main process said, without
 * Electron's "Error invoking remote method 'x': Error:" wrapper, on one line and no longer
 * than a sentence. Empty when there is nothing useful to say.
 */
export function loadErrorCause(e: unknown, max = 160): string {
  const raw = e instanceof Error ? e.message : typeof e === 'string' ? e : ''
  const text = raw
    .replace(/^Error invoking remote method '[^']*':\s*/, '')
    .replace(/^(?:\w*Error):\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
