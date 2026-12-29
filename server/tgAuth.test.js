import { describe, it, expect } from 'vitest'
import { createHmac } from 'crypto'
import { DatabaseSync } from 'node:sqlite'
import { verifyInitData, createTgLinks } from './tgAuth.js'

const TOKEN = '123:abc'
function sign(fields, token = TOKEN) {
  const check = Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort().join('\n')
  const secret = createHmac('sha256', 'WebAppData').update(token).digest()
  const hash = createHmac('sha256', secret).update(check).digest('hex')
  return new URLSearchParams({ ...fields, hash }).toString()
}
const NOW = 1_800_000_000_000
const fields = { auth_date: String(NOW / 1000 - 60), query_id: 'q1', user: JSON.stringify({ id: 42, first_name: 'Ann' }) }

describe('telegram initData', () => {
  it('accepts data signed with the bot token', () => {
    expect(verifyInitData(sign(fields), TOKEN, NOW)).toBe('42')
  })
  it('rejects tampering, another bot, stale data and junk', () => {
    const forged = sign(fields).replace('%22id%22%3A42', '%22id%22%3A43')
    expect(verifyInitData(forged, TOKEN, NOW)).toBeNull()
    expect(verifyInitData(sign(fields, 'other'), TOKEN, NOW)).toBeNull()
    expect(verifyInitData(sign(fields), TOKEN, NOW + 31 * 86400_000)).toBeNull()
    expect(verifyInitData('hash=zz', TOKEN, NOW)).toBeNull()
    expect(verifyInitData(null, TOKEN, NOW)).toBeNull()
    expect(verifyInitData(sign(fields), '', NOW)).toBeNull()
  })
})

describe('telegram links', () => {
  it('the first device keeps its id, later ones adopt it', () => {
    const links = createTgLinks(new DatabaseSync(':memory:'))
    expect(links.link('42', 'phoneid123')).toBe('phoneid123')
    expect(links.link('42', 'desktopid1')).toBe('phoneid123')
    expect(links.link('7', 'desktopid1')).toBe('desktopid1')
  })
})
