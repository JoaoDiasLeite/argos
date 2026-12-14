import { fileURLToPath } from 'url'

/** The name Electron gives a clipboard format the platform has no MIME type for. */
export function osClipboardFormat(name: string): string {
  return `electron application/osclipboard;format="${name}"`
}

/** The image types worth reading, best first: PNG is used as it is, the rest is converted. */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/bmp', 'image/gif', 'image/webp'] as const

/** The first type of `wanted` that an item offers, or null. */
export function pickType(offered: readonly string[], wanted: readonly string[]): string | null {
  for (const type of wanted) if (offered.includes(type)) return type
  return null
}

/**
 * Local paths out of a `text/uri-list` payload (RFC 2483): one URI a line, `#` lines are
 * comments. Anything that is not a `file:` URI, or that does not turn into a path on
 * this platform, is left out.
 */
export function pathsFromUriList(text: string): string[] {
  const paths: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || !/^file:/i.test(line)) continue
    try {
      paths.push(fileURLToPath(line))
    } catch {
      // Not a path here (a host on a platform without UNC, a malformed escape).
    }
  }
  return paths
}

/** The first name in the shell's `FileNameW` format: UTF-16, NUL-terminated. */
export function firstFileNameW(bytes: Buffer): string {
  return bytes.toString('ucs2').replace(/\0+$/, '').split('\0')[0]
}
