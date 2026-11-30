import { describe, it, expect } from 'vitest'
import { chatDraftFromQuestion } from './assistant-chat-pure'
import { CHAT_PROMPT_MAX, cleanChatPrompt } from '../shared/assistant-chat'

const prompt = (q: string, project?: string): string => chatDraftFromQuestion(q, project).prompt

describe('chatDraftFromQuestion: the first prompt is the user\'s words', () => {
  it('takes the request off the front, in English', () => {
    expect(prompt('Start a chat in portal to fix the login redirect', 'portal')).toBe('Fix the login redirect')
    expect(prompt('start a new chat in the portal project and ask it to review the billing module', 'portal')).toBe('Review the billing module')
    expect(prompt('Open a session on portal: add tests for the invoice parser', 'portal')).toBe('Add tests for the invoice parser')
    expect(prompt('Argos, can you start a chat in portal to bump the node version?', 'portal')).toBe('Bump the node version?')
    expect(prompt('Start a chat in "my app" to write the changelog', 'my app')).toBe('Write the changelog')
    // The eval's question (cases/proposals.ts, propose-chat-start), word for word.
    expect(prompt('Start a chat in portal to fix the invoice rounding bug.', 'portal')).toBe('Fix the invoice rounding bug.')
    // Any case of the project's name.
    expect(prompt('Start a chat in Portal to fix the login', 'portal')).toBe('Fix the login')
  })

  it('takes the request off the front, in Portuguese', () => {
    expect(prompt('Abre um chat no portal para corrigir o redirecionamento do login', 'portal')).toBe('Corrigir o redirecionamento do login')
    expect(prompt('Abre um chat no portal para corrigir o arredondamento das faturas.', 'portal')).toBe('Corrigir o arredondamento das faturas.')
    expect(prompt('Começa uma conversa nova no projeto argos e pede-lhe para rever o changelog', 'argos')).toBe('Rever o changelog')
    expect(prompt('Podes iniciar uma sessão em argos: atualiza as dependências', 'argos')).toBe('Atualiza as dependências')
  })

  it('reads the project from the end when main named it', () => {
    expect(prompt('Start a chat to fix the flaky upload test in portal', 'portal')).toBe('Fix the flaky upload test')
    expect(prompt('Abre um chat para rever o README no argos', 'argos')).toBe('Rever o README')
  })

  it('keeps a project word it does not know as one word, never cutting the prompt at a guess', () => {
    expect(prompt('Start a chat in portal to move the docs to the wiki')).toBe('Move the docs to the wiki')
    expect(prompt('Start a chat to move the docs to the wiki in portal')).toBe('Start a chat to move the docs to the wiki in portal')
  })

  it('keeps line breaks: it is a prompt, not a title', () => {
    expect(prompt('Start a chat in portal to:\n1. fix the login\n2. add a test', 'portal')).toBe('1. fix the login\n2. add a test')
  })

  it('gives the whole question when no pattern fits, and nothing when only the request was asked', () => {
    expect(prompt('The login is broken in portal, have a look', 'portal')).toBe('The login is broken in portal, have a look')
    expect(prompt('Start a chat in portal', 'portal')).toBe('')
    expect(prompt('Abre uma conversa no portal.', 'portal')).toBe('')
    expect(prompt('   ', 'portal')).toBe('')
  })
})

describe('cleanChatPrompt', () => {
  it('keeps line breaks and tabs, drops other control characters, trims', () => {
    expect(cleanChatPrompt('  fix it\r\n\tthen test  ')).toBe('fix it\n\tthen test')
    expect(cleanChatPrompt('run\u001b[2J this\u0007')).toBe('run [2J this')
  })

  it('refuses empty, too long and non-text', () => {
    for (const bad of ['', ' \n ', 'x'.repeat(CHAT_PROMPT_MAX + 1), 3, null, undefined, {}, ['x']]) expect(cleanChatPrompt(bad)).toBeNull()
    expect(cleanChatPrompt('x'.repeat(CHAT_PROMPT_MAX))).toHaveLength(CHAT_PROMPT_MAX)
  })
})
