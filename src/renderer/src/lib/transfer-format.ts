import type { TFunction } from '../../../shared/i18n'
import { formatFixed } from './number-format-pure'

/** Sizes in the export / import dialogs: B, KB, MB or GB. */
export function transferBytes(t: TFunction, n: number, locale?: string): string {
  if (n < 1024) return t('settings.transfer.bytes.b', { n })
  if (n < 1024 * 1024) return t('settings.transfer.bytes.kb', { n: formatFixed(n / 1024, locale, 1) })
  if (n < 1024 * 1024 * 1024) return t('settings.transfer.bytes.mb', { n: formatFixed(n / (1024 * 1024), locale, 1) })
  return t('settings.transfer.bytes.gb', { n: formatFixed(n / (1024 * 1024 * 1024), locale, 2) })
}
