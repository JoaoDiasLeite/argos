import { describe, it, expect } from 'vitest'
import { changeRule, readRules } from './project-rules-pure'
import { isRuleText } from '../shared/project-rules'

describe('readRules', () => {
  it('lists the rules of each kind, once each', () => {
    const text = '{"permissions":{"allow":["Bash(npm test *)","Read","Read"],"deny":["WebFetch"],"defaultMode":"plan"}}'
    expect(readRules(text, true)).toEqual([
      { kind: 'allow', text: 'Bash(npm test *)', shared: true },
      { kind: 'allow', text: 'Read', shared: true },
      { kind: 'deny', text: 'WebFetch', shared: true }
    ])
  })

  it('finds none in a file that is empty or has other settings only', () => {
    expect(readRules('', false)).toEqual([])
    expect(readRules('\uFEFF{"model":"opus"}', false)).toEqual([])
  })

  it.each(['{ // note\n}', '[]', '{"permissions":[]}', '{"permissions":{"allow":"Read"}}'])('refuses %s', (text) => {
    expect(() => readRules(text, false)).toThrow()
    expect(() => changeRule(text, 'allow', 'Read', true)).toThrow()
  })
})

describe('changeRule', () => {
  it('starts a file', () => {
    expect(changeRule('', 'allow', 'Read', true)).toBe('{\n  "permissions": {\n    "allow": [\n      "Read"\n    ]\n  }\n}\n')
  })

  it('leaves all else as it was: other settings, entries, indentation and line ends', () => {
    const text = '{\r\n\t"model": "opus",\r\n\t"permissions": {\r\n\t\t"defaultMode": "plan",\r\n\t\t"allow": [\r\n\t\t\t"Read",\r\n\t\t\t7\r\n\t\t]\r\n\t}\r\n}\r\n'
    const added = changeRule(text, 'allow', 'Edit(src/**)', true)
    expect(added).toBe(text.replace('\t7\r\n', '\t7,\r\n\t\t\t"Edit(src/**)"\r\n'))
    expect(changeRule(added, 'allow', 'Edit(src/**)', false)).toBe(text)
  })

  it('does not touch a file that already says so', () => {
    const text = '{"permissions":{"allow":["Read"]}}'
    expect(changeRule(text, 'allow', 'Read', true)).toBe(text)
    expect(changeRule(text, 'deny', 'Read', false)).toBe(text)
  })
})

describe('isRuleText', () => {
  it.each(['Bash', 'Bash(npm test *)', 'Edit(src/**)', 'WebFetch(domain:example.com)', 'mcp__github__*', 'mcp__a-b.c'])('takes %s', (r) => expect(isRuleText(r)).toBe(true))
  it.each(['', 'npm test', 'Bash(', 'Bash()', '(x)', 'Bash(x) y'])('refuses "%s"', (r) => expect(isRuleText(r)).toBe(false))
})
