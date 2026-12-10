export type LaunchAction = { type: 'folder'; path: string } | { type: 'new-chat' }

/**
 * Parse a launch action from an argv array (process.argv on first launch, or the
 * `commandLine` of a second-instance event). `--folder` takes the next arg as the
 * path (a single argv entry even with spaces); `--new-chat` is a bare flag.
 * Returns null when neither is present.
 */
export function extractLaunchAction(argv: string[], platform: string = process.platform): LaunchAction | null {
  const folderIdx = argv.indexOf('--folder')
  if (folderIdx !== -1 && argv[folderIdx + 1]) {
    return { type: 'folder', path: folderArg(argv[folderIdx + 1], platform) }
  }
  if (argv.includes('--new-chat')) return { type: 'new-chat' }
  return null
}

/**
 * The folder meant by a `--folder "<path>"` (Explorer's `"%V"`, a Jump List entry). On
 * Windows, for a path that ends in `\` (a drive root, `C:\`) the closing quote follows a
 * backslash, and Windows reads `\"` as a quote inside the argument: it arrives as `C:"`. A
 * Windows path cannot hold a `"`, so a single final one can only be that backslash, and is
 * turned back into it. Anything else is left as it came.
 */
function folderArg(arg: string, platform: string): string {
  if (platform !== 'win32' || !arg.endsWith('"') || arg.indexOf('"') !== arg.length - 1) return arg
  return `${arg.slice(0, -1)}\\`
}
