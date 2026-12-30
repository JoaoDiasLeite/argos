import { useState } from 'react'
import type { ClaudePermissions } from '../types'
import './PermissionsModal.css'
import { useT } from '../i18n'
import type { MessageKey } from '../../../shared/i18n'

export type PermissionKind = keyof ClaudePermissions

// The dot colour is the rule's meaning, as everywhere else: ran (success), refused
// (error), asks (warn).
const LISTS: { key: PermissionKind; label: MessageKey; meaning: MessageKey; rule: string; dot: string }[] = [
  { key: 'allow', label: 'settings.permissions.allow.label', meaning: 'settings.permissions.allow.meaning', rule: 'Bash(git *)', dot: 'ok' },
  { key: 'deny', label: 'settings.permissions.deny.label', meaning: 'settings.permissions.deny.meaning', rule: 'Bash(rm *)', dot: 'err' },
  { key: 'ask', label: 'settings.permissions.ask.label', meaning: 'settings.permissions.ask.meaning', rule: 'Edit(src/**)', dot: 'warn' }
]

export interface PermissionEntry {
  text: string
  /** A word beside the rule: where it is kept. */
  tag?: string
}

interface Props {
  entries: Record<PermissionKind, PermissionEntry[]>
  /** Resolves to whether it was saved; the field is emptied only then. */
  onAdd: (kind: PermissionKind, text: string) => Promise<boolean>
  onRemove: (kind: PermissionKind, entry: PermissionEntry) => void
}

/** Claude Code's three lists of rules, each with its field: the account's and a project's. */
export default function PermissionLists({ entries, onAdd, onRemove }: Props) {
  const t = useT()
  const [inputs, setInputs] = useState<Record<PermissionKind, string>>({ allow: '', deny: '', ask: '' })

  const add = async (key: PermissionKind) => {
    const val = inputs[key].trim()
    if (!val) return
    if (await onAdd(key, val)) setInputs((prev) => ({ ...prev, [key]: '' }))
  }

  return LISTS.map(({ key, label, meaning, rule, dot }) => (
    <div key={key} className="perms-group">
      <div className="perms-head">
        <i className={`perms-dot ${dot}`} />
        <span className="perms-word">{t(label)}</span>
        <span className="perms-meaning">{t(meaning)}</span>
      </div>

      <ul className="perms-list">
        {entries[key].length === 0 && <li className="help perms-empty">{t('settings.permissions.empty')}</li>}
        {entries[key].map((entry) => (
          <li key={`${entry.tag ?? ''} ${entry.text}`} className="perms-entry">
            <code className="perms-entry-text" title={entry.text}>{entry.text}</code>
            {entry.tag && <span className="chip">{entry.tag}</span>}
            <button type="button" className="perms-remove" onClick={() => onRemove(key, entry)} aria-label={t('settings.permissions.removeAria', { entry: entry.text })}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </li>
        ))}
      </ul>

      <div className="perms-add-row">
        <input
          className="text-input mono"
          value={inputs[key]}
          onChange={(e) => setInputs((prev) => ({ ...prev, [key]: e.target.value }))}
          onKeyDown={(e) => e.key === 'Enter' && void add(key)}
          placeholder={t('settings.permissions.example', { rule })}
          spellCheck={false}
          aria-label={t('settings.permissions.addAria', { list: t(label) })}
        />
        <button type="button" className="btn-ghost small" onClick={() => void add(key)} disabled={!inputs[key].trim()}>
          {t('settings.permissions.add')}
        </button>
      </div>
    </div>
  ))
}
