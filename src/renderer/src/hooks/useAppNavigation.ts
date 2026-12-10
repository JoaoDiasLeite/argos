import { useCallback, useEffect, useRef, useState } from 'react'
import { ALL_VIEWS, type View } from '../components/NavRail'
import type { CcSessionTarget } from '../types'

const SIDEBAR_COLLAPSED_KEY = 'sidebar-collapsed'

/**
 * Where the main window is: the view on screen, the chat list's collapsed state, and the
 * one-shot targets other views are opened on (a Settings section, a conversation, a
 * project). `assistantGate` is useAssistant()'s answer: a view left on the assistant once
 * it is switched off lands on Home.
 */
export function useAppNavigation(assistantGate: boolean | null) {
  // The chat list hidden to give the panes its width. Remembered across launches, like the
  // list's own width: it is a choice about how you like to work, not about this chat.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1'
    } catch {
      return false
    }
  })
  const toggleSidebar = useCallback(
    () =>
      setSidebarCollapsed((c) => {
        try {
          localStorage.setItem(SIDEBAR_COLLAPSED_KEY, c ? '0' : '1')
        } catch {
          // Storage unavailable — the toggle still works, it just won't be remembered.
        }
        return !c
      }),
    []
  )
  // Home is where the app opens: it answers "what needs me now" before you have to
  // pick a chat, and it is the one view whose content is about every chat at once.
  const [view, setView] = useState<View>('home')
  // Where Settings' "Back to app" goes. Settings is a full screen, so it displaces
  // whatever was showing, and the way out has to lead back there — not to Chat, which
  // is what a hardcoded fallback would give someone who opened Settings from Usage.
  // A ref rather than state: nothing renders from it, and it must not cause one.
  const preSettingsView = useRef<View>('chat')
  // A deep link to one Settings section ("settings/companion" from the pet's menu); `n`
  // makes the same section asked twice count as a new request.
  const [settingsTarget, setSettingsTarget] = useState<{ section: string; n: number } | null>(null)
  useEffect(() => {
    if (view === 'settings') return
    preSettingsView.current = view
    // A deep link's section is for that visit only: once Settings is left, the next
    // plain "open Settings" goes back to the section it was last on.
    setSettingsTarget(null)
  }, [view])
  // A conversation named by a notification click (`argos://session`). Held here
  // rather than passed straight through so a second click on the same conversation
  // still re-opens it: the object identity is what ProjectsView reacts to.
  const [ccTarget, setCcTarget] = useState<CcSessionTarget | null>(null)
  // The project Home asked Projects to open, by the same key Home groups repo rows by.
  // Stamped so clicking the same row twice, with a detour in between, still lands.
  const [projectFocus, setProjectFocus] = useState<{ key: string; at: number } | { path: string; at: number } | null>(null)

  useEffect(() => {
    if (view === 'assistant' && assistantGate === false) setView('home')
  }, [view, assistantGate])

  useEffect(() => {
    // Plan-limit notification clicks navigate here; validate against real views.
    // ALL_VIEWS is the list the View type itself is derived from, so a view added to
    // the rail is reachable from a deep link without anyone remembering to add it
    // here too — which is precisely what a second hand-written copy did not manage.
    const offView = window.electronAPI.onOpenView((v) => {
      if (v.startsWith('settings/')) {
        setSettingsTarget((prev) => ({ section: v.slice('settings/'.length), n: (prev?.n ?? 0) + 1 }))
        setView('settings')
        return
      }
      if ((ALL_VIEWS as readonly string[]).includes(v)) setView(v as View)
    })
    return () => {
      offView()
    }
  }, [])

  // Navigation from the nav rail / command palette, as opposed to the setView calls that
  // already pick a specific chat to land on (createSession, pickAccount, …).
  //
  // Arriving at the chat view creates nothing. A chat is a real thing — a CLI process
  // starting in some folder — and spawning one every time you passed through the view is
  // not something anyone asked for. A chat is created when you press New terminal, and
  // only then.
  //
  // What you get back is exactly what you left: the same panes, in the same layout and
  // order, at the same sizes, with the same one focused. Leaving the view unmounts the
  // panes but not their state, and the terminals kept running meanwhile, so each one
  // reattaches where it was. Going somewhere else to check usage or a project is not a
  // reason to lose a split you arranged. The welcome pane shows only when no pane is open.
  // The one thing that does clear them is switching account, because those chats belong
  // to the account you just left (see the account-switch effect).
  const goToView = useCallback(
    (v: View) => {
      // Chat pressed while already in Chat: nothing to navigate to, so the click shows or
      // hides the chat list — the way to get it back once it is collapsed.
      if (v === 'chat' && view === 'chat') {
        toggleSidebar()
        return
      }
      setView(v)
    },
    [view, toggleSidebar]
  )

  return {
    view,
    setView,
    preSettingsView,
    settingsTarget,
    setSettingsTarget,
    ccTarget,
    setCcTarget,
    projectFocus,
    setProjectFocus,
    sidebarCollapsed,
    toggleSidebar,
    goToView
  }
}
