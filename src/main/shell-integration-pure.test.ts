import { describe, expect, it } from 'vitest'
import { extractLaunchAction } from './shell-integration-pure'

describe('extractLaunchAction', () => {
  it('takes the folder after --folder, spaces and all', () => {
    expect(extractLaunchAction(['Argos.exe', '--folder', 'C:\\dev\\my proj'], 'win32')).toEqual({ type: 'folder', path: 'C:\\dev\\my proj' })
    expect(extractLaunchAction(['Argos.exe', '--new-chat'], 'win32')).toEqual({ type: 'new-chat' })
    expect(extractLaunchAction(['Argos.exe'], 'win32')).toBeNull()
  })

  it('gets a drive root back whole, though its closing quote followed a backslash', () => {
    // `--folder "C:\"` is split by Windows as `C:"`.
    expect(extractLaunchAction(['Argos.exe', '--folder', 'C:"'], 'win32')).toEqual({ type: 'folder', path: 'C:\\' })
    expect(extractLaunchAction(['Argos.exe', '--folder', 'D:\\M\u00fasica"'], 'win32')).toEqual({ type: 'folder', path: 'D:\\M\u00fasica\\' })
  })

  it('leaves any other path as it came', () => {
    expect(extractLaunchAction(['Argos.exe', '--folder', 'C:\\'], 'win32')).toEqual({ type: 'folder', path: 'C:\\' })
    expect(extractLaunchAction(['Argos.exe', '--folder', 'a"b"'], 'win32')).toEqual({ type: 'folder', path: 'a"b"' })
    expect(extractLaunchAction(['argos', '--folder', '/home/jo/say "hi"'], 'linux')).toEqual({ type: 'folder', path: '/home/jo/say "hi"' })
  })
})
