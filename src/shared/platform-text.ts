/**
 * Picks the wording for the OS the app runs on. Text that names Windows settings or
 * Windows limits has a macOS twin and a neutral one for every other platform, so a
 * Linux user is never pointed at a Windows dialog. `platform` is `process.platform`
 * (or the preload's copy of it); an unknown or empty value takes the neutral wording.
 */
export function byPlatform<T extends string>(
  platform: string,
  choices: { windows: T; mac: T; other: T }
): T {
  if (platform === 'win32') return choices.windows
  if (platform === 'darwin') return choices.mac
  return choices.other
}
