import React from 'react'
import { createRoot } from 'react-dom/client'
import ServerWindow from './ServerWindow'
import { I18nProvider } from '../i18n'
import { IS_DARWIN } from '../lib/platform'
import { installEditingKeys } from '../lib/clipboard-paste'
import '../styles/global.css'
import '../styles/shared.css'
import './ServerWindow.css'

// As in a chat's pop-out: macOS's shared application menu carries no Edit roles, so this
// window's fields need the app's own editing keys too.
if (IS_DARWIN) installEditingKeys()

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <I18nProvider>
      <ServerWindow />
    </I18nProvider>
  </React.StrictMode>
)
