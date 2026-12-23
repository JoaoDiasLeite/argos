import { describe, it, expect } from 'vitest'
import { pathToFileURL } from 'url'
import { firstFileNameW, IMAGE_TYPES, osClipboardFormat, pathsFromUriList, pickType } from './clipboard-read-pure'

describe('pickType', () => {
  it('takes the best image type an item offers', () => {
    expect(pickType(['text/html', 'image/jpeg', 'image/png'], IMAGE_TYPES)).toBe('image/png')
    expect(pickType(['text/html', 'image/jpeg'], IMAGE_TYPES)).toBe('image/jpeg')
  })

  it('finds nothing in an item with none of the types', () => {
    expect(pickType(['text/plain', 'text/html'], IMAGE_TYPES)).toBeNull()
    expect(pickType([], ['text/uri-list'])).toBeNull()
  })
})

describe('osClipboardFormat', () => {
  it('names a platform format the way the clipboard lists it', () => {
    expect(osClipboardFormat('FileNameW')).toBe('electron application/osclipboard;format="FileNameW"')
  })
})

describe('pathsFromUriList', () => {
  const one = process.platform === 'win32' ? 'C:\\Users\\me\\a file.txt' : '/home/me/a file.txt'
  const two = process.platform === 'win32' ? 'D:\\data\\relatório.pdf' : '/data/relatório.pdf'

  it('reads one path a line, in order, with escapes undone', () => {
    const list = [pathToFileURL(one).href, pathToFileURL(two).href].join('\r\n') + '\r\n'
    expect(pathsFromUriList(list)).toEqual([one, two])
  })

  it('skips comments, blank lines and what is not a file', () => {
    const list = ['# copied from somewhere', '', 'https://example.com/a', pathToFileURL(one).href, 'file:///%'].join('\n')
    expect(pathsFromUriList(list)).toEqual([one])
  })

  it('reads nothing from an empty payload', () => {
    expect(pathsFromUriList('')).toEqual([])
  })
})

describe('firstFileNameW', () => {
  it('reads the first name and drops the terminator', () => {
    expect(firstFileNameW(Buffer.from('C:\\a\\b.txt\0', 'ucs2'))).toBe('C:\\a\\b.txt')
    expect(firstFileNameW(Buffer.from('one\0two\0\0', 'ucs2'))).toBe('one')
  })

  it('reads nothing from an empty buffer', () => {
    expect(firstFileNameW(Buffer.alloc(0))).toBe('')
  })
})
