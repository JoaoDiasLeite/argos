// onboarding.
export default {
  'welcome.title': 'Welcome to Argos',
  'welcome.body': 'A desktop workspace for Claude Code, Codex and Antigravity: their terminals, your projects, usage, and servers and WSL distros, all in one place.',
  'welcome.more': 'Under Servers, Interventions let an agent investigate a server for you, read-only and with every command recorded. The language and the look are in Settings.',
  'welcome.getStarted': 'Get started',
  // The step between the welcome and the login: what a newcomer would not find alone.
  'tour.title': 'Worth knowing',
  'tour.interventions': 'Interventions: add a server under Servers and start a diagnosis on it. The diagnosis only reads, every command is recorded, and nothing has to be installed on the server.',
  'tour.runbooks': "Runbooks: your team's procedures, each one a folder with RUNBOOK.md and policy.json. Choose the folder that holds them in Settings, Interventions.",
  'tour.notifications': 'Notifications: Claude Code can tell you when a chat needs you. Turn them on in Settings, General, Session notifications.',
  'tour.shortcuts': '{keys} lists the keyboard shortcuts.',
  'tour.continue': 'Continue',
  'connect.title': 'Connect your account',
  'connect.detected': 'Claude Code login detected on this machine.',
  'connect.notDetected': 'No Claude Code login found yet.',
  'connect.useClaudeCode': 'Use my Claude Code account',
  'connect.detectedChip': 'Detected',
  'connect.claudeCodeDesc': 'Terminals and background tasks reuse the CLI login, so no API key is needed.',
  'connect.claudeCodeHint': 'Claude Code must be installed first: `npm i -g @anthropic-ai/claude-code`. Then run `claude` once, log in and click Re-check. If you only use Codex or Antigravity, click Skip and set them up from Accounts.',
  'connect.useApiKey': 'Use an API key',
  'connect.savedChip': 'Saved',
  'connect.apiKeyDesc': 'Stored encrypted in your OS keychain. Terminals and background tasks (standup, planner assist) use it.',
  'connect.apiKeyPlain': "This machine has no keyring, so the key is stored unencrypted in Argos's data folder. Install or unlock gnome-keyring or KWallet to protect it.",
  'connect.recheck': 'Re-check',
  'connect.skip': 'Skip',
  'connect.start': 'Start using Argos',
  'connect.continue': 'Connect to continue'
} satisfies Record<string, string>
