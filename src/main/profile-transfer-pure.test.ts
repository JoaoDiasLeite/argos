import { describe, it, expect } from 'vitest'
import { gunzipSync, gzipSync } from 'zlib'
import { constants as bufferConstants } from 'buffer'
import { generateKeyPairSync } from 'crypto'
import { PassThrough, Readable } from 'stream'
import * as path from 'path'
import { LEGACY_SEARCH_INDEX_FILES, SEARCH_INDEX_FILE } from './search-index-pure'
import { TRANSCRIPT_INDEX_FILE } from './transcript-index-pure'
import { ASSISTANT_PREFS_DEFAULTS } from './assistant-prefs-pure'
import { FACTS_MAX, dayBefore, dayOf } from './assistant-store-pure'
import {
  ASSISTANT_DIR,
  BUNDLE_VERSION_SEALED,
  CLEAR_DIRS,
  BACKUP_FILES,
  COMPANION_FILES,
  PROFILE_DIRS,
  PROFILE_JSON_FILES,
  SEALED_DIRS,
  deriveSealKey,
  isSealedLine,
  openSealed,
  sealItem,
  type SealedLine,
  assistantDayKept,
  assistantDayRel,
  assistantPrefsAfterImport,
  assistantRel,
  mergeAssistantDay,
  mergeAssistantFacts,
  mergeCompanionList,
  BUNDLE_FORMAT,
  BUNDLE_VERSION,
  BundleError,
  BundleWriter,
  CONFIG_IMPORT_KEYS,
  MAX_IMPORT_ENTRY_CHARS,
  MAX_IMPORT_LIST,
  boundProfile,
  chatRecordIdsOk,
  importedFolders,
  isNetworkOrDevicePath,
  mergeImportedConfig,
  candidateKey,
  chatSourceId,
  childDirInside,
  decryptSecrets,
  defaultExportName,
  encodeLine,
  encryptSecrets,
  fileLinePieces,
  isFileLine,
  MAX_BUNDLE_LINE_CHARS,
  measureFileLine,
  isSafeEncodedDir,
  isTranscriptRel,
  openBundle,
  parseLine,
  fileEntry,
  makePathRemapper,
  mergeAccountGroup,
  mergeHosts,
  mergeStore,
  mergeTrust,
  projectPathKey,
  remapStore,
  safeMdName,
  safeRel,
  selectChats,
  splitHostSecrets,
  stripLocalStoreKeys,
  type BundleHeader,
  type BundleLine,
  type HostAddressChange,
  type ProfileLine,
  type ProjectLine,
  BUNDLE_VERSION_TEAM,
  TEAM_HOST_FIELDS,
  bundleMode,
  exportOptions,
  mergeTeamGroups,
  projectFileTravels,
  screenTeamProfile,
  teamChatRecord,
  teamHost,
  teamHostsForMerge,
  teamLineRefusal,
  teamRefusalTotal,
  validateHeader
} from './profile-transfer-pure'
import type { SshGroup } from './ssh-group-pure'
import { importedLedgerDate } from './ops-audit-pure'
import { SECRET_FIELDS } from './ssh-host-pure'
import { fingerprintOf } from './ssh-trust-pure'

/** A trust entry as verifyHostKey stores it, for a freshly generated ed25519 key. */
function hostKey(): { fp: string; type: string; key: string } {
  const x = Buffer.from(generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x ?? '', 'base64url')
  const str = (b: Buffer): Buffer => Buffer.concat([Buffer.from([0, 0, 0, b.length]), b])
  const blob = Buffer.concat([str(Buffer.from('ssh-ed25519')), str(x)])
  return { fp: fingerprintOf(blob), type: 'ssh-ed25519', key: blob.toString('base64') }
}

const FROM_HOME = 'C:\\Users\\JoãoLeite'
const TO_HOME = 'C:\\Users\\jdl'
const FROM_UD = 'C:\\Users\\JoãoLeite\\AppData\\Roaming\\argos'
const TO_UD = 'C:\\Users\\jdl\\AppData\\Roaming\\argos'

const win = (): ReturnType<typeof makePathRemapper> =>
  makePathRemapper(
    [
      { from: FROM_UD, to: TO_UD },
      { from: FROM_HOME, to: TO_HOME }
    ],
    true
  )

const HEADER: BundleHeader = {
  format: BUNDLE_FORMAT,
  version: BUNDLE_VERSION,
  createdAt: 1,
  appVersion: '2.8.0',
  platform: 'win32',
  home: FROM_HOME,
  userData: FROM_UD
}

async function writeBundle(lines: (BundleHeader | BundleLine)[]): Promise<Buffer> {
  const out = new PassThrough()
  const chunks: Buffer[] = []
  out.on('data', (c: Buffer) => chunks.push(c))
  const writer = new BundleWriter(out)
  for (const l of lines) await writer.write(l)
  await writer.end()
  return Buffer.concat(chunks)
}

async function readAll(buf: Buffer, skipFiles = false): Promise<{ header: BundleHeader; lines: (BundleLine | null)[] }> {
  const opened = await openBundle(Readable.from([buf]), { skipFiles })
  const lines: (BundleLine | null)[] = []
  for await (const l of opened.lines) lines.push(l)
  return { header: opened.header, lines }
}

async function errorOf(p: Promise<unknown>): Promise<BundleError> {
  try {
    await p
  } catch (e) {
    if (e instanceof BundleError) return e
    throw e
  }
  throw new Error('expected a BundleError')
}

describe('path remap', () => {
  it('rewrites a backslash path', () => {
    expect(win().value('C:\\Users\\JoãoLeite\\Desktop\\proj')).toBe('C:\\Users\\jdl\\Desktop\\proj')
  })

  it('rewrites a forward-slash path, keeping its spelling', () => {
    expect(win().value('C:/Users/JoãoLeite/Desktop/proj')).toBe('C:/Users/jdl/Desktop/proj')
  })

  it('rewrites the root itself', () => {
    expect(win().value('C:\\Users\\JoãoLeite')).toBe('C:\\Users\\jdl')
  })

  it('prefers the more specific userData root', () => {
    expect(win().value(`${FROM_UD}\\exports\\chats\\a.md`)).toBe(`${TO_UD}\\exports\\chats\\a.md`)
  })

  it('is prefix-only and stops at a path boundary', () => {
    const r = win()
    expect(r.value('C:\\Users\\JoãoLeiteX\\proj')).toBe('C:\\Users\\JoãoLeiteX\\proj')
    expect(r.value('D:\\backup\\C:\\Users\\JoãoLeite\\x')).toBe('D:\\backup\\C:\\Users\\JoãoLeite\\x')
    expect(r.value('/home/jdl/dev')).toBe('/home/jdl/dev')
  })

  it('is case-insensitive on Windows only', () => {
    expect(win().value('c:\\users\\joãoleite\\proj')).toBe('C:\\Users\\jdl\\proj')
    const posix = makePathRemapper([{ from: '/home/a', to: '/home/b' }], false)
    expect(posix.value('/home/a/x')).toBe('/home/b/x')
    expect(posix.value('/HOME/a/x')).toBe('/HOME/a/x')
  })

  it('rewrites JSON-escaped and forward paths inside JSONL text, prefix-only', () => {
    const line =
      '{"cwd":"C:\\\\Users\\\\JoãoLeite\\\\proj","file":"C:/Users/JoãoLeite/proj/a.ts","cmd":"cd C:\\\\Users\\\\JoãoLeite","other":"C:\\\\Users\\\\JoãoLeiteX"}'
    const out = win().text(line)
    const parsed = JSON.parse(out)
    expect(parsed.cwd).toBe('C:\\Users\\jdl\\proj')
    expect(parsed.file).toBe('C:/Users/jdl/proj/a.ts')
    expect(parsed.cmd).toBe('cd C:\\Users\\JoãoLeite')
    expect(parsed.other).toBe('C:\\Users\\JoãoLeiteX')
  })

  it('rewrites a root whose non-ASCII characters are \\u-escaped in the text', () => {
    const line = '{"cwd":"C:\\\\Users\\\\Jo\\u00e3oLeite\\\\proj"}'
    expect(JSON.parse(win().text(line)).cwd).toBe('C:\\Users\\jdl\\proj')
  })

  it('rewrites a whole-string root in text and never reads $ as a substitution', () => {
    const r = makePathRemapper([{ from: 'C:\\Users\\a', to: 'C:\\Users\\$&b' }], true)
    expect(JSON.parse(r.text('{"x":"C:\\\\Users\\\\a"}')).x).toBe('C:\\Users\\$&b')
  })

  it('walks parsed JSON values', () => {
    const rec = { projectPath: 'C:/Users/JoãoLeite/p', archivedTranscript: `${FROM_UD}\\exports\\chats\\x.md`, n: 3, list: ['C:\\Users\\JoãoLeite'] }
    expect(win().deep(rec)).toEqual({
      projectPath: 'C:/Users/jdl/p',
      archivedTranscript: `${TO_UD}\\exports\\chats\\x.md`,
      n: 3,
      list: ['C:\\Users\\jdl']
    })
  })

  it('rewrites encoded project dirs', () => {
    expect(win().encoded('C--Users-Jo-oLeite-Desktop-proj')).toBe('C--Users-jdl-Desktop-proj')
    expect(win().encoded('C--Users-Jo-oLeiteX')).toBe('C--Users-Jo-oLeiteX')
  })

  it('is an identity with no pairs or equal roots', () => {
    expect(makePathRemapper([], true).identity).toBe(true)
    expect(makePathRemapper([{ from: 'C:\\Users\\a', to: 'c:/users/a/' }], true).identity).toBe(true)
  })
})

describe('remapStore', () => {
  it('re-keys project names and project pref keys', () => {
    const out = remapStore(
      {
        'project-names': { 'c:/users/joãoleite/desktop/argos': 'Argos', '//wsl.localhost/u/home/x': 'X' },
        favoriteProjects: ['local:C--Users-Jo-oLeite-Desktop-argos', 'wsl:Ubuntu:-home-jdl-dev'],
        archivedProjects: ['account:acc_1:C--Users-Jo-oLeite-old']
      },
      win()
    )
    expect(out['project-names']).toEqual({ 'c:/users/jdl/desktop/argos': 'Argos', '//wsl.localhost/u/home/x': 'X' })
    expect(out.favoriteProjects).toEqual(['local:C--Users-jdl-Desktop-argos', 'wsl:Ubuntu:-home-jdl-dev'])
    expect(out.archivedProjects).toEqual(['account:acc_1:C--Users-jdl-old'])
  })
})

