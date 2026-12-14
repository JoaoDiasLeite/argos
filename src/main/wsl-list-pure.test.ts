import { describe, expect, it } from 'vitest'
import {
  decodeWslOutput,
  distrosToProbe,
  parseDistroList,
  parseRunningNames,
  resolveRunning
} from './wsl-list-pure'

const utf16 = (s: string, bom = false): Buffer =>
  Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(s, 'utf16le')])

const EN = '  NAME            STATE           VERSION\r\n* Ubuntu          Running         2\r\n  docker-desktop  Stopped         2\r\n'
const PT =
  '  NOME            ESTADO          VERSÃO\r\n* Ubuntu          Em execução     2\r\n  Debian          Parado          2\r\n'

describe('decodeWslOutput', () => {
  it('decodes UTF-16LE with a BOM', () => {
    expect(decodeWslOutput(utf16(EN, true))).toBe(EN)
  })
  it('decodes UTF-16LE without a BOM', () => {
    expect(decodeWslOutput(utf16(EN))).toBe(EN)
  })
  it('passes UTF-8 through and strips stray NULs', () => {
    expect(decodeWslOutput(Buffer.from('Ubuntu\n', 'utf8'))).toBe('Ubuntu\n')
    expect(decodeWslOutput(Buffer.from('Ub\0untu\n', 'utf8'))).toBe('Ubuntu\n')
  })
  it('returns empty for no bytes', () => {
    expect(decodeWslOutput(Buffer.alloc(0))).toBe('')
  })
})

describe('parseDistroList', () => {
  it('reads an English listing', () => {
    expect(parseDistroList(decodeWslOutput(utf16(EN, true)))).toEqual([
      { name: 'Ubuntu', isDefault: true, state: 'Running' },
      { name: 'docker-desktop', isDefault: false, state: 'Stopped' }
    ])
  })
  it('reads a Portuguese listing whose state has two words', () => {
    expect(parseDistroList(PT)).toEqual([
      { name: 'Ubuntu', isDefault: true, state: 'Em execução' },
      { name: 'Debian', isDefault: false, state: 'Parado' }
    ])
  })
  it('survives a BOM and NULs left in the text', () => {
    const text = '﻿' + EN.replace(/(.)/g, '$1\0')
    expect(parseDistroList(text).map((r) => r.name)).toEqual(['Ubuntu', 'docker-desktop'])
  })
  it('skips usage text and notices', () => {
    expect(parseDistroList('Usage: wsl.exe [Argument]\r\nArguments:\r\n  --install\r\n')).toEqual([])
    expect(parseDistroList('Não existem distribuições instaladas.\r\n')).toEqual([])
  })
})

describe('running state', () => {
  const rows = parseDistroList(PT)
  it('takes running distros from the running list, whatever language the state is in', () => {
    const names = parseRunningNames('Ubuntu\r\n', rows.map((r) => r.name))
    expect([...resolveRunning(rows, names)]).toEqual(['Ubuntu'])
  })
  it('ignores a localised "none running" notice', () => {
    const names = parseRunningNames('Não existem distribuições em execução.\r\n', ['Ubuntu', 'Debian'])
    expect(resolveRunning(rows, names).size).toBe(0)
  })
  it('falls back to the English word, and to not running otherwise, when the list is unavailable', () => {
    expect([...resolveRunning(parseDistroList(EN), null)]).toEqual(['Ubuntu'])
    expect(resolveRunning(rows, null).size).toBe(0)
  })
})

describe('distrosToProbe', () => {
  const d = [
    { name: 'Ubuntu', running: true },
    { name: 'Debian', running: false },
    { name: 'docker-desktop', running: true },
    { name: 'Hidden', running: true }
  ]
  const opts = { skip: new Set(['docker-desktop']), hidden: new Set(['Hidden']) }
  it('a background poll only touches running distros', () => {
    expect(distrosToProbe(d, { ...opts, wake: false }).map((x) => x.name)).toEqual(['Ubuntu'])
  })
  it('a user action may touch stopped ones too', () => {
    expect(distrosToProbe(d, { ...opts, wake: true }).map((x) => x.name)).toEqual(['Ubuntu', 'Debian'])
  })
})
