import { describe, expect, it } from 'vitest'
import { toParams } from '../../src/main/clive'

describe('what the page may ask CLIVE', () => {
  it('passes on a chat, an approval and a yes or no', () => {
    expect(toParams({ op: 'state' })).toEqual({ op: 'state', params: {} })
    expect(toParams({ op: 'submit', message: 'hi' })).toEqual({ op: 'submit', params: { message: 'hi', conversation: '' } })
    expect(toParams({ op: 'approve', id: 'a', version: 2 })).toEqual({ op: 'approve', params: { id: 'a', version: 2 } })
    expect(toParams({ op: 'confirm', id: 'a:1:0', approved: false })?.params).toEqual({ id: 'a:1:0', approved: false })
    expect(toParams({ op: 'view', conversation: '' })?.params).toEqual({ conversation: '' })
  })
  it('refuses setup, access and anything else CLIVE can do, and badly formed chat', () => {
    for (const op of ['configure', 'access_set', 'settings', 'mail_account_add', 'draft_add', 'usage_clear', 'validate', '', undefined]) expect(toParams({ op })).toBeNull()
    expect(toParams({ op: 'submit', message: '' })).toBeNull()
    expect(toParams({ op: 'submit', message: 'x'.repeat(8001) })).toBeNull()
    expect(toParams({ op: 'approve', id: 'a', version: '2' })).toBeNull()
    expect(toParams({ op: 'confirm', id: 'a', approved: 'yes' })).toBeNull()
    expect(toParams({ op: 'delete', conversation: '' })).toBeNull()
    expect(toParams(null)).toBeNull()
  })
})
