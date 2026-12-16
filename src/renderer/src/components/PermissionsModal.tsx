import { useEffect, useState } from 'react'
import { ClaudePermissions } from '../types'
import Sheet from './Sheet'
import './PermissionsModal.css'
import { useT } from '../i18n'
import { useConfirmed } from '../hooks/useConfirmed'
import Confirmed from './Confirmed'
import { rich } from '../lib/t-rich'
import type { MessageKey } from '../../../shared/i18n'

interface Props {
  onClose: () => void
}

type ListKey = keyof ClaudePermissions

// The dot colour is the rule's meaning, as everywhere else: ran (success), refused
// (error), asks (warn).
const LISTS: { key: ListKey; label: MessageKey; meaning: MessageKey; rule: string; dot: string }[] = [
  { key: 'allow', label: 'settings.permissions.allow.label', meaning: 'settings.permissions.allow.meaning', rule: 'Bash(git *)', dot: 'ok' },
  { key: 'deny', label: 'settings.permissions.deny.label', meaning: 'settings.permissions.deny.meaning', rule: 'Bash(rm *)', dot: 'err' },
  { key: 'ask', label: 'settings.permissions.ask.label', meaning: 'settings.permissions.ask.meaning', rule: 'Edit(src/**)', dot: 'warn' }
]

export default function PermissionsModal({ onClose }: Props) {
  const t = useT()
  const [perms, setPerms] = useState<ClaudePermissions>({ allow: [], deny: [], ask: [] })
  const [inputs, setInputs] = useState<Record<ListKey, string>>({ allow: '', deny: '', ask: '' })
  const [saved, confirm] = useConfirmed()
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    window.electronAPI.getClaudePermissions().then(setPerms)
  }, [])

  const persist = async (next: ClaudePermissions): Promise<boolean> => {
    setSaveError(null)
    const result = await window.electronAPI.setClaudePermissions(next)
    if (!result.ok) {
      setSaveError(result.error ?? t('settings.permissions.saveFailed'))
      return false
    }
    setPerms(next)
    confirm()
    return true
  }

  const add = async (key: ListKey) => {
    const val = inputs[key].trim()
    if (!val) return
    if (perms[key].includes(val)) return
    if (await persist({ ...perms, [key]: [...perms[key], val] })) setInputs((prev) => ({ ...prev, [key]: '' }))
  }

  const remove = async (key: ListKey, entry: string) => {
    await persist({ ...perms, [key]: perms[key].filter((e) => e !== entry) })
  }

  return (
    <Sheet
      title={t('settings.general.permissions.label')}
      width={520}
      onClose={onClose}
      footer={
        <>
          <span className="help perms-saved">{saved && <Confirmed>{t('settings.sheet.saved')}</Confirmed>}</span>
          <button type="button" className="btn-ghost" onClick={onClose}>
            {t('settings.sheet.done')}
          </button>
          <span className="help">{t('settings.sheet.escCloses')}</span>
        </>
      }
    >
      <div className="perms-body">
        <p className="help">
          {rich(t('settings.permissions.intro'), { path: <code>~/.claude/settings.json</code> })}
        </p>

        {saveError && (
          <div className="block err perms-error" role="alert">
            {saveError}
          </div>
        )}

        {LISTS.map(({ key, label, meaning, rule, dot }) => (
          <div key={key} className="perms-group">
            <div className="perms-head">
              <i className={`perms-dot ${dot}`} />
              <span className="perms-word">{t(label)}</span>
              <span className="perms-meaning">{t(meaning)}</span>
            </div>

            <ul className="perms-list">
              {perms[key].length === 0 && <li className="help perms-empty">{t('settings.permissions.empty')}</li>}
              {perms[key].map((entry) => (
                <li key={entry} className="perms-entry">
                  <code className="perms-entry-text">{entry}</code>
                  <button type="button" className="perms-remove" onClick={() => remove(key, entry)} aria-label={t('settings.permissions.removeAria', { entry })}>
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
                onKeyDown={(e) => e.key === 'Enter' && add(key)}
                placeholder={t('settings.permissions.example', { rule })}
                spellCheck={false}
                aria-label={t('settings.permissions.addAria', { list: t(label) })}
              />
              <button type="button" className="btn-ghost small" onClick={() => add(key)} disabled={!inputs[key].trim()}>
                {t('settings.permissions.add')}
              </button>
            </div>
          </div>
        ))}
      </div>
    </Sheet>
  )
}
