// Which text "What's new" shows for a release: its English notes, or their pt-PT translation.
//
// The notes are written in English in ChangelogModal.tsx. From 3.16.0 on, the version in
// progress is also translated, in changelog-pt.ts beside it, keyed by version and then by
// the English section title. Older versions stay English. A translation is used only when
// it matches its section item for item, so a line added in English without its pair shows
// the whole section in English rather than mismatched text.
import type { Language } from '../../../shared/i18n'

export interface ChangelogSection {
  title: string
  items: string[]
}

export interface ChangelogEntryText {
  version: string
  sections: ChangelogSection[]
}

/** One section in pt-PT: its heading and its items, one for one with the English items. */
export interface SectionTranslation {
  title: string
  items: string[]
}

/** version → English section title → its translation. */
export type ChangelogTranslations = Record<string, Record<string, SectionTranslation>>

export interface ShownSection {
  /** The English title: stable across languages, so it is the React key. */
  key: string
  /** The translated heading, or null to show the English one (or its dictionary label). */
  title: string | null
  items: string[]
}

/** True when a translation can stand in for its section: same number of items, none empty. */
function fits(section: ChangelogSection, translation: SectionTranslation | undefined): translation is SectionTranslation {
  return (
    !!translation &&
    translation.title.trim() !== '' &&
    translation.items.length === section.items.length &&
    translation.items.every((item) => item.trim() !== '')
  )
}

/** The sections of one entry as the modal shows them in `language`. */
export function sectionsToShow(
  entry: ChangelogEntryText,
  language: Language,
  translations: ChangelogTranslations
): ShownSection[] {
  const forVersion = language === 'pt-PT' ? translations[entry.version] : undefined
  return entry.sections.map((section) => {
    const translation = forVersion?.[section.title]
    return fits(section, translation)
      ? { key: section.title, title: translation.title, items: translation.items }
      : { key: section.title, title: null, items: section.items }
  })
}

/**
 * What is wrong with the translations, as sentences (empty when nothing is). The newest
 * entry, the first of the list, must be translated in full; any translated section must
 * match its English one item for item; and every translation must point at a version and
 * a section title that still exist, so a renamed title cannot silently drop its text.
 */
export function translationProblems(entries: ChangelogEntryText[], translations: ChangelogTranslations): string[] {
  const problems: string[] = []
  const byVersion = new Map(entries.map((entry) => [entry.version, entry]))

  const newest = entries[0]
  if (newest) {
    for (const section of newest.sections) {
      if (!translations[newest.version]?.[section.title]) {
        problems.push(`${newest.version} "${section.title}" has no pt-PT translation`)
      }
    }
  }

  for (const [version, sections] of Object.entries(translations)) {
    const entry = byVersion.get(version)
    if (!entry) {
      problems.push(`pt-PT translation for ${version}, which is not in the changelog`)
      continue
    }
    for (const [title, translation] of Object.entries(sections)) {
      const section = entry.sections.find((s) => s.title === title)
      if (!section) {
        problems.push(`pt-PT translation for ${version} "${title}", which has no such section`)
        continue
      }
      if (translation.items.length !== section.items.length) {
        problems.push(
          `${version} "${title}" has ${section.items.length} items in English and ${translation.items.length} in pt-PT`
        )
      }
      if (translation.title.trim() === '' || translation.items.some((item) => item.trim() === '')) {
        problems.push(`${version} "${title}" has an empty pt-PT heading or item`)
      }
    }
  }
  return problems
}
