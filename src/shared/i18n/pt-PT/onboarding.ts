import type en from '../en/onboarding'

const onboarding: Record<keyof typeof en, string> = {
  'welcome.title': 'Bem-vindo ao Argos',
  'welcome.body': 'Um espaço de trabalho para o Claude Code, o Codex e o Antigravity: os respetivos terminais, os teus projetos, a utilização e os servidores e as distribuições WSL, tudo num só lugar.',
  'welcome.more': 'Em Servidores, as Intervenções deixam um agente investigar um servidor por ti, só a ler e com cada comando registado. O idioma e o aspeto estão nas Definições.',
  'welcome.getStarted': 'Começar',
  'tour.title': 'Vale a pena saber',
  'tour.interventions': 'Intervenções: adiciona um servidor em Servidores e começa um despiste nele. O despiste só lê, cada comando fica registado e não é preciso instalar nada no servidor.',
  'tour.runbooks': 'Runbooks: os procedimentos da tua equipa, cada um numa pasta com RUNBOOK.md e policy.json. Escolhe a pasta que os guarda em Definições, Intervenções.',
  'tour.notifications': 'Notificações: o Claude Code pode avisar-te quando um chat precisa de ti. Liga-as em Definições, Geral, Notificações de sessão.',
  'tour.shortcuts': '{keys} mostra os atalhos de teclado.',
  'tour.continue': 'Continuar',
  'connect.title': 'Liga a tua conta',
  'connect.detected': 'Foi detetado um início de sessão do Claude Code nesta máquina.',
  'connect.notDetected': 'Ainda não foi encontrado nenhum início de sessão do Claude Code.',
  'connect.useClaudeCode': 'Utilizar a minha conta Claude Code',
  'connect.detectedChip': 'Detetado',
  'connect.claudeCodeDesc': 'Os terminais e as tarefas em segundo plano reutilizam o início de sessão da CLI, sem necessidade de chave de API.',
  'connect.claudeCodeHint': 'O Claude Code tem de estar instalado primeiro: `npm i -g @anthropic-ai/claude-code`. Depois executa `claude` uma vez, inicia sessão e clica em Verificar novamente. Se só usas o Codex ou o Antigravity, clica em Ignorar e configura-os em Contas.',
  'connect.useApiKey': 'Utilizar uma chave de API',
  'connect.savedChip': 'Guardada',
  'connect.apiKeyDesc': 'Guardada encriptada no porta-chaves do sistema operativo. Os terminais e as tarefas em segundo plano (standup, assistente do planeador) utilizam-na.',
  'connect.apiKeyPlain': 'Esta máquina não tem porta-chaves, por isso a chave fica guardada sem cifra na pasta de dados do Argos. Instala ou desbloqueia o gnome-keyring ou o KWallet para a proteger.',
  'connect.recheck': 'Verificar novamente',
  'connect.skip': 'Ignorar',
  'connect.start': 'Começar a utilizar o Argos',
  'connect.continue': 'Liga-te para continuar'
}

export default onboarding
