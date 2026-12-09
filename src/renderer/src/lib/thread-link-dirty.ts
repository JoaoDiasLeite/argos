/**
 * Chats whose terminal has done something since their Codex or Antigravity thread link
 * was last tried: the pty busy signal adds to them (useTerminalActivity), and the link
 * syncs in App read and clear them. Module state, not a ref passed between the two: the
 * main window's App mounts once, and neither side renders from them.
 */
export const codexLinkDirty = new Set<string>()
export const agyLinkDirty = new Set<string>()
