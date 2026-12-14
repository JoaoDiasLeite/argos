import { readClipboardBytes } from './clipboard-read'
import { firstFileNameW, osClipboardFormat, pathsFromUriList } from './clipboard-read-pure'
import { execFile } from 'child_process'
import { powershellExe } from './local-exe'

const TIMEOUT_MS = 5000

/**
 * The files on the clipboard — what Explorer's Copy leaves there — or an empty list.
 *
 * The clipboard offers the list as `text/uri-list`, one `file:` URI a line, and that
 * is read first. Should it be missing while files are there, the older way still
 * applies: `FileNameW`, the shell's single-name format, which Explorer sets alongside
 * the real list but which only ever carries the first file, serves as the cheap "are
 * there files at all?" check — a paste with none must not pay for a spawn — and the
 * whole list then comes from .NET's `GetFileDropList` through PowerShell. Should that
 * fail too, the one name we already have is still better than pasting nothing.
 *
 * Windows only: elsewhere the formats differ, and no terminal here has asked for them.
 */
export async function readClipboardFiles(): Promise<string[]> {
  if (process.platform !== 'win32') return []
  const listed = await readClipboardBytes('text/uri-list')
  const fromList = listed ? pathsFromUriList(listed.toString('utf8')) : []
  if (fromList.length) return fromList

  const name = await readClipboardBytes(osClipboardFormat('FileNameW'))
  const first = name ? firstFileNameW(name) : ''
  if (!first) return []

  const script =
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8; ' +
    'Add-Type -AssemblyName System.Windows.Forms; ' +
    '[System.Windows.Forms.Clipboard]::GetFileDropList()'
  return new Promise((resolve) => {
    execFile(
      powershellExe(),
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', script],
      { timeout: TIMEOUT_MS, windowsHide: true, encoding: 'utf8' },
      (err, stdout) => {
        const all = err ? [] : String(stdout).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
        resolve(all.length ? all : [first])
      }
    )
  })
}