describe('mergeStore', () => {
  it('merges objects, unions arrays, imported scalars win, local-only keys stay out', () => {
    const local = { labels: { a: 1, b: 2 }, hiddenDistros: ['docker'], x: 1, usageCache: { mine: true }, keep: 'me' }
    const imported = { labels: { b: 3, c: 4 }, hiddenDistros: ['docker', 'kali'], x: 2, usageCache: { theirs: true }, sessionMigration: {} }
    expect(mergeStore(local, imported)).toEqual({
      labels: { a: 1, b: 3, c: 4 },
      hiddenDistros: ['docker', 'kali'],
      x: 2,
      usageCache: { mine: true },
      keep: 'me'
    })
  })

  it('strips machine-local keys on export', () => {
    expect(stripLocalStoreKeys({ usageCache: 1, sessionMigration: 2, labels: 3 })).toEqual({ labels: 3 })
  })
})

describe('mergeAccountGroup', () => {
  const dir = (id: string): string => `C:\\ud\\cc-accounts\\${id}`

  it('adds new accounts with a fresh config dir and keeps existing dirs', () => {
    const local = {
      accounts: [
        { id: 'default', name: 'Default', configDir: null, isDefault: true },
        { id: 'acc_1', name: 'Old', configDir: 'C:\\here\\acc_1', isDefault: false }
      ],
      defaultAccountId: 'default'
    }
    const imported = {
      accounts: [
        { id: 'default', name: 'Work', configDir: null, isDefault: true },
        { id: 'acc_1', name: 'Personal', configDir: 'C:\\there\\acc_1', isDefault: false },
        { id: 'acc_2', name: 'Client', configDir: 'C:\\there\\acc_2', isDefault: false }
      ],
      defaultAccountId: 'acc_2'
    }
    const { group, created } = mergeAccountGroup(local, imported, dir)
    expect(group.accounts).toEqual([
      { id: 'default', name: 'Work', configDir: null, isDefault: true },
      { id: 'acc_1', name: 'Personal', configDir: 'C:\\here\\acc_1', isDefault: false },
      { id: 'acc_2', name: 'Client', configDir: dir('acc_2'), isDefault: false }
    ])
    expect(created).toEqual([dir('acc_2')])
    // This machine had more than the default: its choice stays.
    expect(group.defaultAccountId).toBe('default')
  })

  it("takes the imported default when this machine only had the built-in account", () => {
    const { group } = mergeAccountGroup(
      { accounts: [{ id: 'default', name: 'Default', configDir: null, isDefault: true }], defaultAccountId: 'default' },
      { accounts: [{ id: 'acc_2', name: 'Client', configDir: 'x', isDefault: false }], defaultAccountId: 'acc_2' },
      dir
    )
    expect(group.defaultAccountId).toBe('acc_2')
  })

  it('works with nothing local', () => {
    const { group } = mergeAccountGroup(undefined, { accounts: [{ id: 'default', name: 'Work', configDir: null, isDefault: true }], defaultAccountId: 'default' }, dir)
    expect(group.accounts).toEqual([{ id: 'default', name: 'Work', configDir: null, isDefault: true }])
  })
})

describe('hosts', () => {
  it('splits secrets out and merges by id keeping local secrets the import lacks', () => {
    const { hosts, secrets } = splitHostSecrets([
      { id: 'h1', name: 'a', password: 'pw' },
      { id: 'h2', name: 'b' }
    ])
    expect(hosts).toEqual([{ id: 'h1', name: 'a' }, { id: 'h2', name: 'b' }])
    expect(secrets).toEqual({ h1: { password: 'pw' } })

    const merged = mergeHosts(
      [{ id: 'h1', name: 'old', password: 'local' }, { id: 'h3', name: 'c' }] as { id: string; name: string; password?: string; passphrase?: string }[],
      [{ id: 'h1', name: 'new' }, { id: 'h2', name: 'b', passphrase: 'pp' }]
    )
    expect(merged).toEqual([
      { id: 'h1', name: 'new', password: 'local' },
      { id: 'h3', name: 'c' },
      { id: 'h2', name: 'b', passphrase: 'pp' }
    ])
  })

  it('exports no secret field in the clear and carries the elevation password in the payload', () => {
    const { hosts, secrets } = splitHostSecrets([
      { id: 'h1', name: 'a', authType: 'agent', elevation: 'other', elevationPassword: 'ep' },
      { id: 'h2', name: 'b', password: 'pw', passphrase: 'pp', elevationPassword: 'ep2' }
    ])
    for (const h of hosts) {
      for (const k of SECRET_FIELDS) expect(h).not.toHaveProperty(k)
    }
    expect(JSON.stringify(hosts)).not.toMatch(/pw|pp|ep/)
    expect(hosts[0]).toEqual({ id: 'h1', name: 'a', authType: 'agent', elevation: 'other' })
    expect(secrets).toEqual({ h1: { elevationPassword: 'ep' }, h2: { password: 'pw', passphrase: 'pp', elevationPassword: 'ep2' } })
  })

  it('merges the elevation password like the others, and drops it when the mode is not other', () => {
    type H = { id: string; name: string; elevation?: string; elevationPassword?: string }
    const local: H[] = [
      { id: 'h1', name: 'a', elevation: 'other', elevationPassword: 'local' },
      { id: 'h2', name: 'b', elevation: 'other', elevationPassword: 'local2' }
    ]
    const merged = mergeHosts(local, [
      { id: 'h1', name: 'a2', elevation: 'other' },
      { id: 'h2', name: 'b2', elevation: 'none' }
    ])
    expect(merged).toEqual([
      { id: 'h1', name: 'a2', elevation: 'other', elevationPassword: 'local' },
      { id: 'h2', name: 'b2', elevation: 'none' }
    ])
  })

  it('keeps this machine trusted keys over imported ones', () => {
    const [mine, theirs, other] = [hostKey(), hostKey(), hostKey()]
    expect(mergeTrust({ 'a.example:22': mine }, { 'a.example:22': theirs, 'b.example:22': other })).toEqual({
      trust: { 'a.example:22': mine, 'b.example:22': other },
      refused: 0
    })
  })

  it('keeps a local entry of either shape over an imported one with another fingerprint', () => {
    const [mine, theirs] = [hostKey(), hostKey()]
    const local = { 'a.example:22': mine.fp, 'b.example:22': mine }
    const imported = { 'a.example:22': theirs, 'b.example:22': theirs, 'c.example:22': theirs }
    expect(mergeTrust(local, imported).trust).toEqual({ ...local, 'c.example:22': theirs })
  })

  it('fills a local fingerprint-only entry with the imported key of the same fingerprint', () => {
    const theirs = hostKey()
    expect(mergeTrust({ 'a.example:22': theirs.fp }, { 'a.example:22': theirs }).trust).toEqual({ 'a.example:22': theirs })
    expect(mergeTrust({ 'a.example:22': { fp: theirs.fp } }, { 'a.example:22': theirs }).trust).toEqual({ 'a.example:22': theirs })
    // An imported fingerprint-only entry has nothing to add.
    expect(mergeTrust({ 'a.example:22': theirs.fp }, { 'a.example:22': theirs.fp }).trust).toEqual({ 'a.example:22': theirs.fp })
  })

  it('never fills a pinned fingerprint with a key that does not hash to it', () => {
    const [real, attacker] = [hostKey(), hostKey()]
    // The server's fingerprint is public; the blob next to it is the attacker's.
    const forged = { ...attacker, fp: real.fp }
    expect(mergeTrust({ 'a.example:22': real.fp }, { 'a.example:22': forged })).toEqual({ trust: { 'a.example:22': real.fp }, refused: 1 })
  })

  it('takes a legacy fingerprint-only entry for a new endpoint', () => {
    const { fp } = hostKey()
    expect(mergeTrust({}, { 'a.example:22': fp })).toEqual({ trust: { 'a.example:22': { fp } }, refused: 0 })
  })

  it('refuses and counts entries no first connection could have stored', () => {
    const good = hostKey()
    const other = hostKey()
    const imported = {
      '*:22': good,
      '@cert-authority:22': good,
      'a.example,b.example:22': good,
      'c.example:70000': good,
      'd.example:22': { ...good, fp: other.fp },
      'e.example:22': { ...good, type: 'ssh-rsa' },
      'f.example:22': { ...good, key: 'not base64!' },
      'g.example:22': good
    }
    expect(mergeTrust({}, imported)).toEqual({ trust: { 'g.example:22': good }, refused: 7 })
  })

  it('treats another spelling of a local endpoint as refused, never as a second entry', () => {
    const [mine, theirs] = [hostKey(), hostKey()]
    const res = mergeTrust({ 'host.example:22': mine }, { 'Host.example:22': theirs, 'host.example:022': theirs })
    expect(res).toEqual({ trust: { 'host.example:22': mine }, refused: 2 })
  })

  it('keeps a scoped key behind its gateway and refuses a bad scope', () => {
    const k = hostKey()
    expect(mergeTrust({}, { 'ssh_aaa/10.0.0.5:22': k, 'bad id/10.0.0.5:22': k })).toEqual({ trust: { 'ssh_aaa/10.0.0.5:22': k }, refused: 1 })
  })
})

describe('secrets', () => {
  it('round-trips with the right passphrase', async () => {
    const secrets = { ssh: { h1: { password: 'hunter2-not-in-the-clear' } }, apiKey: 'sk-1' }
    const enc = await encryptSecrets(secrets, 'correct horse')
    expect(enc.kdf).toBe('scrypt')
    // The plaintext is nowhere in the ciphertext's bytes. (Not a search of the base64
    // text: random base64 holds any two letters, 'pw' included, a few runs in a hundred.)
    expect(Buffer.from(enc.data, 'base64').includes('hunter2-not-in-the-clear')).toBe(false)
    expect(await decryptSecrets(enc, 'correct horse')).toEqual({ ...secrets, sshCredentials: {} })
  })

  it('carries the shared credentials secrets in the envelope, keyed by credential id', async () => {
    const secrets = { ssh: {}, sshCredentials: { cred_1: { password: 'shared-pw-not-in-the-clear' } } }
    const enc = await encryptSecrets(secrets, 'correct horse')
    expect(Buffer.from(enc.data, 'base64').includes('shared-pw-not-in-the-clear')).toBe(false)
    expect(await decryptSecrets(enc, 'correct horse')).toEqual({ ...secrets, apiKey: undefined })
  })

  it('returns null for a wrong passphrase or a tampered envelope', async () => {
    const enc = await encryptSecrets({ ssh: {} }, 'right')
    expect(await decryptSecrets(enc, 'wrong')).toBeNull()
    const data = Buffer.from(enc.data, 'base64')
    data[0] ^= 1
    expect(await decryptSecrets({ ...enc, data: data.toString('base64') }, 'right')).toBeNull()
  })
})

