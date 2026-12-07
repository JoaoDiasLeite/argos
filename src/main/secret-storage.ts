import { safeStorage } from 'electron'
import { encryptionLevel, isReallyEncrypted, type EncryptionLevel } from './secret-files-pure'

/** What safeStorage really gives right now (see EncryptionLevel). Read live: a keyring can
 *  appear or go away between launches. */
export function currentEncryptionLevel(): EncryptionLevel {
  const available = safeStorage.isEncryptionAvailable()
  let backend: string | undefined
  if (process.platform === 'linux') {
    try {
      backend = safeStorage.getSelectedStorageBackend()
    } catch {
      backend = undefined
    }
  }
  return encryptionLevel(available, backend, process.platform)
}

/** For the renderer: whether saved secrets are really protected, and the Linux backend. */
export function secretStorageState(): { encrypted: boolean; backend?: string } {
  const level = currentEncryptionLevel()
  const backend = level === 'basic_text' ? 'basic_text' : undefined
  return { encrypted: isReallyEncrypted(level), ...(backend ? { backend } : {}) }
}
