import { describe, it, expect } from 'vitest'
import { MAX_KEY_PASSPHRASE, keyGenProblem, passphraseToSend } from './ssh-key-gen-pure'

describe('keyGenProblem', () => {
  it('needs a file name', () => {
    expect(keyGenProblem({ name: '  ', passphrase: '', confirm: '' })).toBe('noName')
  })

  it('takes no passphrase without asking for a confirmation', () => {
    expect(keyGenProblem({ name: 'id_new', passphrase: '', confirm: '' })).toBeNull()
    expect(keyGenProblem({ name: 'id_new', passphrase: '', confirm: 'left over' })).toBeNull()
  })

  it('takes a passphrase only when the confirmation matches it exactly', () => {
    expect(keyGenProblem({ name: 'id_new', passphrase: 'pass word', confirm: '' })).toBe('mismatch')
    expect(keyGenProblem({ name: 'id_new', passphrase: 'pass word', confirm: 'pass word ' })).toBe('mismatch')
    expect(keyGenProblem({ name: 'id_new', passphrase: 'pass word', confirm: 'Pass word' })).toBe('mismatch')
    expect(keyGenProblem({ name: 'id_new', passphrase: ' pass word ', confirm: ' pass word ' })).toBeNull()
  })

  it('refuses a passphrase longer than main takes', () => {
    const long = 'x'.repeat(MAX_KEY_PASSPHRASE + 1)
    expect(keyGenProblem({ name: 'id_new', passphrase: long, confirm: long })).toBe('tooLong')
    const max = 'x'.repeat(MAX_KEY_PASSPHRASE)
    expect(keyGenProblem({ name: 'id_new', passphrase: max, confirm: max })).toBeNull()
  })
})

describe('passphraseToSend', () => {
  it('sends nothing for an empty passphrase and the rest exactly as typed', () => {
    expect(passphraseToSend('')).toBeUndefined()
    expect(passphraseToSend(' a b ')).toBe(' a b ')
  })
})
