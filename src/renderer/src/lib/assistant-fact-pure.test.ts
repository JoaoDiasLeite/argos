import { describe, expect, it } from 'vitest'
import { FACT_MAX, clipFact, factIntent } from './assistant-fact-pure'

describe('factIntent', () => {
  it('matches the English and Portuguese patterns, any case', () => {
    expect(factIntent('Remember that my VPN is on port 1194')).toBe('my VPN is on port 1194')
    expect(factIntent('  REMEMBER   THAT x ')).toBe('x')
    expect(factIntent('lembra-te que o servidor é o srv1')).toBe('o servidor é o srv1')
    expect(factIntent('Lembra-te de que prefiro respostas curtas')).toBe('prefiro respostas curtas')
    expect(factIntent('memoriza que a sexta é dia de deploy')).toBe('a sexta é dia de deploy')
    expect(factIntent('Não te esqueças que o cliente X usa SAML')).toBe('o cliente X usa SAML')
    expect(factIntent('nao te esquecas de que sim')).toBe('sim')
  })
  it('does not match mid-sentence, or with nothing after', () => {
    expect(factIntent('please remember that I like tea')).toBeNull()
    expect(factIntent('what should I remember that day?')).toBeNull()
    expect(factIntent('remember that')).toBeNull()
    expect(factIntent('remember that   ')).toBeNull()
    expect(factIntent('remembered that x')).toBeNull()
    expect(factIntent('')).toBeNull()
  })
  it('clips to one line of at most 200 characters', () => {
    const text = factIntent(`remember that ${'a'.repeat(300)}`)
    expect(text).toHaveLength(FACT_MAX)
    expect(factIntent('remember that a\nb\n\nc')).toBe('a b c')
  })
})

describe('clipFact', () => {
  it('collapses whitespace and trims', () => {
    expect(clipFact('  a \t b\n')).toBe('a b')
  })
})