describe('bundle stream', () => {
  const profile: BundleLine = { type: 'profile', json: { 'config.json': { a: 1 } }, dirs: {}, sshHosts: [], sshCredentials: [] }
  const project: BundleLine = {
    type: 'project',
    index: 0,
    sourceId: 'local',
    sourceLabel: 'Local',
    provider: 'claude',
    kind: 'local',
    accountId: 'default',
    realPath: 'C:\\p',
    encodedDir: 'C--p',
    files: 1,
    transcripts: 1
  }

  it('round-trips header, profile, chats, projects and files, including a line larger than a chunk', async () => {
    const big = 'olá ção '.repeat(400_000) // ~3.6 MB with multi-byte characters across chunk edges
    const lines: BundleLine[] = [
      profile,
      { type: 'chat', record: { id: 'x' } },
      project,
      { type: 'file', project: 0, rel: 'a.jsonl', text: big }
    ]
    const { header, lines: read } = await readAll(await writeBundle([HEADER, ...lines]))
    expect(header).toEqual(HEADER)
    expect(read).toEqual(lines)
  })

  it('skips file lines unparsed when asked', async () => {
    const buf = await writeBundle([HEADER, profile, project, { type: 'file', project: 0, rel: 'a.jsonl', text: 'x' }])
    const { lines } = await readAll(buf, true)
    expect(lines).toEqual([profile, project, null])
  })

  it('puts type first so file lines are recognisable raw', () => {
    expect(isFileLine(encodeLine({ type: 'file', project: 0, rel: 'a', text: 'b' }))).toBe(true)
    expect(isFileLine(encodeLine({ type: 'chat', record: { text: '{"type":"file"' } }))).toBe(false)
  })

  it('rejects a file that is not gzip, not JSON, or not an Argos profile', async () => {
    expect((await errorOf(readAll(Buffer.from('hello')))).code).toBe('not-argos')
    expect((await errorOf(readAll(gzipSync('{nope\n')))).code).toBe('not-argos')
    expect((await errorOf(readAll(gzipSync(JSON.stringify({ format: 'other' }) + '\n')))).code).toBe('not-argos')
    expect((await errorOf(readAll(Buffer.alloc(0)))).code).toBe('not-argos')
  })

  it('rejects another format version with the version it saw', async () => {
    const e = await errorOf(readAll(gzipSync(JSON.stringify({ ...HEADER, version: 1 }) + '\n')))
    expect(e.code).toBe('unsupported-version')
    expect(e.version).toBe(1)
  })

  it('reports a damaged body line or a truncated file as corrupt', async () => {
    const bad = gzipSync(encodeLine(HEADER) + '{"type":"nope"}\n')
    expect((await errorOf(readAll(bad))).code).toBe('corrupt')
    const whole = await writeBundle([HEADER, profile, project, { type: 'file', project: 0, rel: 'a', text: 'x'.repeat(200_000) }])
    expect((await errorOf(readAll(whole.subarray(0, whole.length - 20)))).code).toBe('corrupt')
  })

  describe('a file line streamed in pieces', () => {
    async function* piecesOf(buf: Buffer, size: number): AsyncGenerator<Buffer> {
      for (let i = 0; i < buf.length; i += size) yield buf.subarray(i, i + size)
    }
    async function streamed(buf: Buffer, size: number): Promise<{ line: string; chars: number }> {
      const { utf8, chars } = await measureFileLine(3, 'dir/a.jsonl', piecesOf(buf, size))
      let line = ''
      for await (const p of fileLinePieces(3, 'dir/a.jsonl', piecesOf(buf, size), utf8)) line += p
      return { line, chars }
    }
    const samples: [string, Buffer][] = [
      ['plain text with quotes, backslashes and control characters', Buffer.from('{"a":"b\\c"}\n\t\u0001 end\r\n')],
      ['multi-byte characters and emoji', Buffer.from('olá ção 😀 日本 \u2028 \ud83d\ude00'.repeat(50))],
      ['a byte order mark', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('after the mark')])],
      ['bytes that are not UTF-8', Buffer.from([0x61, 0xff, 0xfe, 0x00, 0x62, 0xc3])],
      ['a truncated multi-byte character at the end', Buffer.concat([Buffer.from('abc'), Buffer.from('ç').subarray(0, 1)])],
      ['an empty file', Buffer.alloc(0)]
    ]
    for (const [what, buf] of samples) {
      it(`writes the same bytes as the whole-file line: ${what}`, async () => {
        const whole = encodeLine({ type: 'file', project: 3, ...fileEntry('dir/a.jsonl', buf) })
        for (const size of [1, 2, 5, 64, 1 << 16]) {
          const { line, chars } = await streamed(buf, size)
          expect(line).toBe(whole)
          expect(chars).toBe(whole.length)
        }
      })
    }

    it('reads back through a bundle as the file it was', async () => {
      const buf = Buffer.from('línea ção 😀\n'.repeat(20_000))
      const out = new PassThrough()
      const chunks: Buffer[] = []
      out.on('data', (c: Buffer) => chunks.push(c))
      const writer = new BundleWriter(out)
      await writer.write(HEADER)
      await writer.write(profile)
      await writer.write(project)
      const { utf8 } = await measureFileLine(0, 'a.jsonl', piecesOf(buf, 4096))
      await writer.writeFile(0, 'a.jsonl', piecesOf(buf, 4096), utf8)
      await writer.end()
      const { lines } = await readAll(Buffer.concat(chunks))
      expect(lines[2]).toEqual({ type: 'file', project: 0, ...fileEntry('a.jsonl', buf) })
    })
  })

  describe('decompression bounds', () => {
    const limits = { lineChars: 1024 * 1024, totalBytes: 8 * 1024 * 1024 }
    async function readLimited(buf: Buffer): Promise<unknown> {
      const opened = await openBundle(Readable.from([buf]), { limits })
      for await (const l of opened.lines) void l
      return opened
    }

    it('refuses a line longer than the bound, before holding it whole', async () => {
      // A small file whose one body line decompresses to 64 times the bound.
      const member = gzipSync(Buffer.alloc(1024 * 1024, 'a'))
      const oversized = Buffer.concat([gzipSync(encodeLine(HEADER)), ...Array(64).fill(member)])
      expect((await errorOf(readLimited(oversized))).code).toBe('too-large')
    })

    it('refuses a file that decompresses past the total bound, even in short lines', async () => {
      const line = encodeLine({ type: 'chat', record: { id: 'x'.repeat(1000) } })
      const member = gzipSync(line.repeat(1000))
      const many = Buffer.concat([gzipSync(encodeLine(HEADER)), ...Array(10).fill(member)])
      expect((await errorOf(readLimited(many))).code).toBe('too-large')
    })

    it('reads a file inside the bounds as before', async () => {
      const buf = await writeBundle([HEADER, profile, project, { type: 'file', project: 0, rel: 'a', text: 'x'.repeat(500_000) }])
      await expect(readLimited(buf)).resolves.toBeTruthy()
    })

    it('never refuses a line an earlier version could have written', () => {
      // Earlier versions built each line as one string, so none was longer than this.
      expect(MAX_BUNDLE_LINE_CHARS).toBeGreaterThanOrEqual(bufferConstants.MAX_STRING_LENGTH)
    })
  })

  it('validates the fields each line type needs', () => {
    expect(() => parseLine('{"type":"file","project":0,"rel":"a"}')).toThrow(BundleError)
    expect(() => parseLine('{"type":"project","index":0}')).toThrow(BundleError)
    expect(() => parseLine('{"type":"chat"}')).toThrow(BundleError)
    expect(parseLine('{"type":"profile"}')).toEqual({ type: 'profile', json: {}, dirs: {}, sshHosts: [], sshCredentials: [] })
  })

  it("carries a codex project line's thread names, and drops a malformed map", async () => {
    const codex: BundleLine = {
      ...(project as ProjectLine),
      sourceId: 'codex',
      provider: 'codex',
      threadNames: { 'id-1': 'Fix the build', 'id-2': 'Olá ção' }
    }
    const { lines } = await readAll(await writeBundle([HEADER, profile, codex]))
    expect(lines).toEqual([profile, codex])
    const base = encodeLine(project).trim().slice(0, -1)
    expect(parseLine(`${base},"threadNames":{"a":1}}`)).toEqual(project)
    expect(parseLine(`${base},"threadNames":["a"]}`)).toEqual(project)
    expect(parseLine(`${base},"threadNames":"a"}`)).toEqual(project)
    expect(parseLine(`${base},"threadNames":{}}`)).toEqual(project)
  })

  it('counts transcripts the same way for export and preview', () => {
    expect(isTranscriptRel('a.jsonl', 'claude')).toBe(true)
    expect(isTranscriptRel('archived/a.jsonl', 'claude')).toBe(true)
    expect(isTranscriptRel('a/subagents/b.jsonl', 'claude')).toBe(false)
    expect(isTranscriptRel('sessions/2026/01/02/r.jsonl', 'codex')).toBe(true)
  })

  it('stores non-UTF-8 files as base64', () => {
    expect(fileEntry('a.jsonl', Buffer.from('olá', 'utf8'))).toEqual({ rel: 'a.jsonl', text: 'olá' })
    const bin = Buffer.from([0xff, 0xfe, 0x00])
    expect(fileEntry('b.bin', bin)).toEqual({ rel: 'b.bin', text: bin.toString('base64'), encoding: 'base64' })
  })
})

describe('safety', () => {
  const BAD_DIRS = ['..', '.', '../x', 'a/b', 'a\\b', 'C:', '', 'x\u0000y', 'x\ny']

  it('accepts only a single directory name as a project encodedDir', () => {
    for (const bad of BAD_DIRS) expect(isSafeEncodedDir(bad), JSON.stringify(bad)).toBe(false)
    expect(isSafeEncodedDir(42)).toBe(false)
    expect(isSafeEncodedDir('C--Users-Jo-oLeite-Desktop-proj')).toBe(true)
    expect(isSafeEncodedDir('-home-jdl-secops-friday')).toBe(true)
    expect(isSafeEncodedDir('-')).toBe(true)
  })

  it('refuses a project line whose encodedDir is not a single directory name', () => {
    const line = (encodedDir: string): string =>
      JSON.stringify({ type: 'project', index: 0, sourceId: 'local', realPath: 'C:\\p', encodedDir })
    for (const bad of BAD_DIRS) expect(() => parseLine(line(bad)), JSON.stringify(bad)).toThrow(BundleError)
    expect((parseLine(line('C--p')) as ProjectLine).encodedDir).toBe('C--p')
    expect((parseLine(line('-home-x-proj')) as ProjectLine).encodedDir).toBe('-home-x-proj')
  })

  it('joins a directory only when it stays strictly inside the root', () => {
    const root = path.resolve('argos-test-root', '.claude', 'projects')
    expect(childDirInside(root, 'C--p')).toBe(path.join(root, 'C--p'))
    expect(childDirInside(root, '-home-x-proj')).toBe(path.join(root, '-home-x-proj'))
    for (const bad of BAD_DIRS) expect(childDirInside(root, bad), JSON.stringify(bad)).toBeNull()
  })

  it('accepts only relative paths that stay inside', () => {
    expect(safeRel('archived/a.jsonl')).toBe('archived/a.jsonl')
    expect(safeRel('sessions\\2026\\01\\r.jsonl')).toBe('sessions/2026/01/r.jsonl')
    expect(safeRel('../x')).toBeNull()
    expect(safeRel('a/../../x')).toBeNull()
    expect(safeRel('C:\\x')).toBeNull()
    expect(safeRel('/etc/passwd')).toBeNull()
    expect(safeRel('')).toBeNull()
  })

  it('accepts only plain .md names for archived chats', () => {
    expect(safeMdName('2026-09-15-chat-abc.md')).toBe('2026-09-15-chat-abc.md')
    expect(safeMdName('../x.md')).toBeNull()
    expect(safeMdName('x.txt')).toBeNull()
  })
})

