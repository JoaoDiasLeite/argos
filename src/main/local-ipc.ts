/**
 * What the renderer asks of this computer: WSL distros, the sidebar's project names, git,
 * the local file browser and the clipboard. No state of its own.
 */
import { dialog, ipcMain } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { listDistros, testDistro, testDistroClaude, wslHistory, wslHome, listWslDriveMap, wslClipboardImageCapable, wslToLinuxPaths, wslShareRoot } from './wsl'
import { getHiddenDistros, setDistroHidden, getProjectNames, setProjectName } from './store'
import { getStatus, getRepoName, getFileDiff } from './git'
import { readClipboardFiles } from './clipboard-files'
import { readClipboardPng, readClipboardText, writeClipboardText } from './clipboard-read'
import { readTextFile, fsWriteFile, fsMkdir, fsRename, fsDelete } from './local-fs'
import { posixToWslUnc } from './local-fs-pure'
import { getMainWindow } from './main-window'

/** Registers the handlers; called once, from index.ts as it loads. */
export function registerLocalIpc(): void {
  // ─── WSL ──────────────────────────────────────────────────────────────────

  ipcMain.handle('wsl:list', () => listDistros())
  ipcMain.handle('wsl:test', (_, distro: string) => testDistro(distro))
  ipcMain.handle('wsl:test-claude', (_, distro: string) => testDistroClaude(distro))
  ipcMain.handle('wsl:hidden', () => getHiddenDistros())
  ipcMain.handle('wsl:set-hidden', (_, distro: string, hidden: boolean) => setDistroHidden(distro, hidden))
  ipcMain.handle('wsl:history', (_, distro: string) => wslHistory(distro))
  ipcMain.handle('wsl:home', (_, distro: string) => wslHome(distro))
  ipcMain.handle('wsl:drive-map', () => listWslDriveMap())
  // Asked when a WSL terminal opens, not when something is pasted into it: the probe boots
  // the distro if it is cold, and a paste should never wait on that. See wsl.ts.
  ipcMain.handle('wsl:clipboard-image-capable', (_, distro: string) => wslClipboardImageCapable(distro))
  ipcMain.handle('wsl:to-linux-paths', (_, distro: string, paths: string[]) => wslToLinuxPaths(distro, paths))

  // ─── Project names (sidebar custom display names) ─────────────────────────────

  ipcMain.handle('projects:get-names', () => getProjectNames())
  ipcMain.handle('projects:set-name', (_, key: string, name: string) => {
    setProjectName(key, name)
    return true
  })

  // ─── Git ──────────────────────────────────────────────────────────────────────

  ipcMain.handle('git:status', (_, cwd: string) => getStatus(cwd))
  ipcMain.handle('git:file-diff', (_, cwd: string, filePath: string, origPath?: string) => getFileDiff(cwd, filePath, origPath))
  ipcMain.handle('git:repo-name', (_, cwd: string) => getRepoName(cwd))

  // ─── File System ──────────────────────────────────────────────────────────────

  ipcMain.handle('fs:read-dir', (_, dirPath: string) => {
    try {
      const entries = fs.readdirSync(dirPath, { withFileTypes: true })
      return entries
        .filter((e) => !e.name.startsWith('.'))
        .map((e) => ({
          name: e.name,
          path: path.join(dirPath, e.name),
          type: e.isDirectory() ? 'directory' : 'file'
        }))
        .sort((a, b) => {
          if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
          return a.name.localeCompare(b.name)
        })
    } catch (err: unknown) {
      return { error: err instanceof Error ? err.message : String(err) }
    }
  })

  /**
   * The clipboard, for the renderer's own Ctrl+V handling.
   *
   * An image wins over text when both are present: a screenshot on the clipboard also
   * carries a text/html fragment, and pasting that markup into a composer instead of
   * the picture is never what was meant.
   *
   * Read here rather than through `navigator.clipboard` in the renderer because that
   * one needs a permission prompt this app has no way to answer, while the main
   * process can simply read it.
   *
   * Files copied in Explorer come back as their paths, for a terminal to type out; they
   * carry no text of their own, so without this such a paste did nothing at all.
   */
  ipcMain.handle('clipboard:read', async () => {
    const png = await readClipboardPng()
    if (png) {
      return { image: { mediaType: 'image/png', data: png.toString('base64') } }
    }
    const text = await readClipboardText()
    if (text) return { text }
    const files = await readClipboardFiles()
    return files.length ? { text, files } : { text }
  })

  /**
   * Put text on the clipboard on the renderer's behalf — used by the terminals' OSC 52
   * handler, where a CLI on the far side of a pty asks the terminal to copy for it. The
   * renderer's own `navigator.clipboard.writeText` wants a user gesture, and a sequence
   * arriving from the pty is not one.
   */
  ipcMain.handle('clipboard:write', async (_e, text: string) => {
    await writeClipboardText(text)
  })

  /**
   * Put the clipboard's image somewhere the terminal's CLI can actually reach, and
   * return the path to type at it.
   *
   * A WSL chat runs `claude` inside the distro, where the Windows clipboard does not
   * exist — Alt+V there answers "no image in clipboard found", correctly, because from
   * inside Linux there is none. Argos sits on the Windows side of that boundary and can
   * see it, so it writes the image across and hands back a path the CLI can open.
   *
   * For a distro the file goes to its own `/tmp` over the UNC share rather than through
   * `/mnt/c`: not every distro mounts the Windows drives, and the share is the same one
   * this app already reads sessions from.
   *
   * SSH is refused rather than fudged. The file would land on this machine while the CLI
   * looked for it on another, and a path that silently points at nothing is worse than a
   * refusal that says so.
   */
  ipcMain.handle(
    'clipboard:image-to-file',
    async (_, wslDistro?: string, remoteHostId?: string) => {
      if (remoteHostId) return { ok: false as const, error: 'remote' as const }
      const png = await readClipboardPng()
      if (!png) return { ok: false as const, error: 'no-image' as const }
      const name = `argos-paste-${Date.now()}.png`
      try {
        if (wslDistro) {
          // Built with posixToWslUnc rather than by hand. Written by hand it was
          // `\\wsl.localhost\${d}\tmp\${n}`, where JS reads `\$` as an escaped dollar —
          // so the distro never interpolated — and `\t` as a tab. The write failed
          // every time, and the failure looked exactly like "no image on the clipboard".
          const posix = `/tmp/${name}`
          await fs.promises.writeFile(posixToWslUnc(wslDistro, posix, wslShareRoot(wslDistro)), png)
          return { ok: true as const, path: posix }
        }
        const full = path.join(os.tmpdir(), name)
        await fs.promises.writeFile(full, png)
        return { ok: true as const, path: full }
      } catch (e) {
        return { ok: false as const, error: 'failed' as const, message: (e as Error).message }
      }
    }
  )


  ipcMain.handle('fs:open-folder', async (_, defaultPath?: string) => {
    const mainWindow = getMainWindow()
    if (!mainWindow) return null
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory'],
      ...(defaultPath ? { defaultPath } : {})
    })
    if (result.canceled) return null
    return result.filePaths[0]
  })

  // Size/binary-guarded text read (same result shape as sftp:read), used by the file editor:
  // it never hands back a multi-megabyte or binary blob.
  ipcMain.handle('fs:read-text', (_, filePath: string) => readTextFile(filePath))

  // Guarded local-fs mutation IPC — backs the WSL "Connect" file browser (LocalBrowser),
  // which lists via fs:read-dir and reads via fs:read-text above, and writes via these. See
  // local-fs.ts for the empty-path / filesystem-root guards.
  ipcMain.handle('fs:write-file', (_, filePath: string, content: string) => fsWriteFile(filePath, content))
  ipcMain.handle('fs:mkdir', (_, dirPath: string) => fsMkdir(dirPath))
  ipcMain.handle('fs:rename', (_, from: string, to: string) => fsRename(from, to))
  ipcMain.handle('fs:delete', (_, targetPath: string) => fsDelete(targetPath))
}
