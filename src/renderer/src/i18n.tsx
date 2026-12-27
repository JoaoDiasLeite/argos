// The renderer's side of i18n: one provider per window, holding the current language.
//
// Every window (main, overlay, popout, toast) wraps its root in <I18nProvider>.
// The provider reads `config.ui.language` once and then follows `onUiPrefs`, which the
// main process broadcasts to every window on each write, so a change in Settings
// re-renders all of them at once with no restart.
//
// Components: `const t = useT()` then `t('settings.general.language.label')`.
// Money: `const money = useMoney()` then `money.format(usd)`; every amount is in dollars.
// Helpers outside components take `t` / `locale` as parameters; there is no global.
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { isCurrency, type Currency, type EurRate } from '../../shared/currency'
import { moneyIn, type Money } from './lib/number-format-pure'
import { localeOf, makeT, normalizeLanguage, type Language, type TFunction } from '../../shared/i18n'

interface I18nValue {
  language: Language
  t: TFunction
  /** For Intl / toLocale* calls. `undefined` for English, i.e. the OS's own format. */
  locale: string | undefined
  money: Money
}

function valueFor(language: Language, currency: Currency = 'usd', rate: EurRate | null = null): I18nValue {
  const locale = localeOf(language)
  return { language, t: makeT(language), locale, money: moneyIn(currency, rate, locale) }
}

const I18nContext = createContext<I18nValue>(valueFor('en'))

export function I18nProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState<Language>('en')
  const [currency, setCurrency] = useState<Currency>('usd')
  const [rate, setRate] = useState<EurRate | null>(null)

  useEffect(() => {
    let cancelled = false
    const take = (ui: { language?: unknown; currency?: unknown } | undefined): void => {
      setLanguage(normalizeLanguage(ui?.language))
      setCurrency(isCurrency(ui?.currency) ? ui.currency : 'usd')
    }
    window.electronAPI
      .getConfig()
      .then((config) => {
        if (!cancelled) take(config.ui)
      })
      .catch(() => {})
    const off = window.electronAPI.onUiPrefs(take)
    return () => {
      cancelled = true
      off()
    }
  }, [])

  // Asked for only once euros are wanted; until it arrives, costs stay in dollars.
  useEffect(() => {
    if (currency !== 'eur') return
    let cancelled = false
    window.electronAPI
      .eurRate()
      .then((r) => {
        if (!cancelled) setRate(r)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [currency])

  useEffect(() => {
    document.documentElement.lang = language
  }, [language])

  const value = useMemo(() => valueFor(language, currency, rate), [language, currency, rate])
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

/** The translator for the current language. */
export function useT(): TFunction {
  return useContext(I18nContext).t
}

/** The current language, and the locale to hand Intl / toLocale* calls. */
export function useLanguage(): { language: Language; locale: string | undefined } {
  const { language, locale } = useContext(I18nContext)
  return { language, locale }
}

/** Writes amounts, which are all in dollars, in the currency the user chose. */
export function useMoney(): Money {
  return useContext(I18nContext).money
}