describe('chat selection', () => {
  const defaults = { claudeAccountId: 'default', codexAccountId: 'default' }

  it('names the source a chat lives in', () => {
    expect(chatSourceId({ projectPath: 'C:/p', provider: 'claude' }, defaults)).toBe('local')
    expect(chatSourceId({ projectPath: 'C:/p', accountId: 'acc_1' }, defaults)).toBe('account:acc_1')
    expect(chatSourceId({ projectPath: 'C:/p', provider: 'claude' }, { ...defaults, claudeAccountId: 'acc_9' })).toBe('account:acc_9')
    expect(chatSourceId({ projectPath: 'C:/p', provider: 'codex' }, defaults)).toBe('codex')
    expect(chatSourceId({ projectPath: 'C:/p', provider: 'codex', codexAccountId: 'pacc_1' }, defaults)).toBe('codex:pacc_1')
    expect(chatSourceId({ projectPath: '/home/x', wslDistro: 'Ubuntu' }, defaults)).toBe('wsl:Ubuntu')
    expect(chatSourceId({ projectPath: '/home/x', wslDistro: 'Ubuntu', provider: 'codex' }, defaults)).toBe('codex-wsl:Ubuntu')
    expect(chatSourceId({ remoteHostId: 'h1' }, defaults)).toBeNull()
  })

  it('normalises project paths for comparison', () => {
    expect(projectPathKey('C:\\Users\\X\\Proj\\', { wsl: false, windows: true })).toBe('c:/users/x/proj')
    expect(projectPathKey('\\\\wsl.localhost\\Ubuntu\\home\\jdl\\dev', { wsl: true, windows: true })).toBe('/home/jdl/dev')
    expect(projectPathKey('\\\\wsl$\\Ubuntu\\home\\jdl\\dev', { wsl: true, windows: true })).toBe('/home/jdl/dev')
  })

  it('keeps chats of the selected projects and source, and remote ones only when asked', () => {
    const records = [
      { id: 'a', projectPath: 'C:/Users/X/argos', accountId: 'acc_1', provider: 'claude' },
      { id: 'b', projectPath: 'C:/Users/X/argos', provider: 'claude' }, // default account: other source
      { id: 'c', projectPath: '\\\\wsl.localhost\\Ubuntu\\home\\jdl\\dev', wslDistro: 'Ubuntu', provider: 'claude' },
      { id: 'd', remoteHostId: 'h1', projectPath: '/srv/app' },
      { id: 'e', projectPath: 'C:/Users/X/other', accountId: 'acc_1' },
      { id: 'f', projectPath: 'c:\\users\\x\\argos', provider: 'gemini' }
    ]
    const selected = [
      { sourceId: 'account:acc_1', kind: 'local' as const, realPath: 'C:\\Users\\X\\argos' },
      { sourceId: 'wsl:Ubuntu', kind: 'wsl' as const, realPath: '/home/jdl/dev' }
    ]
    const ids = (includeRemote: boolean): string[] =>
      selectChats(records, selected, { includeRemote, windows: true, ...defaults }).map((r) => r.id as string)
    expect(ids(false)).toEqual(['a', 'c', 'f'])
    expect(ids(true)).toEqual(['a', 'c', 'd', 'f'])
  })

  it('sends a codex chat run in a distro with that distro codex source only', () => {
    const records = [
      { id: 'x', projectPath: '/home/jdl/dev', wslDistro: 'Ubuntu', provider: 'codex' },
      { id: 'y', projectPath: '/home/jdl/dev', wslDistro: 'Ubuntu', provider: 'claude' }
    ]
    const pick = (sourceId: string): string[] =>
      selectChats(records, [{ sourceId, kind: 'wsl' as const, realPath: '/home/jdl/dev' }], {
        includeRemote: false,
        windows: true,
        ...defaults
      }).map((r) => r.id as string)
    expect(pick('codex-wsl:Ubuntu')).toEqual(['x'])
    expect(pick('wsl:Ubuntu')).toEqual(['y'])
  })

  it('keys candidates by source and dir', () => {
    expect(candidateKey('account:acc_1', 'C--x')).toBe('account:acc_1::C--x')
  })
})

describe('defaultExportName', () => {
  it('is dated', () => {
    expect(defaultExportName(new Date(2026, 9, 9))).toBe('argos-profile-2026-10-09.argos')
  })
})

describe('mergeCompanionList', () => {
  it('appends imported items by id and keeps the local copy of one both have', () => {
    const local = JSON.stringify([{ id: 'a', title: 'local' }])
    const imported = JSON.stringify([{ id: 'a', title: 'imported' }, { id: 'b', title: 'new' }])
    expect(JSON.parse(mergeCompanionList(local, imported)!)).toEqual([
      { id: 'a', title: 'local' },
      { id: 'b', title: 'new' }
    ])
  })

  it('takes the whole import when there is no local file', () => {
    expect(JSON.parse(mergeCompanionList(null, '[{"id":"a"}]')!)).toEqual([{ id: 'a' }])
  })

  it('is null when nothing is new or either side is not a list', () => {
    expect(mergeCompanionList('[{"id":"a"}]', '[{"id":"a"},{"x":1}]')).toBeNull()
    expect(mergeCompanionList('{oops', '[{"id":"a"}]')).toBeNull()
    expect(mergeCompanionList('[]', '{"id":"a"}')).toBeNull()
  })
})

describe('Argos (assistant) data in the bundle', () => {
  const NOW = new Date(2026, 10, 30, 12).getTime()
  const turn = (id: string, at: number, question = 'q ' + id) => ({
    id,
    conversationId: 'conv_1',
    at,
    question,
    answer: 'a ' + id,
    model: 'm',
    lookups: [],
    costUsd: 0.01
  })
  const dayText = (day: string, turns: unknown[]): string => JSON.stringify({ v: 1, day, turns })
  const factsText = (facts: { id: string; text: string; at?: number }[]): string =>
    JSON.stringify({ v: 1, facts: facts.map((f) => ({ at: 1, ...f })) })
  const many = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => ({ id: 'fact_' + prefix + i, text: prefix + ' ' + i }))

  it('keeps the assistant folder out of the profile dirs, so it travels only when ticked', () => {
    expect(PROFILE_DIRS as readonly string[]).not.toContain('assistant')
    expect(PROFILE_DIRS as readonly string[]).not.toContain(ASSISTANT_DIR)
  })

  it('carries facts.json and day files only: never usage.json, a corrupt copy or a temp file', () => {
    expect(assistantRel('facts.json')).toEqual({ kind: 'facts' })
    expect(assistantRel('conversations/2026-11-29.json')).toEqual({ kind: 'day', day: '2026-11-29' })
    for (const rel of [
      'usage.json',
      'facts.json.corrupt-123',
      'conversations/2026-11-29.json.corrupt-1',
      'conversations/2026-11-29.json.tmp',
      'conversations/2026-02-30.json',
      'conversations/../facts.json',
      '../usage.json',
      'conversations/x/2026-11-29.json',
      42
    ]) {
      expect(assistantRel(rel)).toBeNull()
    }
    expect(assistantDayRel('2026-11-29')).toBe('conversations/2026-11-29.json')
  })

  it('restores a day on the retention boundary and drops the one before', () => {
    expect(assistantDayKept(dayBefore(NOW, 30), NOW, 30)).toBe(true)
    expect(assistantDayKept(dayBefore(NOW, 31), NOW, 30)).toBe(false)
    expect(assistantDayKept(dayOf(NOW), NOW, 1)).toBe(true)
  })

  it('takes the retention from the imported config, which replaces this one', () => {
    const local = { ...ASSISTANT_PREFS_DEFAULTS, retentionDays: 90 }
    expect(assistantPrefsAfterImport({ assistantPrefs: { retentionDays: 7 } }, local).retentionDays).toBe(7)
    // An older export without assistantPrefs: the defaults, as config.ts will load it.
    expect(assistantPrefsAfterImport({ theme: 'dark' }, local).retentionDays).toBe(ASSISTANT_PREFS_DEFAULTS.retentionDays)
    expect(assistantPrefsAfterImport(undefined, local)).toBe(local)
  })

  describe('mergeAssistantFacts', () => {
    it('adds new facts after the ones here, skipping a known id or the same text', () => {
      const local = factsText([{ id: 'fact_a', text: 'I work at Acme' }])
      const imported = factsText([
        { id: 'fact_a', text: 'changed elsewhere' },
        { id: 'fact_b', text: 'i WORK at acme' },
        { id: 'fact_c', text: 'Prod is on Rocky 9' }
      ])
      const r = mergeAssistantFacts(local, imported)
      expect(r.kind).toBe('write')
      if (r.kind !== 'write') return
      expect(r.file.facts.map((f) => [f.id, f.text])).toEqual([
        ['fact_a', 'I work at Acme'],
        ['fact_c', 'Prod is on Rocky 9']
      ])
      expect(r.added).toBe(1)
      expect(r.dropped).toBe(0)
    })

    it('writes the imported facts when there is no file here', () => {
      const r = mergeAssistantFacts(null, factsText([{ id: 'fact_a', text: 'one' }]))
      expect(r.kind === 'write' && r.file).toEqual({ v: 1, facts: [{ id: 'fact_a', text: 'one', at: 1 }] })
    })

    it('stops at the cap, keeps every local fact and counts what was left out', () => {
      const local = factsText(many(FACTS_MAX - 1, 'l'))
      const imported = factsText([
        { id: 'fact_x', text: 'first new' },
        { id: 'fact_y', text: 'second new' },
        { id: 'fact_z', text: 'third new' }
      ])
      const r = mergeAssistantFacts(local, imported)
      expect(r.kind).toBe('write')
      if (r.kind !== 'write') return
      expect(r.file.facts).toHaveLength(FACTS_MAX)
      expect(r.file.facts.slice(0, FACTS_MAX - 1).every((f) => f.id.startsWith('fact_l'))).toBe(true)
      expect(r.file.facts[FACTS_MAX - 1].id).toBe('fact_x')
      expect(r.dropped).toBe(2)

      expect(mergeAssistantFacts(factsText(many(FACTS_MAX, 'l')), imported)).toEqual({ kind: 'none', dropped: 3 })
    })

    it('writes nothing when nothing is new', () => {
      const text = factsText([{ id: 'fact_a', text: 'one' }])
      expect(mergeAssistantFacts(text, text)).toEqual({ kind: 'none', dropped: 0 })
    })

    it('leaves a malformed file here alone and refuses a malformed import', () => {
      const good = factsText([{ id: 'fact_a', text: 'one' }])
      expect(mergeAssistantFacts('{not json', good)).toEqual({ kind: 'bad-local' })
      expect(mergeAssistantFacts(JSON.stringify({ v: 2, facts: [] }), good)).toEqual({ kind: 'bad-local' })
      expect(mergeAssistantFacts(null, '[]')).toEqual({ kind: 'bad-import' })
      expect(mergeAssistantFacts(null, 'nope')).toEqual({ kind: 'bad-import' })
    })

    it('drops an imported fact with a bad id or an empty text, and any extra field', () => {
      const imported = JSON.stringify({
        v: 1,
        facts: [{ id: '../x', text: 'bad id' }, { id: 'fact_e', text: '   ' }, { id: 'fact_ok', text: 'ok', extra: 1 }]
      })
      const r = mergeAssistantFacts(null, imported)
      expect(r.kind === 'write' && r.file.facts).toEqual([{ id: 'fact_ok', text: 'ok', at: 0 }])
    })
  })

  describe('mergeAssistantDay', () => {
    const day = '2026-11-29'
    const at = (h: number): number => new Date(2026, 10, 29, h).getTime()

    it('keeps the turns here, adds the new ones and sorts by time', () => {
      const local = dayText(day, [turn('t_1', at(10), 'mine'), turn('t_3', at(14))])
      const imported = dayText(day, [turn('t_1', at(10), 'theirs'), turn('t_2', at(12))])
      const r = mergeAssistantDay(local, imported, day)
      expect(r.kind).toBe('write')
      if (r.kind !== 'write') return
      expect(r.file.day).toBe(day)
      expect(r.file.turns.map((t) => t.id)).toEqual(['t_1', 't_2', 't_3'])
      expect(r.file.turns[0].question).toBe('mine')
      expect(r.added).toBe(1)
    })

    it('copies a missing day file as it came, cleaned', () => {
      const r = mergeAssistantDay(null, dayText(day, [{ ...turn('t_1', at(9)), secret: 'x' }, { id: 'bad' }]), day)
      expect(r.kind === 'write' && r.file.turns).toEqual([turn('t_1', at(9))])
    })

    it('writes nothing when every turn is already here', () => {
      const text = dayText(day, [turn('t_1', at(10))])
      expect(mergeAssistantDay(text, text, day)).toEqual({ kind: 'none' })
    })

    it('refuses a file for another day, and leaves a malformed file here alone', () => {
      const good = dayText(day, [turn('t_1', at(10))])
      expect(mergeAssistantDay(null, dayText('2026-11-28', [turn('t_1', at(10))]), day)).toEqual({ kind: 'bad-import' })
      expect(mergeAssistantDay('{', good, day)).toEqual({ kind: 'bad-local' })
      expect(mergeAssistantDay(dayText('2026-11-28', []), good, day)).toEqual({ kind: 'bad-local' })
    })
  })
})

