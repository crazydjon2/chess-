import { describe, it, expect } from 'vitest'
import { appLink, TG_APP_URL, IN_TELEGRAM } from './telegram'

describe('telegram mini app', () => {
  it('links back into the app, with the day and code when there is a result', () => {
    expect(appLink(30, 'abcdefgh')).toBe(`${TG_APP_URL}?startapp=30_abcdefgh`)
    expect(appLink(30, null)).toBe(TG_APP_URL)
  })

  it('stays off outside Telegram', () => {
    expect(IN_TELEGRAM).toBe(false)
  })
})
