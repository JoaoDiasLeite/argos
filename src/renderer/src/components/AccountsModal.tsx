import { useEffect, useState } from 'react'
import { AgentProvider, CCAccountStatus, ProviderAccountStatus } from '../types'
import Sheet from './Sheet'
import { useEnabledProviders } from '../lib/cli-providers'
import './AccountsModal.css'
import { useT } from '../i18n'
import { rich } from '../lib/t-rich'

interface Props {
  onClose: () => void
  /** Called whenever the account list changes so the rest of the app can refresh. */
  onChanged: () => void
}

const PROVIDER_LABEL: Record<AgentProvider, string> = { codex: 'Codex', gemini: 'Antigravity' }

interface ProviderUiState {
  accounts: ProviderAccountStatus[]
  defaultId: string
  newName: string
  editingId: string | null
  editName: string
  loginCmd: { id: string; command: string } | null
}

const emptyProviderState: ProviderUiState = {
  accounts: [],
  defaultId: 'default',
  newName: '',
  editingId: null,
  editName: '',
  loginCmd: null
}

/** What one account row needs beyond the account itself. */
interface RowOps {
  defaultId: string
  meta: string
  editing: boolean
  editName: string
  onEditName: (v: string) => void
  onSaveRename: () => void
  onCancelRename: () => void
  onStartRename: () => void
  onLogin: () => void
  onMakeDefault: () => void
  onRemove: () => void
  /** Which provider this row belongs to, for the remove confirmation. */
  provider: 'claude' | AgentProvider
  onConfirmRemove: () => void
}