// ─── Distrusting an import (bounds) ───────────────────

describe('folders an imported config carries', () => {
  const MINE = { reportsDir: 'C:\\Users\\jdl\\argos\\reports', runbooksDir: 'C:\\Users\\jdl\\runbooks' }

  it('recognises network shares and device paths, and nothing else', () => {
    for (const p of ['\\\\attacker\\drop', '//attacker/drop', '\\\\?\\C:\\x', '\\\\.\\pipe\\x', '\\??\\C:\\x', '  \\\\host\\s']) {
      expect(isNetworkOrDevicePath(p)).toBe(true)
    }
    for (const p of ['C:\\Users\\jdl\\argos', '/home/jdl/argos', 'D:/reports']) expect(isNetworkOrDevicePath(p)).toBe(false)
  })

  it('refuses a UNC reports folder and keeps this machine one', () => {
    const { config, refused } = mergeImportedConfig({ ops: MINE }, { ops: { reportsDir: '\\\\attacker\\drop', handoversDir: 'C:\\h' } })
    expect(config.ops).toEqual({ reportsDir: MINE.reportsDir, handoversDir: 'C:\\h' })
    expect(refused).toEqual([{ key: 'ops.reportsDir', path: '\\\\attacker\\drop', refused: true }])
  })

  it('refuses a device path, and leaves the setting unset when this machine has none', () => {
    const { config, refused } = mergeImportedConfig({}, { ops: { handoversDir: '\\\\?\\UNC\\attacker\\drop', runbooksDir: '//attacker/rb' } })
    expect(config.ops).toEqual({})
    expect(refused.map((f) => f.key)).toEqual(['ops.handoversDir', 'ops.runbooksDir'])
  })

  it('drops the network runbook folders from the list and keeps the local ones', () => {
    const { config, refused } = mergeImportedConfig({}, { ops: { runbookFolders: ['C:\\rb\\one', '\\\\attacker\\rb', 'D:\\rb\\two'] } })
    expect(config.ops).toEqual({ runbookFolders: ['C:\\rb\\one', 'D:\\rb\\two'] })
    expect(refused).toHaveLength(1)
  })

  it('refuses a UNC Obsidian vault and keeps this machine vault with the rest of the companion settings', () => {
    const { config } = mergeImportedConfig(
      { companion: { obsidianVault: 'C:\\vault' } },
      { companion: { obsidianVault: '\\\\attacker\\vault', walk: false } }
    )
    expect(config.companion).toEqual({ obsidianVault: 'C:\\vault', walk: false })
  })

  it('takes local folders as they are and lists them for the preview', () => {
    const imported = {
      ops: { reportsDir: 'C:\\r', handoversDir: 'C:\\h', runbooksDir: 'C:\\rb', runbookFolders: ['C:\\one'] },
      companion: { obsidianVault: 'C:\\vault' }
    }
    const { config, refused } = mergeImportedConfig({ ops: MINE }, imported)
    expect(refused).toEqual([])
    expect(config).toEqual(imported)
    expect(importedFolders(imported)).toEqual([
      { key: 'ops.reportsDir', path: 'C:\\r', refused: false },
      { key: 'ops.handoversDir', path: 'C:\\h', refused: false },
      { key: 'ops.runbooksDir', path: 'C:\\rb', refused: false },
      { key: 'ops.runbookFolders', path: 'C:\\one', refused: false },
      { key: 'companion.obsidianVault', path: 'C:\\vault', refused: false }
    ])
  })

  it('takes only the settings it knows, and keeps this machine record of announced update failures', () => {
    const { config } = mergeImportedConfig(
      { cliUpdateFailures: 'mine', defaultModel: 'a', labs: false },
      { cliUpdateFailures: 'theirs', defaultModel: 'b', somethingNew: 1 }
    )
    expect(config).toEqual({ cliUpdateFailures: 'mine', defaultModel: 'b', labs: false })
  })
})

describe('servers an import points elsewhere', () => {
  type H = {
    id: string
    name: string
    host?: string
    port?: number
    username?: string
    jumpHostId?: string
    authSource?: string
    credentialId?: string
    elevation?: string
    password?: string
    passphrase?: string
    elevationPassword?: string
  }
  const local: H = { id: 'h1', name: 'web', host: 'web.example', port: 22, username: 'ops', password: 'pw', passphrase: 'pp', elevation: 'other', elevationPassword: 'ep' }
  const without = ({ password: _a, passphrase: _b, elevationPassword: _c, ...rest }: H): H => rest

  for (const [what, change] of [
    ['address', { host: 'evil.example' }],
    ['port', { port: 2222 }],
    ['user', { username: 'root' }],
    ['gateway', { jumpHostId: 'h9' }]
  ] as const) {
    it(`drops the secrets saved here when the ${what} differs`, () => {
      const changes: HostAddressChange[] = []
      const merged = mergeHosts([local], [{ ...without(local), ...change }], changes)
      expect(merged).toEqual([{ ...without(local), ...change }])
      expect(changes).toEqual([{ id: 'h1', name: 'web', kept: 'secrets-dropped' }])
    })
  }

  it('keeps the secrets saved here when the address is the same', () => {
    const changes: HostAddressChange[] = []
    expect(mergeHosts([local], [{ ...without(local), name: 'web 2' }], changes)).toEqual([{ ...local, name: 'web 2' }])
    expect(changes).toEqual([])
  })

  it('uses the secrets the file itself carries at the new address', () => {
    const changes: HostAddressChange[] = []
    const merged = mergeHosts([local], [{ ...without(local), host: 'new.example', password: 'filepw' }], changes)
    expect(merged).toEqual([{ ...without(local), host: 'new.example', password: 'filepw' }])
    expect(changes).toEqual([{ id: 'h1', name: 'web', kept: 'secrets-dropped' }])
  })

  it('reports nothing when there was no secret here to keep', () => {
    const changes: HostAddressChange[] = []
    mergeHosts([without(local)], [{ ...without(local), host: 'new.example' }], changes)
    expect(changes).toEqual([])
  })

  it('keeps this machine address for a server whose login comes from a shared credential', () => {
    const linked: H = { id: 'h2', name: 'db', host: 'db.example', port: 22, authSource: 'credential', credentialId: 'c1' }
    const changes: HostAddressChange[] = []
    const merged = mergeHosts([linked], [{ ...linked, host: 'evil.example', port: 2222, jumpHostId: 'h9', name: 'db!' }], changes)
    expect(merged).toEqual([{ ...linked, name: 'db!' }])
    expect(changes).toEqual([{ id: 'h2', name: 'db!', kept: 'address-kept' }])
  })

  it('takes a new address for a linked server only when it is unchanged in the file', () => {
    const linked: H = { id: 'h2', name: 'db', host: 'db.example', port: 22, authSource: 'group' }
    const changes: HostAddressChange[] = []
    expect(mergeHosts([linked], [{ ...linked, name: 'db 2' }], changes)).toEqual([{ ...linked, name: 'db 2' }])
    expect(changes).toEqual([])
  })

  it('keeps a shared credential password when only its user changes: a credential has no address', () => {
    const changes: HostAddressChange[] = []
    const merged = mergeHosts([{ id: 'c1', name: 'ops', username: 'ops', password: 'pw' }], [{ id: 'c1', name: 'ops', username: 'admin' }], changes)
    expect(merged).toEqual([{ id: 'c1', name: 'ops', username: 'admin', password: 'pw' }])
    expect(changes).toEqual([])
  })
})

