import type { SshAuthType, SshKeyInfo } from '../types'
import Select from './Select'
import type { MessageKey } from '../../../shared/i18n'
import { useT } from '../i18n'

/**
 * The login part of the host form: username, and the auth type with its password or key.
 * Secrets only ever travel from here to main: a saved one shows as "unchanged", never as
 * its value.
 */

export interface LoginValue {
  username: string
  authType: SshAuthType
  /** undefined keeps the stored secret, null clears it, a non-empty string replaces it. */
  password?: string | null
  privateKeyPath?: string
  passphrase?: string | null
}

/** What is saved for the edited host: which secrets exist, never their value. */
export interface SavedLogin {
  authType: SshAuthType
  hasPassword: boolean
  hasPassphrase: boolean
}

export const AUTH_LABEL: Record<SshAuthType, MessageKey> = { password: 'remote.auth.password', key: 'remote.auth.key', agent: 'remote.auth.agent' }
export const AUTH_CHIP: Record<SshAuthType, MessageKey> = { password: 'remote.auth.chipPassword', key: 'remote.auth.chipKey', agent: 'remote.auth.chipAgent' }

const keyLabel = (k: SshKeyInfo) => `${k.name}${k.type ? ` · ${k.type.replace(/^ssh-/, '')}` : ''}${k.comment ? ` · ${k.comment}` : ''}`

interface Props {
  value: LoginValue
  onChange: (patch: Partial<LoginValue>) => void
  /** The saved host being edited, when there is one. */
  saved?: SavedLogin
  keys: SshKeyInfo[]
  /** False when this machine has no keyring: the secrets would be stored in the clear. */
  secretsEncrypted: boolean
}

export default function LoginFields({ value, onChange, saved, keys, secretsEncrypted }: Props) {
  const t = useT()
  // The login password and passphrase count only for the auth type being edited (main drops
  // the other).
  const canRemovePassword = !!saved?.hasPassword && value.authType === 'password'
  const canRemovePassphrase = !!saved?.hasPassphrase && value.authType === 'key'
  const keptPlaceholder = (v: string | null | undefined): string => (v === null ? t('remote.form.removed') : saved ? t('remote.form.unchanged') : '')

  return (
    <>
      <div className="form-group">
        <label>{t('remote.form.username')}</label>
        <input className="text-input mono" value={value.username} placeholder="ubuntu" onChange={(e) => onChange({ username: e.target.value })} />
      </div>
      <div className="form-group">
        <label>{t('remote.col.authentication')}</label>
        <div className="seg-control">
          {(['password', 'key', 'agent'] as SshAuthType[]).map((a) => (
            <button type="button" key={a} className={value.authType === a ? 'on' : ''} onClick={() => onChange({ authType: a })}>
              {t(AUTH_LABEL[a])}
            </button>
          ))}
        </div>
      </div>
      {value.authType === 'password' && (
        <div className="form-group">
          <label>{t('remote.form.password')}</label>
          <input
            className="text-input"
            type="password"
            placeholder={keptPlaceholder(value.password)}
            onChange={(e) => onChange({ password: e.target.value })}
          />
          {!secretsEncrypted && <p className="help">{t('remote.form.passwordPlain')}</p>}
          {canRemovePassword && value.password === undefined && (
            <button type="button" className="btn-ghost small rv-remove-secret" onClick={() => onChange({ password: null })}>
              {t('remote.form.removePassword')}
            </button>
          )}
        </div>
      )}
      {value.authType === 'key' && (
        <>
          {keys.length > 0 && (
            <div className="form-group">
              <label>{t('remote.form.discoveredKey')}</label>
              <Select
                value={keys.some((k) => k.privatePath === value.privateKeyPath) ? value.privateKeyPath : ''}
                onChange={(e) => onChange({ privateKeyPath: e.target.value })}
              >
                <option value="">{t('remote.form.defaultKey')}</option>
                {keys.map((k) => (
                  <option key={k.privatePath} value={k.privatePath}>
                    {keyLabel(k)}
                  </option>
                ))}
              </Select>
            </div>
          )}
          <div className="form-group">
            <label>{t('remote.form.privateKeyPath')}</label>
            <input
              className="text-input mono"
              value={value.privateKeyPath ?? ''}
              placeholder="C:\Users\you\.ssh\id_ed25519"
              onChange={(e) => onChange({ privateKeyPath: e.target.value })}
            />
          </div>
          <div className="form-group">
            <label>
              {t('remote.form.passphrase')}
              <span className="optional">{t('remote.form.optional')}</span>
            </label>
            <input
              className="text-input"
              type="password"
              placeholder={keptPlaceholder(value.passphrase)}
              onChange={(e) => onChange({ passphrase: e.target.value })}
            />
            {!secretsEncrypted && <p className="help">{t('remote.form.passphrasePlain')}</p>}
            {canRemovePassphrase && value.passphrase === undefined && (
              <button type="button" className="btn-ghost small rv-remove-secret" onClick={() => onChange({ passphrase: null })}>
                {t('remote.form.removePassphrase')}
              </button>
            )}
          </div>
        </>
      )}
    </>
  )
}
