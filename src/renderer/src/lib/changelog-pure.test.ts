import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import ts from 'typescript'
import { fileURLToPath } from 'url'
import { sectionsToShow, translationProblems, type ChangelogEntryText, type ChangelogTranslations } from './changelog-pure'
import { CHANGELOG_PT } from '../components/changelog-pt'

const ENTRY: ChangelogEntryText = {
  version: '9.1.0',
  sections: [
    { title: 'Servers', items: ['One', 'Two'] },
    { title: 'Fixes', items: ['Three'] }
  ]
}

const PT: ChangelogTranslations = {
  '9.1.0': {
    Servers: { title: 'Servidores', items: ['Um', 'Dois'] },
    Fixes: { title: 'Correções', items: ['Três'] }
  }
}

describe('sectionsToShow', () => {
  it('shows the translation in pt-PT', () => {
    expect(sectionsToShow(ENTRY, 'pt-PT', PT)).toEqual([
      { key: 'Servers', title: 'Servidores', items: ['Um', 'Dois'] },
      { key: 'Fixes', title: 'Correções', items: ['Três'] }
    ])
  })

  it('shows English in English, even when a translation exists', () => {
    expect(sectionsToShow(ENTRY, 'en', PT)).toEqual([
      { key: 'Servers', title: null, items: ['One', 'Two'] },
      { key: 'Fixes', title: null, items: ['Three'] }
    ])
  })

  it('shows English for a version or a section with no translation', () => {
    expect(sectionsToShow({ ...ENTRY, version: '9.0.0' }, 'pt-PT', PT).every((s) => s.title === null)).toBe(true)
    const partial: ChangelogTranslations = { '9.1.0': { Fixes: PT['9.1.0'].Fixes } }
    expect(sectionsToShow(ENTRY, 'pt-PT', partial)).toEqual([
      { key: 'Servers', title: null, items: ['One', 'Two'] },
      { key: 'Fixes', title: 'Correções', items: ['Três'] }
    ])
  })

  it('falls back to English for a section whose items no longer line up', () => {
    const short: ChangelogTranslations = { '9.1.0': { ...PT['9.1.0'], Servers: { title: 'Servidores', items: ['Um'] } } }
    expect(sectionsToShow(ENTRY, 'pt-PT', short)[0]).toEqual({ key: 'Servers', title: null, items: ['One', 'Two'] })
    const blank: ChangelogTranslations = { '9.1.0': { ...PT['9.1.0'], Fixes: { title: 'Correções', items: [' '] } } }
    expect(sectionsToShow(ENTRY, 'pt-PT', blank)[1]).toEqual({ key: 'Fixes', title: null, items: ['Three'] })
  })
})

describe('translationProblems', () => {
  const OLDER: ChangelogEntryText = { version: '9.0.0', sections: [{ title: 'Fixes', items: ['Old'] }] }

  it('finds nothing when the newest entry is translated in full', () => {
    expect(translationProblems([ENTRY, OLDER], PT)).toEqual([])
  })

  it('needs every section of the newest entry, and only of the newest', () => {
    expect(translationProblems([ENTRY, OLDER], {})).toHaveLength(2)
    expect(translationProblems([ENTRY, OLDER], { '9.1.0': { Servers: PT['9.1.0'].Servers } })).toEqual([
      '9.1.0 "Fixes" has no pt-PT translation'
    ])
  })

  it('catches an English line added without its pt-PT pair', () => {
    const grown: ChangelogEntryText = {
      ...ENTRY,
      sections: [{ title: 'Servers', items: ['One', 'Two', 'New line'] }, ENTRY.sections[1]]
    }
    expect(translationProblems([grown], PT)).toEqual(['9.1.0 "Servers" has 3 items in English and 2 in pt-PT'])
  })

  it('catches a translation for a version or a section title that no longer exists', () => {
    const renamed: ChangelogEntryText = { ...ENTRY, sections: [{ title: 'Remote', items: ['One', 'Two'] }, ENTRY.sections[1]] }
    expect(translationProblems([renamed], PT)).toEqual([
      '9.1.0 "Remote" has no pt-PT translation',
      'pt-PT translation for 9.1.0 "Servers", which has no such section'
    ])
    expect(translationProblems([ENTRY], { ...PT, '8.0.0': {} })).toEqual([
      'pt-PT translation for 8.0.0, which is not in the changelog'
    ])
  })

  it('catches an empty heading or item', () => {
    const empty: ChangelogTranslations = { '9.1.0': { ...PT['9.1.0'], Fixes: { title: '', items: ['Três'] } } }
    expect(translationProblems([ENTRY], empty)).toEqual(['9.1.0 "Fixes" has an empty pt-PT heading or item'])
  })

  it('has nothing to require of a new entry with no sections yet', () => {
    expect(translationProblems([{ version: '9.2.0', sections: [] }, ENTRY], PT)).toEqual([])
  })
})