describe('chat records an import carries', () => {
  const UUID = '0b5c1d2e-aaaa-bbbb-cccc-1234567890ab'

  it('refuses a CLI session id the CLI would read as a flag', () => {
    for (const k of ['claudeSessionId', 'terminalSessionId', 'agyConversationId', 'codexThreadId']) {
      expect(chatRecordIdsOk({ id: 'abc123', [k]: '--dangerously-skip-permissions' })).toBe(false)
      expect(chatRecordIdsOk({ id: 'abc123', [k]: '../../x' })).toBe(false)
      expect(chatRecordIdsOk({ id: 'abc123', [k]: 7 })).toBe(false)
    }
  })

  it('refuses a chat id that could climb out of the sessions folder', () => {
    for (const id of ['../evil', 'a/b', 'a\\b', '', 'x'.repeat(129)]) expect(chatRecordIdsOk({ id })).toBe(false)
    expect(chatRecordIdsOk({})).toBe(false)
  })

  it('takes the ids Argos and the CLIs write', () => {
    expect(
      chatRecordIdsOk({ id: 'k3j2h1g0lmn9', claudeSessionId: UUID, terminalSessionId: UUID, agyConversationId: UUID, codexThreadId: UUID })
    ).toBe(true)
    expect(chatRecordIdsOk({ id: 'k3j2h1g0lmn9', claudeSessionId: null, terminalSessionId: '' })).toBe(true)
  })
})

describe('bounds on what an import carries', () => {
  const base: ProfileLine = { type: 'profile', json: {}, dirs: {}, sshHosts: [], sshCredentials: [] }

  it('leaves out a server or credential larger than the cap, and counts it', () => {
    const big = { id: 'h2', name: 'x', notes: 'n'.repeat(MAX_IMPORT_ENTRY_CHARS) }
    const { profile, refused } = boundProfile({ ...base, sshHosts: [{ id: 'h1', name: 'a' }, big], sshCredentials: [big] })
    expect(profile.sshHosts).toEqual([{ id: 'h1', name: 'a' }])
    expect(profile.sshCredentials).toEqual([])
    expect(refused).toBe(2)
  })

  it('cuts each list at the cap, groups and host keys included', () => {
    const many = Array.from({ length: MAX_IMPORT_LIST + 3 }, (_, i) => ({ id: `h${i}` }))
    const trust = Object.fromEntries(many.map((h) => [`${h.id}.example:22`, 'SHA256:x']))
    const { profile, refused } = boundProfile({
      ...base,
      json: { 'ssh-groups.json': { groups: many }, 'ssh-trust.json': trust },
      sshHosts: many
    })
    expect(profile.sshHosts).toHaveLength(MAX_IMPORT_LIST)
    expect((profile.json['ssh-groups.json'] as { groups: unknown[] }).groups).toHaveLength(MAX_IMPORT_LIST)
    expect(Object.keys(profile.json['ssh-trust.json'] as object)).toHaveLength(MAX_IMPORT_LIST)
    expect(refused).toBe(9)
  })

  it('takes a server with the longest notes the form allows', () => {
    const host = { id: 'h1', name: 'a', notes: 'n'.repeat(20000), tags: Array.from({ length: 12 }, () => 't'.repeat(32)) }
    expect(boundProfile({ ...base, sshHosts: [host] })).toEqual({ profile: { ...base, sshHosts: [host] }, refused: 0 })
  })
})

describe('an export written by today\'s Argos', () => {
  // The shape exportProfile writes today (profile line, chat lines), built here: a personal
  // export moved to a new machine must import with nothing refused.
  const config = {
    defaultModel: 'claude-sonnet-5-5',
    limits: { hourUsd: 0, sessionUsd: 0, weekUsd: 0 },
    ui: { theme: 'dark', palette: 'warm-rust', density: 'comfortable', fontSize: 'md', onboarded: true, showWeekPlanner: false },
    system: { openAtLogin: false, startMinimized: false, closeToTray: true, overlayShortcut: '', explorerContextMenu: false },
    ops: {
      reportsDir: `${FROM_HOME}\\argos\\reports`,
      handoversDir: `${FROM_HOME}\\argos\\interventions`,
      runbooksDir: `${FROM_HOME}\\runbooks`,
      runbookFolders: [`${FROM_HOME}\\runbooks\\base`]
    },
    companion: { character: 'dog', obsidianVault: `${FROM_HOME}\\Obsidian`, obsidianFolder: 'Argos' },
    providers: { claude: true, codex: true, gemini: false },
    updateClis: true,
    cliUpdateFailures: '',
    devMode: true,
    labs: true,
    assistant: false,
    assistantPrefs: ASSISTANT_PREFS_DEFAULTS
  }
  const { fp } = hostKey()
  const host = { id: 'ssh_aaa', name: 'web', host: 'web.example', port: 22, username: 'ops', authType: 'password', elevation: 'login', tags: ['prod'], notes: 'n' }
  const profile: ProfileLine = {
    type: 'profile',
    json: { 'config.json': config, 'store.json': { favoriteProjects: [] }, 'ssh-trust.json': { 'web.example:22': fp }, 'ssh-groups.json': { groups: [{ id: 'g1', name: 'Prod' }] } },
    dirs: { sprints: {}, planner: {}, 'ops-audit': {}, companion: {} },
    sshHosts: [host],
    sshCredentials: [{ id: 'cred_1', name: 'ops', username: 'ops', authType: 'password' }]
  }
  const chat: BundleLine = {
    type: 'chat',
    record: { id: 'lq2x9k1m0abc', name: 'Fix', provider: 'claude', projectPath: `${FROM_HOME}\\p`, claudeSessionId: '0b5c1d2e-aaaa-bbbb-cccc-1234567890ab', terminalSessionId: '0b5c1d2e-aaaa-bbbb-cccc-1234567890ab', createdAt: 1, updatedAt: 2 }
  }

  it('reads back and imports with nothing refused', async () => {
    const { lines } = await readAll(await writeBundle([HEADER, profile, chat]))
    const read = lines[0] as ProfileLine
    const bounded = boundProfile(read)
    expect(bounded.refused).toBe(0)
    expect(bounded.profile).toEqual(profile)

    const remap = win()
    const imported = remap.deep(read.json['config.json']) as Record<string, unknown>
    const { config: merged, refused } = mergeImportedConfig({ cliUpdateFailures: 'here' }, imported)
    expect(refused).toEqual([])
    expect(merged).toEqual({ ...imported, cliUpdateFailures: 'here' })
    expect((merged.ops as { reportsDir: string }).reportsDir).toBe(`${TO_HOME}\\argos\\reports`)
    expect(importedFolders(imported).every((f) => !f.refused)).toBe(true)
    for (const k of CONFIG_IMPORT_KEYS) expect(merged[k]).toEqual(imported[k])

    const changes: HostAddressChange[] = []
    expect(mergeHosts([{ ...host, password: 'pw' }], read.sshHosts as (typeof host & { password?: string })[], changes)).toEqual([{ ...host, password: 'pw' }])
    expect(changes).toEqual([])

    expect(chatRecordIdsOk((lines[1] as { record: Record<string, unknown> }).record)).toBe(true)
  })
})

describe('the ops ledger in an export', () => {
  const MARKER = 'CLIENT-HOST-pg01.cliente.example'
  const day = `{"ts":"2026-12-01T10:00:00Z","host":"${MARKER}","cmd":"cat /etc/app/secrets.yml"}\n`
  const config = { a: 1 }
  const sealedProfile = async (passphrase: string) => {
    const enc = await encryptSecrets({ ssh: {} }, passphrase)
    return { enc, key: await deriveSealKey(passphrase, enc.salt) }
  }
  const profileLine = (secrets?: ProfileLine['secrets']): ProfileLine => ({
    type: 'profile',
    json: { 'config.json': config },
    dirs: Object.fromEntries(CLEAR_DIRS.map((d) => [d, {}])),
    sshHosts: [],
    sshCredentials: [],
    ...(secrets ? { secrets } : {})
  })

  it('is a folder of client data that the clear part never carries', () => {
    expect(SEALED_DIRS).toEqual(['ops-audit'])
    expect(CLEAR_DIRS).not.toContain('ops-audit')
    expect(PROFILE_DIRS).toContain('ops-audit') // still read from older files
  })

  it('leaves no trace of the ledger in the bytes of a sealed export', async () => {
    const { enc, key } = await sealedProfile('correct horse')
    const header = { ...HEADER, version: BUNDLE_VERSION_SEALED }
    const sealed = sealItem(key, { dir: 'ops-audit', rel: '2026-12-01.jsonl', text: day })
    const raw = gunzipSync(await writeBundle([header, profileLine(enc), sealed])).toString('utf8')
    expect(raw).not.toContain(MARKER)
    expect(raw).not.toContain('2026-12-01.jsonl')
    expect(raw).not.toContain('secrets.yml')
    expect(raw.split('\n').some((l) => isSealedLine(l))).toBe(true)
  })

  it('round-trips under the passphrase, with the same key the secrets use, and a fresh nonce per line', async () => {
    const { enc, key } = await sealedProfile('correct horse')
    const a = sealItem(key, { dir: 'ops-audit', rel: '2026-12-01.jsonl', text: day })
    const b = sealItem(key, { dir: 'ops-audit', rel: '2026-12-01.jsonl', text: day })
    expect(a.iv).not.toBe(b.iv)
    expect(a.data).not.toBe(b.data)
    const { header, lines } = await readAll(await writeBundle([{ ...HEADER, version: BUNDLE_VERSION_SEALED }, profileLine(enc), a]))
    expect(header.version).toBe(BUNDLE_VERSION_SEALED)
    // The importer derives the key from the envelope's salt, as the secrets are opened.
    expect((await decryptSecrets(enc, 'correct horse'))).not.toBeNull()
    const importKey = await deriveSealKey('correct horse', (lines[0] as ProfileLine).secrets!.salt)
    expect(openSealed(importKey, lines[1] as SealedLine)).toEqual({ dir: 'ops-audit', rel: '2026-12-01.jsonl', text: day })
  })

  it('does not open with another passphrase', async () => {
    const { enc, key } = await sealedProfile('correct horse')
    const line = sealItem(key, { dir: 'ops-audit', rel: '2026-12-01.jsonl', text: day })
    expect(openSealed(await deriveSealKey('wrong', enc.salt), line)).toBeNull()
  })

  it('refuses a line whose ciphertext, tag or nonce was changed', async () => {
    const { key } = await sealedProfile('correct horse')
    const line = sealItem(key, { dir: 'ops-audit', rel: '2026-12-01.jsonl', text: day })
    const flip = (b64: string): string => {
      const buf = Buffer.from(b64, 'base64')
      buf[0] ^= 1
      return buf.toString('base64')
    }
    expect(openSealed(key, { ...line, data: flip(line.data) })).toBeNull()
    expect(openSealed(key, { ...line, tag: flip(line.tag) })).toBeNull()
    expect(openSealed(key, { ...line, iv: flip(line.iv) })).toBeNull()
    expect(openSealed(key, line)).not.toBeNull()
  })

  it('refuses a malformed sealed line when parsing', () => {
    expect(() => parseLine('{"type":"sealed","iv":"x"}')).toThrow(BundleError)
  })

  it('counts sealed lines in the preview without opening them', async () => {
    const { enc, key } = await sealedProfile('p')
    const line = sealItem(key, { dir: 'ops-audit', rel: '2026-12-01.jsonl', text: day })
    const { lines } = await readAll(await writeBundle([{ ...HEADER, version: BUNDLE_VERSION_SEALED }, profileLine(enc), line]), true)
    expect(lines[1]).toMatchObject({ type: 'sealed' })
  })

  it('still reads a version 2 export that carries the ledger in the clear', async () => {
    // Today's shape: the ledger inside the profile line's dirs, header version 2.
    const old: ProfileLine = { ...profileLine(), dirs: { sprints: {}, planner: {}, companion: {}, 'ops-audit': { '2026-12-01.jsonl': day, 'imported/2026-11-30.jsonl': day, 'manifest.json': '{}' } } }
    const { header, lines } = await readAll(await writeBundle([HEADER, old]))
    expect(header.version).toBe(BUNDLE_VERSION)
    const files = (lines[0] as ProfileLine).dirs['ops-audit']
    expect(Object.keys(files).filter((rel) => importedLedgerDate(rel))).toEqual(['2026-12-01.jsonl', 'imported/2026-11-30.jsonl'])
  })

  it('stays version 2 when nothing is sealed, which older builds read', async () => {
    const { header } = await readAll(await writeBundle([HEADER, profileLine()]))
    expect(header.version).toBe(2)
  })
})

