import { useEffect, useState } from 'react'
import type { ProjectRule, ProjectRulesResult } from '../../../shared/project-rules'
import type { CCProject } from '../types'
import Sheet from './Sheet'
import PermissionLists, { type PermissionKind } from './PermissionLists'
import Confirmed from './Confirmed'
import { useConfirmed } from '../hooks/useConfirmed'
import { useT } from '../i18n'
import { rich } from '../lib/t-rich'
import type { MessageKey } from '../../../shared/i18n'

const REFUSAL: Record<Extract<ProjectRulesResult, { ok: false }>['error'], MessageKey> = {
  'not-found': 'projects.rules.notFound',
  global: 'projects.rules.global',
  unreadable: 'projects.rules.unreadable',
  'invalid-rule': 'projects.rules.invalid',
  failed: 'projects.rules.failed'
}

/**
 * What Claude Code may do in one project: the rules in its `.claude` folder. A new one goes
 * to the user's own file; one from the file in the repository says so, and is confirmed
 * before it is taken out, since that changes the file for everyone.
 */
export default function ProjectPermissionsSheet({ project, onClose }: { project: CCProject; onClose: () => void }) {
  const t = useT()
  const { sourceId, encodedDir } = project
  const [rules, setRules] = useState<ProjectRule[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [removing, setRemoving] = useState<ProjectRule | null>(null)
  const [saved, confirm] = useConfirmed()

  const message = (r: Extract<ProjectRulesResult, { ok: false }>) => t(REFUSAL[r.error], { detail: r.detail ?? '' })

  useEffect(() => {
    let alive = true
    window.electronAPI
      .projectRules(sourceId, encodedDir)
      .then((r) => {
        if (!alive) return
        if (r.ok) setRules(r.rules)
        else setError(message(r))
      })
      .catch((e) => alive && setError(t('projects.rules.failed', { detail: String(e) })))
    return () => {
      alive = false
    }
  }, [sourceId, encodedDir])

  const change = async (rule: ProjectRule, on: boolean): Promise<boolean> => {
    setError(null)
    setRemoving(null)
    try {
      const r = await window.electronAPI.setProjectRule(sourceId, encodedDir, rule, on)
      if (!r.ok) {
        setError(message(r))
        return false
      }
      setRules(r.rules)
      confirm()
      return true
    } catch (e) {
      setError(t('projects.rules.failed', { detail: String(e) }))
      return false
    }
  }

  const sharedTag = t('projects.rules.shared')
  const of = (kind: PermissionKind) =>
    (rules ?? []).filter((r) => r.kind === kind).map((r) => ({ text: r.text, tag: r.shared ? sharedTag : undefined }))

  return (
    <Sheet
      title={t('projects.rules.title', { name: project.name })}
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
        <p className="help">{rich(t('projects.rules.intro'), { path: <code>.claude/settings.local.json</code> })}</p>

        {error && (
          <div className="block err perms-error" role="alert">
            {error}
          </div>
        )}

        {removing && (
          <div className="block warn" role="alert">
            <p>{rich(t('projects.rules.removeShared'), { rule: <code>{removing.text}</code>, file: <code>.claude/settings.json</code> })}</p>
            <div className="perms-confirm">
              <button type="button" className="btn-ghost small" autoFocus onClick={() => setRemoving(null)}>
                {t('common.cancel')}
              </button>
              <button type="button" className="btn-primary small danger" onClick={() => void change(removing, false)}>
                {t('projects.rules.remove')}
              </button>
            </div>
          </div>
        )}

        {rules && (
          <PermissionLists
            entries={{ allow: of('allow'), deny: of('deny'), ask: of('ask') }}
            onAdd={(kind, text) => change({ kind, text, shared: false }, true)}
            onRemove={(kind, entry) => {
              const rule = { kind, text: entry.text, shared: entry.tag !== undefined }
              if (rule.shared) setRemoving(rule)
              else void change(rule, false)
            }}
          />
        )}
      </div>
    </Sheet>
  )
}