export default function AccountsModal({ onClose, onChanged }: Props) {
  const t = useT()
  const enabledProviders = useEnabledProviders()
  const [accounts, setAccounts] = useState<CCAccountStatus[]>([])
  const [defaultId, setDefaultId] = useState('default')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Account whose inline "remove?" confirmation is open (the login on this machine goes with it).
  const [confirmRemove, setConfirmRemove] = useState<{ provider: 'claude' | AgentProvider; id: string } | null>(null)
  const [newName, setNewName] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [loginCmd, setLoginCmd] = useState<{ id: string; command: string } | null>(null)
  const [providerUi, setProviderUi] = useState<Record<AgentProvider, ProviderUiState>>({
    codex: emptyProviderState,
    gemini: emptyProviderState
  })

  // Every action runs through here: a rejected IPC must not leave the buttons disabled.
  const guarded = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError(t('accounts.actionFailed', { message: e instanceof Error ? e.message : String(e) }))
    } finally {
      setBusy(false)
    }
  }

  const refresh = async () => {
    const list = await window.electronAPI.accountsList()
    setAccounts(list.accounts)
    setDefaultId(list.defaultAccountId)
    onChanged()
  }

  const updateProvider = (p: AgentProvider, patch: Partial<ProviderUiState>) =>
    setProviderUi((prev) => ({ ...prev, [p]: { ...prev[p], ...patch } }))

  const refreshProvider = async (p: AgentProvider) => {
    const list = await window.electronAPI.providerAccountsList(p)
    updateProvider(p, { accounts: list.accounts, defaultId: list.defaultAccountId })
    onChanged()
  }

  useEffect(() => {
    const report = (e: unknown) => setError(t('accounts.actionFailed', { message: e instanceof Error ? e.message : String(e) }))
    refresh().catch(report)
    refreshProvider('codex').catch(report)
    refreshProvider('gemini').catch(report)
  }, [])

  const addAccount = async () => {
    const name = newName.trim()
    if (!name) return
    let createdId: string | null = null
    await guarded(async () => {
      const acc = await window.electronAPI.accountsAdd(name)
      createdId = acc.id
      setNewName('')
      await refresh()
    })
    // Immediately kick off login for the freshly created account.
    if (createdId) login(createdId)
  }

  const login = async (id: string) => {
    try {
      const res = await window.electronAPI.accountsLogin(id)
      setLoginCmd({ id, command: res.command })
    } catch (e) {
      setError(t('accounts.actionFailed', { message: e instanceof Error ? e.message : String(e) }))
    }
  }

  const startRename = (a: CCAccountStatus) => {
    setEditingId(a.id)
    setEditName(a.name)
  }

  const saveRename = async () => {
    if (!editingId) return
    await guarded(async () => {
      await window.electronAPI.accountsRename(editingId, editName)
      setEditingId(null)
      await refresh()
    })
  }

  const remove = async (id: string) => {
    setConfirmRemove(null)
    await guarded(async () => {
      await window.electronAPI.accountsRemove(id)
      if (loginCmd?.id === id) setLoginCmd(null)
      await refresh()
    })
  }

  const makeDefault = async (id: string) => {
    await guarded(async () => {
      await window.electronAPI.accountsSetDefault(id)
      await refresh()
    })
  }

  // ─── Codex / Gemini account actions — same shape as the Claude ones above,
  // parameterized by provider so both sections share one implementation. ────

  const addProviderAccount = async (p: AgentProvider) => {
    const name = providerUi[p].newName.trim()
    if (!name) return
    let createdId: string | null = null
    await guarded(async () => {
      const acc = await window.electronAPI.providerAccountsAdd(p, name)
      createdId = acc.id
      updateProvider(p, { newName: '' })
      await refreshProvider(p)
    })
    if (createdId) loginProviderAccount(p, createdId)
  }

  const loginProviderAccount = async (p: AgentProvider, id: string) => {
    try {
      const res = await window.electronAPI.providerAccountsLogin(p, id)
      updateProvider(p, { loginCmd: { id, command: res.command } })
    } catch (e) {
      setError(t('accounts.actionFailed', { message: e instanceof Error ? e.message : String(e) }))
    }
  }

  const startRenameProvider = (p: AgentProvider, a: ProviderAccountStatus) => {
    updateProvider(p, { editingId: a.id, editName: a.name })
  }

  const saveRenameProvider = async (p: AgentProvider) => {
    const editingId = providerUi[p].editingId
    if (!editingId) return
    await guarded(async () => {
      await window.electronAPI.providerAccountsRename(p, editingId, providerUi[p].editName)
      updateProvider(p, { editingId: null })
      await refreshProvider(p)
    })
  }

  const removeProviderAccount = async (p: AgentProvider, id: string) => {
    setConfirmRemove(null)
    await guarded(async () => {
      await window.electronAPI.providerAccountsRemove(p, id)
      if (providerUi[p].loginCmd?.id === id) updateProvider(p, { loginCmd: null })
      await refreshProvider(p)
    })
  }

  const makeDefaultProvider = async (p: AgentProvider, id: string) => {
    await guarded(async () => {
      await window.electronAPI.providerAccountsSetDefault(p, id)
      await refreshProvider(p)
    })
  }

  // One row per account, whichever provider it belongs to: a dot for logged in or not,
  // the name, a "Default" chip and a muted line, with the actions on the right.
  const accountRow = (a: Pick<CCAccountStatus, 'id' | 'name' | 'isDefault' | 'loggedIn'>, o: RowOps) => {
    const confirming = confirmRemove?.provider === o.provider && confirmRemove.id === a.id
    return (
    <div className="acct-row" key={a.id}>
      <i className={`acct-dot ${a.loggedIn ? 'ok' : ''}`} />
      <div className="acct-body">
        {o.editing ? (
          <input
            className="text-input acct-rename"
            value={o.editName}
            autoFocus
            onChange={(e) => o.onEditName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') o.onSaveRename()
              if (e.key === 'Escape') o.onCancelRename()
            }}
            onBlur={o.onSaveRename}
            aria-label={t('accounts.row.nameAria')}
          />
        ) : (
          <div className="acct-name">
            {a.name}
            {a.id === o.defaultId && <span className="chip">{t('accounts.row.default')}</span>}
          </div>
        )}
        {confirming ? (
          <div className="acct-meta acct-confirm">{t('accounts.row.confirmRemove')}</div>
        ) : (
          <div className="acct-meta">{o.meta}</div>
        )}
      </div>
      <div className="acct-actions">
        {confirming ? (
          <>
            <button type="button" className="btn-ghost small" onClick={() => setConfirmRemove(null)} autoFocus>
              {t('accounts.row.keep')}
            </button>
            <button type="button" className="btn-primary small danger" onClick={o.onConfirmRemove} disabled={busy}>
              {t('accounts.row.remove')}
            </button>
          </>
        ) : (
          <>
        {(!a.loggedIn || !a.isDefault) && (
          <button type="button" className="btn-ghost small" onClick={o.onLogin} disabled={busy}>
            {a.loggedIn ? t('accounts.row.relogin') : t('accounts.row.login')}
          </button>
        )}
        {a.id !== o.defaultId && (
          <button type="button" className="btn-ghost small" onClick={o.onMakeDefault} disabled={busy}>
            {t('accounts.row.setDefault')}
          </button>
        )}
        <button type="button" className="btn-ghost small" onClick={o.onStartRename} disabled={busy}>
          {t('common.rename')}
        </button>
        {!a.isDefault && (
          <button type="button" className="btn-text danger" onClick={o.onRemove} disabled={busy}>
            {t('accounts.row.remove')}
          </button>
        )}
          </>
        )}
      </div>
    </div>
    )
  }

  const loginBlock = (command: string, onRefresh: () => void, onDismiss: () => void) => (
    <div className="block warn acct-login">
      <div className="acct-login-title">{t('accounts.login.title')}</div>
      <p className="help">{t('accounts.login.hint')}</p>
      <code className="acct-cmd">{command}</code>
      <div className="acct-login-actions">
        <button type="button" className="btn-ghost small" onClick={onRefresh} disabled={busy}>
          {t('accounts.login.refresh')}
        </button>
        <button type="button" className="btn-ghost small" onClick={onDismiss}>
          {t('accounts.login.dismiss')}
        </button>
      </div>
    </div>
  )

  const addRow = (placeholder: string, value: string, onChange: (v: string) => void, onAdd: () => void) => (
    <div className="acct-add">
      <input
        className="text-input"
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && onAdd()}
        spellCheck={false}
        aria-label={placeholder}
      />
      <button type="button" className="btn-ghost small" onClick={onAdd} disabled={!value.trim() || busy}>
        {t('accounts.add.button')}
      </button>
    </div>
  )

  const renderProviderSection = (p: AgentProvider) => {
    const ui = providerUi[p]
    return (
      <section className="acct-section" key={p}>
        <div className="eyebrow">{PROVIDER_LABEL[p]}</div>
        <p className="help">{t('accounts.provider.intro', { provider: PROVIDER_LABEL[p] })}</p>

        <div className="acct-rows">
          {ui.accounts.map((a) =>
            accountRow(a, {
              defaultId: ui.defaultId,
              meta: a.loggedIn
                ? [a.email, a.plan].filter(Boolean).join(' · ') || t('accounts.status.loggedIn')
                : a.isDefault
                  ? t('accounts.provider.usesMachineLogin', { provider: PROVIDER_LABEL[p] })
                  : t('accounts.status.runLogin'),
              editing: ui.editingId === a.id,
              editName: ui.editName,
              onEditName: (v) => updateProvider(p, { editName: v }),
              onSaveRename: () => saveRenameProvider(p),
              onCancelRename: () => updateProvider(p, { editingId: null }),
              onStartRename: () => startRenameProvider(p, a),
              onLogin: () => loginProviderAccount(p, a.id),
              onMakeDefault: () => makeDefaultProvider(p, a.id),
              onRemove: () => setConfirmRemove({ provider: p, id: a.id }),
              provider: p,
              onConfirmRemove: () => removeProviderAccount(p, a.id)
            })
          )}
        </div>

        {ui.loginCmd &&
          loginBlock(
            ui.loginCmd.command,
            () => refreshProvider(p),
            () => updateProvider(p, { loginCmd: null })
          )}

        {addRow(
          t('accounts.provider.newName', { provider: PROVIDER_LABEL[p] }),
          ui.newName,
          (v) => updateProvider(p, { newName: v }),
          () => addProviderAccount(p)
        )}
      </section>
    )
  }

  // Its one account, as main read it from `agy usage`. Until that answer is in, nothing
  // is claimed either way: no dot colour, and the neutral description.
  const agy = providerUi.gemini.accounts[0]
  const agyMeta = !agy
    ? t('accounts.antigravity.meta')
    : agy.installed === false
      ? t('accounts.antigravity.notInstalled')
      : agy.loggedIn
        ? t('accounts.antigravity.meta')
        : t('accounts.antigravity.signedOut')

  const renderAntigravitySection = () => (
    <section className="acct-section">
      <div className="eyebrow">Antigravity</div>
      <p className="help">{rich(t('accounts.antigravity.intro'), { cmd: <code>agy</code> })}</p>

      <div className="acct-rows">
        <div className="acct-row">
          <i className={`acct-dot ${agy ? (agy.loggedIn ? 'ok' : 'warn') : ''}`} />
          <div className="acct-body">
            <div className="acct-name">Antigravity</div>
            <div className="acct-meta">{agyMeta}</div>
          </div>
          <div className="acct-actions">
            <button type="button" className="btn-ghost small" onClick={() => loginProviderAccount('gemini', 'default')} disabled={busy}>
              {t('accounts.row.login')}
            </button>
          </div>
        </div>
      </div>
      <p className="help">{t('accounts.antigravity.loginHint')}</p>
    </section>
  )

  return (
    <Sheet
      title={t('accounts.modal.title')}
      width={560}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-ghost" onClick={onClose}>
            {t('settings.sheet.done')}
          </button>
          <span className="help">{t('settings.sheet.escCloses')}</span>
        </>
      }
    >
      <div className="acct-page">
        {error && <p className="help settings-error" role="alert">{error}</p>}
        {enabledProviders.claude && (
        <section className="acct-section">
          <div className="eyebrow">Claude</div>
          <p className="help">{t('accounts.claude.intro')}</p>

          <div className="acct-rows">
            {accounts.map((a) =>
              accountRow(a, {
                defaultId,
                meta: a.loggedIn
                  ? [a.email, a.org, a.plan].filter(Boolean).join(' · ') || t('accounts.status.loggedIn')
                  : a.isDefault
                    ? t('accounts.claude.usesMachineLogin')
                    : t('accounts.status.runLogin'),
                editing: editingId === a.id,
                editName,
                onEditName: setEditName,
                onSaveRename: saveRename,
                onCancelRename: () => setEditingId(null),
                onStartRename: () => startRename(a),
                onLogin: () => login(a.id),
                onMakeDefault: () => makeDefault(a.id),
                onRemove: () => setConfirmRemove({ provider: 'claude', id: a.id }),
                provider: 'claude',
                onConfirmRemove: () => remove(a.id)
              })
            )}
          </div>

          {loginCmd && loginBlock(loginCmd.command, refresh, () => setLoginCmd(null))}

          {addRow(t('accounts.claude.newName'), newName, setNewName, addAccount)}
        </section>
        )}

        {enabledProviders.codex && renderProviderSection('codex')}
        {enabledProviders.gemini && renderAntigravitySection()}
      </div>
    </Sheet>
  )
}
