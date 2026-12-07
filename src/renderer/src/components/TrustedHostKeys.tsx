import { useEffect, useState } from 'react'
import type { TrustedHostKey } from '../types'
import { useT } from '../i18n'

/**
 * The SSH keys screen's list of trusted host keys (SEC-15): which server each fingerprint
 * belongs to, and Forget, after an inline confirm, so the next connection asks as a first
 * connection does. Replacing a changed key happens in the dialog of the connection that met
 * it, where both fingerprints are side by side; this list never shows a key itself.
 */
export default function TrustedHostKeys() {
  const t = useT()
  const [items, setItems] = useState<TrustedHostKey[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [forgetting, setForgetting] = useState(false)

  const load = async (): Promise<void> => {
    const res = await window.electronAPI.sshTrustList()
    if (res.ok) {
      setItems(res.items)
      setError(null)
    } else {
      setError(res.error)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  const forget = async (storeKey: string): Promise<void> => {
    if (forgetting) return
    setForgetting(true)
    try {
      const res = await window.electronAPI.sshTrustForget(storeKey)
      if (!res.ok) setError(res.error)
      setConfirming(null)
      await load()
    } finally {
      setForgetting(false)
    }
  }

  const nameOf = (k: TrustedHostKey): string =>
    k.servers.length > 0 ? k.servers.map((s) => s.name).join(', ') : t('remote.trust.noServer')
  const whereOf = (k: TrustedHostKey): string => {
    const address = k.port === 22 ? k.host : `${k.host}:${k.port}`
    if (k.gatewayId === undefined) return address
    return t('remote.trust.via', { address, gateway: k.gatewayName ?? t('remote.trust.gatewayGone') })
  }

  return (
    <>
      <div className="eyebrow rv-eyebrow">{t('remote.trust.title')}</div>
      {items && items.length === 0 && <p className="help">{t('remote.trust.empty')}</p>}
      {items?.map((k) => (
        <div key={k.storeKey} className="rv-key">
          <span className="rv-name">{nameOf(k)}</span>
          {k.type && <span className="chip">{k.type.replace(/^ssh-/, '')}</span>}
          <span className="rv-key-comment" title={k.fingerprint}>
            {whereOf(k)} · <span className="rv-dd-mono">{k.fingerprint}</span>
          </span>
          <span className="rv-key-actions">
            {confirming === k.storeKey ? (
              <>
                <span className="help">{t('remote.trust.confirm', { name: k.servers.length > 0 ? nameOf(k) : whereOf(k) })}</span>
                <button type="button" className="btn-ghost small" onClick={() => setConfirming(null)} autoFocus>
                  {t('remote.trust.keep')}
                </button>
                <button type="button" className="btn-ghost small danger" onClick={() => forget(k.storeKey)} disabled={forgetting}>
                  {t('remote.trust.forget')}
                </button>
              </>
            ) : (
              <button type="button" className="btn-ghost small danger" onClick={() => setConfirming(k.storeKey)}>
                {t('remote.trust.forget')}
              </button>
            )}
          </span>
        </div>
      ))}
      <p className="help">{t('remote.trust.help')}</p>
      {error && <p className="rv-error-text">{error}</p>}
    </>
  )
}
