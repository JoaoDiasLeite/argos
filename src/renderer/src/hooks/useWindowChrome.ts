import { useEffect, useState } from 'react'

/** Whether the main window is maximized, kept current from main. */
export function useWindowChrome(): boolean {
  const [maximized, setMaximized] = useState(false)
  // Track window maximize state for the custom title bar (icon + corner rounding).
  useEffect(() => {
    window.electronAPI.windowIsMaximized().then(setMaximized)
    return window.electronAPI.onWindowMaximized(setMaximized)
  }, [])
  return maximized
}