// The real changelog. ChangelogModal.tsx cannot be imported here (vitest does not compile
// its JSX), so its CHANGELOG array is read from the source with the TypeScript parser.
const MODAL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../components/ChangelogModal.tsx')

function stringOf(node: ts.Node): string {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  throw new Error(`expected a plain string in CHANGELOG, found: ${node.getText()}`)
}

function property(obj: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p) && p.name.getText() === name) return p.initializer
  }
  return undefined
}

function readChangelog(): ChangelogEntryText[] {
  const source = ts.createSourceFile(MODAL, fs.readFileSync(MODAL, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let array: ts.ArrayLiteralExpression | undefined
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.name.getText() === 'CHANGELOG' && node.initializer && ts.isArrayLiteralExpression(node.initializer)) {
      array = node.initializer
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  if (!array) throw new Error('no CHANGELOG array found in ChangelogModal.tsx')
  return array.elements.map((el) => {
    if (!ts.isObjectLiteralExpression(el)) throw new Error('a CHANGELOG entry is not an object literal')
    const sections = property(el, 'sections')
    if (!sections || !ts.isArrayLiteralExpression(sections)) throw new Error('a CHANGELOG entry has no sections array')
    return {
      version: stringOf(property(el, 'version')!),
      sections: sections.elements.map((s) => {
        if (!ts.isObjectLiteralExpression(s)) throw new Error('a CHANGELOG section is not an object literal')
        const items = property(s, 'items')
        if (!items || !ts.isArrayLiteralExpression(items)) throw new Error('a CHANGELOG section has no items array')
        return { title: stringOf(property(s, 'title')!), items: items.elements.map(stringOf) }
      })
    }
  })
}

describe('the pt-PT changelog', () => {
  const changelog = readChangelog()

  it('reads the changelog from the modal', () => {
    expect(changelog.length).toBeGreaterThan(10)
    // A version that was only just opened has no sections yet.
    expect(changelog.slice(0, 2).some((entry) => entry.sections.length > 0)).toBe(true)
  })

  it('translates the newest version in full, item for item', () => {
    expect(
      translationProblems(changelog, CHANGELOG_PT),
      'Each line of the version in progress in ChangelogModal.tsx needs its pt-PT line, in the same place, in changelog-pt.ts.'
    ).toEqual([])
  })

  // The glossary test reads the dictionaries only; these words are the same ones it keeps out.
  it('uses the app’s words and no long dashes', () => {
    const banned = [/anfitri/i, /\bhosts?\b/i, /\bdestinos?\b/i, /\balvos?\b/i, /\bopera[cç](ão|ões)\b/i, /\bops\b/i, /\bvocê\b/i, /[—–]/]
    const found: string[] = []
    for (const sections of Object.values(CHANGELOG_PT)) {
      for (const section of Object.values(sections)) {
        for (const text of [section.title, ...section.items]) {
          for (const rule of banned) if (rule.test(text)) found.push(`${rule}: ${text}`)
        }
      }
    }
    expect(found).toEqual([])
  })
})
