import { describe, it, expect } from 'vitest'
import { en } from './en'
import { ptPT } from './pt-PT'

// One word for each thing the app talks about, in both languages:
//   - the object is a server (servidor), in an area called Servers (Servidores);
//   - the ops area is Interventions (Intervenções), and what runs there is an intervention.
// These words have been dropped from visible text, and this test keeps them from coming back.
// It reads the values only: key names and {placeholders} are code and are not checked.

interface Rule {
  name: string
  pattern: RegExp
}

const EN_RULES: Rule[] = [
  { name: 'host', pattern: /\bhosts?\b/i },
  { name: 'target', pattern: /\btargets?\b/i },
  { name: 'operation', pattern: /\boperations?\b/i },
  { name: 'ops', pattern: /\bops\b/i },
  { name: 'Remote & WSL (the area is Servers)', pattern: /\bremote ?& ?wsl\b/i }
]

const PT_RULES: Rule[] = [
  { name: 'anfitrião', pattern: /anfitri/i },
  { name: 'destino', pattern: /\bdestinos?\b/i },
  { name: 'alvo', pattern: /\balvos?\b/i },
  { name: 'host', pattern: /\bhosts?\b/i },
  { name: 'operação', pattern: /\bopera[cç](ão|ões|ao|oes)\b/i },
  { name: 'ops', pattern: /\bops\b/i },
  { name: 'Remoto e WSL (a área é Servidores)', pattern: /\bremoto e wsl\b/i }
]

// Exceptions are per key and per literal fragment, never a wider pattern. Each fragment is
// removed from the value before the rules run, and each one says why it stays.
const EN_ALLOWED: Record<string, { fragments: string[]; why: string }> = {
  'runbook.policy.hosts.notObject': { fragments: ['hosts must'], why: 'names the `hosts` field of policy.json' },
  'runbook.policy.hosts.empty': { fragments: ['hosts must'], why: 'names the `hosts` field of policy.json' },
  'runbook.policy.rule.hostsNotArray': { fragments: ['.hosts'], why: 'names the `hosts` field of policy.json' },
  'runbook.policy.rule.hostsEmpty': { fragments: ['.hosts'], why: 'names the `hosts` field of policy.json' },
  'runbook.policy.rule.hostsUnknown': { fragments: ['.hosts', 'policy.hosts'], why: 'names the `hosts` field of policy.json' },
  'projects.actions.move.crossVolume': { fragments: ['a different operation'], why: 'a file copy is not an intervention' },
  'runbook.policy.hosts.groupInvalid': { fragments: ['hosts.'], why: 'names the `hosts` field of policy.json' }
}

const PT_ALLOWED: Record<string, { fragments: string[]; why: string }> = {
  'runbook.policy.hosts.notObject': { fragments: ['hosts tem'], why: 'names the `hosts` field of policy.json' },
  'runbook.policy.hosts.empty': { fragments: ['hosts tem'], why: 'names the `hosts` field of policy.json' },
  'runbook.policy.rule.hostsNotArray': { fragments: ['.hosts'], why: 'names the `hosts` field of policy.json' },
  'runbook.policy.rule.hostsEmpty': { fragments: ['.hosts'], why: 'names the `hosts` field of policy.json' },
  'runbook.policy.rule.hostsUnknown': { fragments: ['.hosts', 'policy.hosts'], why: 'names the `hosts` field of policy.json' },
  'projects.actions.move.invalidTarget': { fragments: ['destino'], why: 'the folder a project is moved to, not a server' },
  'projects.actions.move.targetExists': { fragments: ['operação'], why: 'a folder move, not an intervention' },
  'projects.actions.move.noParent': { fragments: ['destino'], why: 'the folder a project is moved to, not a server' },
  'projects.actions.move.crossVolume': { fragments: ['destino', 'operação'], why: 'a folder move, not an intervention' },
  'projects.actions.move.siblingDone': { fragments: ['destino'], why: 'the folder a project is moved to, not a server' },
  'projects.actions.move.browseNote': { fragments: ['destino'], why: 'the folder a project is moved to, not a server' },
  'runbook.policy.hosts.groupInvalid': { fragments: ['hosts.'], why: 'names the `hosts` field of policy.json' }
}

const strip = (value: string, fragments: string[] = []): string => {
  let out = value.replace(/\{\w+\}/g, '')
  for (const f of fragments) out = out.split(f).join('')
  return out
}

function violations(dict: Record<string, string>, rules: Rule[], allowed: typeof EN_ALLOWED): string[] {
  const found: string[] = []
  for (const [key, value] of Object.entries(dict)) {
    const text = strip(value, allowed[key]?.fragments)
    for (const rule of rules) {
      if (rule.pattern.test(text)) found.push(`${key}: "${rule.name}" in "${value}"`)
    }
  }
  return found
}

describe('glossary', () => {
  it('English text says server and intervention, never host, target or operation', () => {
    expect(violations(en, EN_RULES, EN_ALLOWED)).toEqual([])
  })

  it('pt-PT text says servidor and intervenção, never anfitrião, destino or operação', () => {
    expect(violations(ptPT, PT_RULES, PT_ALLOWED)).toEqual([])
  })

  it('names the two areas the same way everywhere they are named', () => {
    expect(en['app.views.remote']).toBe('Servers')
    expect(en['app.views.remoteMac']).toBe('Servers')
    expect(en['sidebar.nav.servers']).toBe('Servers')
    expect(en['app.views.ops']).toBe('Interventions')
    expect(en['settings.section.ops']).toBe('Interventions')
    expect(ptPT['app.views.remote']).toBe('Servidores')
    expect(ptPT['app.views.remoteMac']).toBe('Servidores')
    expect(ptPT['sidebar.nav.servers']).toBe('Servidores')
    expect(ptPT['app.views.ops']).toBe('Intervenções')
    expect(ptPT['settings.section.ops']).toBe('Intervenções')
  })

  it('keeps every exception pointing at a key that still exists and still needs it', () => {
    for (const [key, allowed] of Object.entries(EN_ALLOWED)) {
      expect(key in en, `en ${key}`).toBe(true)
      expect((en as Record<string, string>)[key], `en ${key}`).toContain(allowed.fragments[0])
    }
    for (const [key, allowed] of Object.entries(PT_ALLOWED)) {
      expect(key in ptPT, `pt-PT ${key}`).toBe(true)
      expect((ptPT as Record<string, string>)[key], `pt-PT ${key}`).toContain(allowed.fragments[0])
    }
  })

  it('catches a word that comes back', () => {
    expect(violations({ a: 'Add an SSH host' }, EN_RULES, {})).toHaveLength(1)
    expect(violations({ a: 'Escolhe um anfitrião' }, PT_RULES, {})).toHaveLength(1)
    expect(violations({ a: 'O registo de operações' }, PT_RULES, {})).toHaveLength(1)
    expect(violations({ a: 'Pick a {host}' }, EN_RULES, {})).toEqual([])
    expect(violations({ a: 'known_hosts and hostname' }, EN_RULES, {})).toEqual([])
  })
})
