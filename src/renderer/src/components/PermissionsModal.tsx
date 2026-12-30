import { useEffect, useState } from 'react'
import { ClaudePermissions } from '../types'
import Sheet from './Sheet'
import PermissionLists, { type PermissionKind } from './PermissionLists'
import { useT } from '../i18n'
import { useConfirmed } from '../hooks/useConfirmed'
import Confirmed from './Confirmed'
import { rich } from '../lib/t-rich'

interface Props {
  onClose: () => void
}

export default function PermissionsModal({ onClose }: Props) {
  const t = useT()
  const [perms, setPerms] = useState<ClaudePermissions>({ allow: [], deny: [], ask: [] })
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

  const add = async (key: PermissionKind, val: string): Promise<boolean> =>
    !perms[key].includes(val) && persist({ ...perms, [key]: [...perms[key], val] })

  const remove = async (key: PermissionKind, entry: string) => {
    await persist({ ...perms, [key]: perms[key].filter((e) => e !== entry) })
  }

  const of = (key: PermissionKind) => perms[key].map((text) => ({ text }))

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

        <PermissionLists
          entries={{ allow: of('allow'), deny: of('deny'), ask: of('ask') }}
          onAdd={add}
          onRemove={(key, entry) => void remove(key, entry.text)}
        />
      </div>
    </Sheet>
  )
}