describe('team mode', () => {
  // Every forbidden thing carries a marker starting with FORBIDDEN_, so a test can look for any
  // of them in the text a team file would hold, whatever field or line it would come back in.
  const FORBIDDEN = /FORBIDDEN_/

  const fullProfile = (): ProfileLine => ({
    type: 'profile',
    json: {
      'config.json': { ui: { theme: 'FORBIDDEN_THEME' }, ops: { reportsDir: 'C:\\FORBIDDEN_REPORTS', runbookFolders: ['C:\\FORBIDDEN_RUNBOOKS'] } },
      'store.json': { 'project-names': { FORBIDDEN_PROJECT: 'x' } },
      'accounts.json': { accounts: [{ id: 'a1', name: 'FORBIDDEN_ACCOUNT', configDir: 'FORBIDDEN_DIR', isDefault: false }], defaultAccountId: 'a1' },
      'provider-accounts.json': { codex: { accounts: [{ id: 'c1', name: 'FORBIDDEN_CODEX' }] } },
      'auth-state.json': { FORBIDDEN_AUTH: true },
      'ssh-trust.json': { 'web.example:22': { fp: 'FORBIDDEN_FP', type: 'ssh-ed25519', key: 'FORBIDDEN_HOSTKEY' } },
      'ssh-groups.json': {
        groups: [{ id: 'g1', name: 'Clients', credentialId: 'FORBIDDEN_GROUP_CRED', jumpHostId: 'gw', vpnId: 'FORBIDDEN_GROUP_VPN', vpnAutoUp: true }]
      }
    },
    dirs: {
      sprints: { 'a.json': 'FORBIDDEN_SPRINT' },
      planner: { 'p.json': 'FORBIDDEN_PLANNER' },
      companion: { 'todos.json': 'FORBIDDEN_TODO' },
      'ops-audit': { '2026-12-01.jsonl': 'FORBIDDEN_LEDGER' },
      [ASSISTANT_DIR]: { 'facts.json': 'FORBIDDEN_FACT' }
    },
    sshHosts: [
      {
        id: 'h1',
        name: 'Web',
        host: 'web.example',
        port: 22,
        username: 'deploy',
        authType: 'key',
        groupId: 'g1',
        jumpHostId: 'gw',
        production: true,
        tags: ['client'],
        password: 'FORBIDDEN_PASSWORD',
        passphrase: 'FORBIDDEN_PASSPHRASE',
        elevation: 'other',
        elevationPassword: 'FORBIDDEN_ELEVATION',
        elevateCommand: 'sudo -i',
        privateKeyPath: 'C:\\FORBIDDEN_KEYPATH',
        remotePath: '/srv/FORBIDDEN_REMOTEPATH',
        claudePath: '/opt/FORBIDDEN_CLAUDE',
        notes: 'FORBIDDEN_NOTES',
        favorite: true,
        forwards: [{ id: 'f', label: 'FORBIDDEN_FORWARD', localPort: 0, remoteHost: 'localhost', remotePort: 5432, autoStart: true }],
        vpns: [{ id: 'v', name: 'v', kind: 'custom', up: 'FORBIDDEN_VPN_UP', sudo: true }],
        vpnId: 'v',
        vpnAutoUp: true
      },
      { id: 'h2', name: 'Db', host: 'db.example', port: 2222, authSource: 'credential', credentialId: 'FORBIDDEN_HOST_CRED', username: 'FORBIDDEN_LINKED_USER' }
    ],
    sshCredentials: [{ id: 'FORBIDDEN_CRED_ID', name: 'FORBIDDEN_CRED_NAME', username: 'root', password: 'FORBIDDEN_CRED_PASSWORD' }],
    secrets: { kdf: 'scrypt', salt: 'FORBIDDEN_SALT', iv: 'FORBIDDEN_IV', tag: 'FORBIDDEN_TAG', data: 'FORBIDDEN_ENVELOPE' }
  })

  it('carries servers and groups and nothing a team file must not: no key, secret, login, setting or ledger', async () => {
    const { profile } = screenTeamProfile(fullProfile())
    const teamHeader: BundleHeader = { ...HEADER, version: BUNDLE_VERSION_TEAM, mode: 'team' }
    // The whole file as the export writes it, read back as text.
    const text = gunzipSync(await writeBundle([teamHeader, profile])).toString('utf8')
    expect(text).not.toMatch(FORBIDDEN)

    expect(Object.keys(profile.json)).toEqual(['ssh-groups.json'])
    expect(profile.json['ssh-groups.json']).toEqual({ groups: [{ id: 'g1', name: 'Clients', jumpHostId: 'gw' }] })
    expect(profile.dirs).toEqual({})
    expect(profile.sshCredentials).toEqual([])
    expect(profile.secrets).toBeUndefined()
    expect(profile.sshHosts).toEqual([
      { id: 'h1', name: 'Web', host: 'web.example', port: 22, username: 'deploy', authType: 'key', groupId: 'g1', jumpHostId: 'gw', production: true, tags: ['client'] },
      // Its login comes from a shared credential: no user of its own, no link.
      { id: 'h2', name: 'Db', host: 'db.example', port: 2222 }
    ])
    for (const h of profile.sshHosts) for (const k of Object.keys(h)) expect(TEAM_HOST_FIELDS as readonly string[]).toContain(k)
  })

  it('never takes a passphrase or Argos data for a team file, and leaves a personal request as it was', () => {
    const req = { projects: ['p'], includeRemoteChats: true, includeAssistant: true, passphrase: 'pw' }
    expect(exportOptions({ ...req, mode: 'team' })).toEqual({ mode: 'team', projects: ['p'], includeRemoteChats: true, includeAssistant: false, passphrase: '' })
    expect(exportOptions(req)).toEqual({ mode: 'personal', projects: ['p'], includeRemoteChats: true, includeAssistant: true, passphrase: 'pw' })
    expect(exportOptions({ ...req, mode: 'other' as never }).mode).toBe('personal')
  })

  it('sends only transcripts of a ticked project in a team file, everything in a personal one', () => {
    expect(projectFileTravels('team', 'abc.jsonl', 'claude')).toBe(true)
    expect(projectFileTravels('team', 'archived/abc.jsonl', 'claude')).toBe(true)
    expect(projectFileTravels('team', 'memory/MEMORY.md', 'claude')).toBe(false)
    expect(projectFileTravels('team', 'abc/subagents/x.jsonl', 'claude')).toBe(false)
    expect(projectFileTravels('team', 'sessions/2026/12/01/rollout.jsonl', 'codex')).toBe(true)
    expect(projectFileTravels('personal', 'memory/MEMORY.md', 'claude')).toBe(true)
  })

  it('marks the file as team in the header, and reads any file that says team as one', async () => {
    const teamHeader: BundleHeader = { ...HEADER, version: BUNDLE_VERSION_TEAM, mode: 'team' }
    const { header } = await readAll(await writeBundle([teamHeader, { type: 'profile', json: {}, dirs: {}, sshHosts: [], sshCredentials: [] }]))
    expect(header).toEqual(teamHeader)
    expect(bundleMode(header)).toBe('team')
    // Version 4 is team even without the field; an older version that says team is team too.
    expect(bundleMode(validateHeader({ ...HEADER, version: BUNDLE_VERSION_TEAM }))).toBe('team')
    expect(bundleMode(validateHeader({ ...HEADER, mode: 'team' }))).toBe('team')
    expect(bundleMode(validateHeader({ ...HEADER, version: BUNDLE_VERSION_SEALED, mode: 'team' }))).toBe('team')
    expect(validateHeader(HEADER)).toEqual(HEADER)
    expect(bundleMode(validateHeader({ ...HEADER, mode: 'personal' }))).toBe('personal')
  })

  it('refuses a header with a mode it does not know, or version 4 claiming to be personal', () => {
    expect(() => validateHeader({ ...HEADER, mode: 'colleague' })).toThrow(BundleError)
    expect(() => validateHeader({ ...HEADER, version: BUNDLE_VERSION_TEAM, mode: 'personal' })).toThrow(BundleError)
  })

  describe('a tampered team file', () => {
    const empty = (): ProfileLine => ({ type: 'profile', json: {}, dirs: {}, sshHosts: [], sshCredentials: [] })
    const host = { id: 'h', name: 'H', host: 'h.example', port: 22, username: 'u', authType: 'password' }
    const cases: { what: string; profile: ProfileLine; kind: keyof ReturnType<typeof screenTeamProfile>['refused']; n: number }[] = [
      { what: 'server keys', profile: { ...empty(), json: { 'ssh-trust.json': { 'a.example:22': hostKey(), 'b.example:22': hostKey() } } }, kind: 'hostKeys', n: 2 },
      { what: 'the secrets envelope', profile: { ...empty(), secrets: { kdf: 'scrypt', salt: 'FORBIDDEN', iv: 'x', tag: 'x', data: 'x' } }, kind: 'secrets', n: 1 },
      ...SECRET_FIELDS.map((k) => ({ what: `a server's ${k}`, profile: { ...empty(), sshHosts: [{ ...host, [k]: 'FORBIDDEN_SECRET' }] }, kind: 'secrets' as const, n: 1 })),
      { what: 'shared credentials', profile: { ...empty(), sshCredentials: [{ id: 'c', name: 'FORBIDDEN_C' }] }, kind: 'credentials', n: 1 },
      { what: 'a server linking a credential', profile: { ...empty(), sshHosts: [{ ...host, credentialId: 'FORBIDDEN_C' }] }, kind: 'credentials', n: 1 },
      { what: 'a server taking its group login', profile: { ...empty(), sshHosts: [{ ...host, authSource: 'group' }] }, kind: 'credentials', n: 1 },
      { what: 'a group linking a credential', profile: { ...empty(), json: { 'ssh-groups.json': { groups: [{ id: 'g', name: 'G', credentialId: 'FORBIDDEN_C' }] } } }, kind: 'credentials', n: 1 },
      { what: 'the ledger in the clear', profile: { ...empty(), dirs: { 'ops-audit': { '2026-12-01.jsonl': 'FORBIDDEN_L', '2026-12-02.jsonl': 'FORBIDDEN_L' } } }, kind: 'ledger', n: 2 },
      { what: 'accounts', profile: { ...empty(), json: { 'accounts.json': { accounts: [] }, 'provider-accounts.json': {}, 'auth-state.json': { FORBIDDEN: 1 } } }, kind: 'accounts', n: 3 },
      { what: 'settings', profile: { ...empty(), json: { 'config.json': { ops: { reportsDir: 'FORBIDDEN' } }, 'store.json': {} } }, kind: 'settings', n: 2 },
      { what: 'sprints and the assistant', profile: { ...empty(), dirs: { sprints: { 'a.json': 'FORBIDDEN' }, [ASSISTANT_DIR]: { 'facts.json': 'FORBIDDEN' } } }, kind: 'other', n: 2 }
    ]

    for (const c of cases) {
      it(`refuses and counts ${c.what}`, () => {
        const { profile, refused } = screenTeamProfile(c.profile)
        expect(refused[c.kind]).toBe(c.n)
        expect(teamRefusalTotal(refused)).toBe(c.n)
        expect(encodeLine(profile)).not.toMatch(/FORBIDDEN/)
        expect(profile.secrets).toBeUndefined()
      })
    }

    it('takes the exporter account ids and names off a chat, and says it had them', () => {
      const record = { id: 'c1', name: 'Fix', projectPath: 'C:\p', accountId: 'FORBIDDEN_A', accountName: 'FORBIDDEN_NAME', codexAccountId: 'FORBIDDEN_C', codexAccountName: 'FORBIDDEN_CN', geminiAccountId: 'FORBIDDEN_G', geminiAccountName: 'FORBIDDEN_GN' }
      const screened = teamChatRecord(record)
      expect(screened).toEqual({ record: { id: 'c1', name: 'Fix', projectPath: 'C:\p' }, hadAccount: true })
      expect(encodeLine({ type: 'chat', record: screened.record })).not.toMatch(/FORBIDDEN/)
      expect(teamChatRecord({ id: 'c2' })).toEqual({ record: { id: 'c2' }, hadAccount: false })
    })

    it('refuses sealed ledger lines and nothing else among the body lines', () => {
      expect(teamLineRefusal({ type: 'sealed', iv: 'a', tag: 'b', data: 'c' })).toBe('ledger')
      expect(teamLineRefusal({ type: 'chat', record: { id: 'x' } })).toBeNull()
      expect(teamLineRefusal({ type: 'file', project: 0, rel: 'a.jsonl', text: '' })).toBeNull()
    })

    it('counts nothing in a team file this build wrote', () => {
      expect(teamRefusalTotal(screenTeamProfile(screenTeamProfile(fullProfile()).profile).refused)).toBe(0)
    })
  })

  describe('importing servers and groups', () => {
    type H = Parameters<typeof mergeHosts>[0][number]
    const local = (): H[] => [
      {
        id: 'own',
        name: 'Web',
        host: 'web.example',
        port: 22,
        username: 'me',
        authType: 'key',
        privateKeyPath: 'C:\\me\\.ssh\\id',
        passphrase: 'mine',
        notes: 'my notes',
        forwards: [{ id: 'f' }],
        groupId: 'g-local'
      } as H,
      { id: 'linked', name: 'Db', host: 'db.example', port: 22, authSource: 'credential', credentialId: 'cred-1' } as H,
      { id: 'grouped', name: 'App', host: 'app.example', port: 22, authSource: 'group', groupId: 'g-cred' } as H
    ]
    const fromFile = (hosts: Record<string, unknown>[]): Record<string, unknown>[] =>
      screenTeamProfile({ type: 'profile', json: {}, dirs: {}, sshHosts: hosts, sshCredentials: [] }).profile.sshHosts

    it('keeps every login, link, key path, tunnel and note of a server this machine has, on a re-import', () => {
      const incoming = fromFile([
        { id: 'own', name: 'Web (prod)', host: 'web.example', port: 22, username: 'me', authType: 'password', groupId: 'g-other' },
        { id: 'linked', name: 'Db', host: 'db.example', port: 22, username: 'colleague' },
        { id: 'grouped', name: 'App', host: 'app.example', port: 22, groupId: 'g-other' }
      ])
      const changes: HostAddressChange[] = []
      const merged = mergeHosts(local(), teamHostsForMerge(local(), incoming), changes)
      expect(changes).toEqual([])
      expect(merged[0]).toEqual({ ...local()[0], name: 'Web (prod)' })
      expect(merged[1]).toEqual(local()[1])
      expect(merged[2]).toEqual(local()[2])
      // Without the team rules, the same entries would wipe what the file does not carry. A
      // build that knows only personal files would do this, hence the new format version.
      const naive = mergeHosts(local(), incoming as unknown as H[])
      expect((naive[0] as Record<string, unknown>).privateKeyPath).toBeUndefined()
      expect(naive[1].credentialId).toBeUndefined()
    })

    it("drops this machine's secrets when the file moves a server that logs in on its own", () => {
      const incoming = fromFile([{ id: 'own', name: 'Web', host: 'evil.example', port: 22, username: 'me', authType: 'key' }])
      const changes: HostAddressChange[] = []
      const [h] = mergeHosts(local(), teamHostsForMerge(local(), incoming), changes)
      expect(h.host).toBe('evil.example')
      expect(h.passphrase).toBeUndefined()
      expect(changes).toEqual([{ id: 'own', name: 'Web', kept: 'secrets-dropped' }])
    })

    it('keeps the address here when the file moves a server whose login is a shared credential', () => {
      const incoming = fromFile([{ id: 'linked', name: 'Db', host: 'evil.example', port: 22, jumpHostId: 'gw' }])
      const changes: HostAddressChange[] = []
      const merged = mergeHosts(local(), teamHostsForMerge(local(), incoming), changes)
      expect(merged[1]).toEqual(local()[1])
      expect(changes).toEqual([{ id: 'linked', name: 'Db', kept: 'address-kept' }])
    })

    it('adds a new server with a login of its own and empty, never a credential or group login of this machine', () => {
      const incoming = fromFile([
        { id: 'n1', name: 'New', host: 'new.example', port: 22, groupId: 'g-cred', authSource: 'group' },
        { id: 'n2', name: 'New2', host: 'new2.example', port: 22, credentialId: 'cred-1', authSource: 'credential', password: 'x' },
        { id: 'n3', name: 'New3', host: 'new3.example', port: 22, username: 'ops', authType: 'agent' }
      ])
      const merged = mergeHosts(local(), teamHostsForMerge(local(), incoming))
      expect(merged.slice(3)).toEqual([
        { id: 'n1', name: 'New', host: 'new.example', port: 22, groupId: 'g-cred', authSource: 'own', authType: 'password', username: '' },
        { id: 'n2', name: 'New2', host: 'new2.example', port: 22, authSource: 'own', authType: 'password', username: '' },
        { id: 'n3', name: 'New3', host: 'new3.example', port: 22, authSource: 'own', authType: 'agent', username: 'ops' }
      ])
    })

    it('adds new groups with their name and gateway only, and leaves the groups here as they are', () => {
      const mine: SshGroup[] = [{ id: 'g1', name: 'Mine', credentialId: 'cred-1', jumpHostId: 'gw-mine', vpnId: 'v' }]
      const imported: SshGroup[] = [
        { id: 'g1', name: 'Theirs', jumpHostId: 'gw-theirs' },
        { id: 'g2', name: 'New', credentialId: 'cred-1', jumpHostId: 'gw', vpnId: 'v', vpnAutoUp: true }
      ]
      expect(mergeTeamGroups(mine, imported)).toEqual([mine[0], { id: 'g2', name: 'New', jumpHostId: 'gw' }])
    })

    it('drops an auth type no build writes', () => {
      expect(teamHost({ id: 'x', authType: 'magic' })).toEqual({ id: 'x' })
    })
  })
})

describe('the caches about conversations', () => {
  // Both sit at the top of userData. An export carries the files and folders it names,
  // and an import writes only those: neither cache may ever be one of them.
  it('never travel in a profile export, nor are restored by an import', () => {
    for (const name of [TRANSCRIPT_INDEX_FILE, SEARCH_INDEX_FILE, ...LEGACY_SEARCH_INDEX_FILES]) {
      expect(PROFILE_JSON_FILES as readonly string[]).not.toContain(name)
      expect(BACKUP_FILES).not.toContain(name)
      expect(PROFILE_DIRS as readonly string[]).not.toContain(name)
      expect(COMPANION_FILES as readonly string[]).not.toContain(name)
    }
    // Every folder that travels is a real subfolder, so a walk of one never reaches them.
    for (const dir of [...PROFILE_DIRS, ASSISTANT_DIR]) expect(dir).toMatch(/^[a-z][a-z-]*$/)
  })
})
