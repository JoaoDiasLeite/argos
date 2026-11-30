import React, { useEffect } from 'react'
import { createRoot } from 'react-dom/client'
// The app's styles first, so the page's own shell paints over global.css's body.
import '../styles/global.css'
import '../styles/shared.css'
import { I18nProvider } from '../i18n'
import { IS_DARWIN } from '../lib/platform'
import { installEditingKeys } from '../lib/clipboard-paste'
import { applyTheme } from '../lib/theme'
import AssistantMini from './AssistantMini'
import AssistantOrbMini from './AssistantOrbMini'

// Argos's windows outside the main one (src/main/assistant-window.ts): one page, told apart
// by the hash main loads it with, as companion.html is. '#summon' is the summon window;
// '#orb', the mini orb. No markdown here: the entry stays small so the window paints at once.

/** The user's palette and theme, followed live as the overlay does. */
function Themed({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    window.electronAPI
      .getConfig()
      .then((config) => applyTheme(document.documentElement, config.ui))
      .catch(() => {})
    return window.electronAPI.onUiPrefs((ui) => applyTheme(document.documentElement, ui))
  }, [])
  return <>{children}</>
}

// macOS's application menu carries no Edit roles for this window: the app's own editing keys.
if (IS_DARWIN) installEditingKeys()

// global.css paints body; this page's shell has its own surface and rounded corners.
document.body.style.background = 'transparent'
if (location.hash === '#orb') document.documentElement.classList.add('orb-page')

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <I18nProvider>
      <Themed>
        {location.hash === '#summon' ? <AssistantMini /> : location.hash === '#orb' ? <AssistantOrbMini /> : null}
      </Themed>
    </I18nProvider>
  </React.StrictMode>
)
