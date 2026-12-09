import { describe, it, expect } from 'vitest'
import { exposedMembers, interfaceMembers, preloadIpcMethods, scanMain, scanPreload } from './ipc-contract-pure'

describe('scanMain', () => {
  it('reads handle and on registrations with literals and plain templates', () => {
    const { registrations } = scanMain({
      'src/main/a.ts': `
        ipcMain.handle('a:one', () => 1)
        ipcMain.on(\`a:two\`, () => {})
        ipcMain.handleOnce('a:three', () => 1)
        ipcMain.once('a:four', () => {})`
    })
    expect(registrations.map((r) => [r.channel, r.kind, r.line])).toEqual([
      ['a:one', 'handle', 2],
      ['a:two', 'on', 3],
      ['a:three', 'handle', 4],
      ['a:four', 'on', 5]
    ])
  })

  it('resolves local, imported, aliased and object-property constants and concatenation', () => {
    const { registrations } = scanMain({
      'src/main/chans.ts': `export const CH_A = 'x:a'\nexport const CH = { b: 'x:b' } as const`,
      'src/main/a.ts': `
        import { CH_A as A } from './chans'
        const LOCAL = 'x:local'
        ipcMain.handle(A, () => 1)
        ipcMain.handle(LOCAL + ':suffix', () => 1)
        ipcMain.on(LOCAL, () => 1)`,
      'src/main/b.ts': `
        import { CH } from './chans'
        ipcMain.handle(CH.b, () => 1)`
    })
    expect(registrations.map((r) => r.channel)).toEqual(['x:a', 'x:local:suffix', 'x:local', 'x:b'])
  })

  it('returns null and the expression text for names it cannot resolve', () => {
    const { registrations } = scanMain({
      'src/main/a.ts': `
        ipcMain.handle(\`a:\${id}\`, () => 1)
        ipcMain.handle(name, () => 1)
        ipcMain.handle(import_missing.X, () => 1)`
    })
    expect(registrations.map((r) => r.channel)).toEqual([null, null, null])
    expect(registrations[0].expr).toBe('`a:${id}`')
    expect(registrations[1].expr).toBe('name')
  })

  it('does not follow an import that leaves the file map or a non-const binding', () => {
    const { registrations } = scanMain({
      'src/main/a.ts': `
        import { X } from 'some-package'
        import { Y } from './missing'
        let Z = 'x:z'
        ipcMain.handle(X, () => 1)
        ipcMain.handle(Y, () => 1)
        ipcMain.handle(Z, () => 1)`
    })
    expect(registrations.map((r) => r.channel)).toEqual([null, null, null])
  })

  it('collects literals outside the registration argument, so a send is not mistaken for a handler', () => {
    const { literals } = scanMain({
      'src/main/a.ts': `
        ipcMain.handle('only:handled', () => 1)
        send('evt:sent', {})
        win.webContents.send(\`evt:plain\`)`
    })
    expect(literals.has('evt:sent')).toBe(true)
    expect(literals.has('evt:plain')).toBe(true)
    expect(literals.has('only:handled')).toBe(false)
  })

  it('ignores other receivers named handle/on', () => {
    const { registrations } = scanMain({ 'src/main/a.ts': `emitter.on('x', () => 1)\nother.handle('y')` })
    expect(registrations).toEqual([])
  })
})

describe('scanPreload', () => {
  it('classifies invoke, send and subscribe and ignores removeListener', () => {
    const uses = scanPreload(
      'src/preload/index.ts',
      `
      const api = {
        a: () => ipcRenderer.invoke('c:a'),
        b: () => ipcRenderer.send('c:b'),
        c: (cb) => { ipcRenderer.on('c:c', cb); return () => ipcRenderer.removeListener('c:c', cb) },
        d: () => ipcRenderer.once('c:d', () => {})
      }`
    )
    expect(uses.map((u) => [u.channel, u.kind])).toEqual([
      ['c:a', 'invoke'],
      ['c:b', 'send'],
      ['c:c', 'subscribe'],
      ['c:d', 'subscribe']
    ])
  })

  it('resolves a constant imported from another file and flags an unresolvable one', () => {
    const uses = scanPreload(
      'src/preload/index.ts',
      `import { CH } from '../shared/chans'\nipcRenderer.invoke(CH)\nipcRenderer.invoke(dynamic)`,
      { 'src/shared/chans.ts': `export const CH = 'shared:ch'` }
    )
    expect(uses.map((u) => u.channel)).toEqual(['shared:ch', null])
  })
})

describe('preloadIpcMethods', () => {
  it('lists every ipcRenderer method used', () => {
    const m = preloadIpcMethods(`ipcRenderer.invoke('a'); ipcRenderer.sendSync('b'); ipcRenderer.removeListener('c', f)`)
    expect([...m].sort()).toEqual(['invoke', 'removeListener', 'sendSync'])
  })
})

describe('exposedMembers', () => {
  it('reads the keys through satisfies/as wrappers and marks spreads and computed keys', () => {
    const m = exposedMembers(`
      contextBridge.exposeInMainWorld('electronAPI', {
        platform: 'x',
        notify: () => 1,
        'quoted-key': 2,
        ...more,
        [dyn]: 3
      } satisfies ElectronAPI)`)
    expect(m?.map((x) => x.name)).toEqual(['platform', 'notify', 'quoted-key', '...more', '<computed [dyn]>'])
  })

  it('returns null when nothing is exposed', () => {
    expect(exposedMembers(`const x = 1`)).toBeNull()
  })
})

describe('interfaceMembers', () => {
  it('reads required and optional members, methods and properties', () => {
    const r = interfaceMembers(
      `export interface ElectronAPI { a: () => void; b?: () => void; c(x: number): void; 'd-e': string }
       interface Other { z: 1 }`,
      'ElectronAPI'
    )
    expect(r?.members).toEqual([
      { name: 'a', optional: false },
      { name: 'b', optional: true },
      { name: 'c', optional: false },
      { name: 'd-e', optional: false }
    ])
    expect(r?.extendsOther).toBe(false)
  })

  it('notes an extends clause and returns null for a missing interface', () => {
    expect(interfaceMembers(`interface A extends B { x: 1 }`, 'A')?.extendsOther).toBe(true)
    expect(interfaceMembers(`interface A { x: 1 }`, 'B')).toBeNull()
  })
})
