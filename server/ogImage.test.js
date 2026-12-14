import { describe, it, expect } from 'vitest'
import { challengeCard, decodePng } from './ogImage.js'
import { createDailyService, challengeCode } from './daily/service.js'

describe('beat-my-score card', () => {
  it('is a 1200×630 PNG for a win and for a day not cleared', () => {
    for (const r of [{ number: 15, best: 142, log: 'xxw' }, { number: 7, best: null, log: 'xxxxx' }]) {
      const img = decodePng(challengeCard(r))
      expect([img.width, img.height]).toEqual([1200, 630])
    }
  })
})

describe('share-link code', () => {
  it('finds the player by code and never by the raw id', () => {
    const daily = createDailyService({ autoBuild: false, log: () => {} })
    daily.record('2026-12-12', 'vid-abc', 'Kirill', { won: true, score: 120, spent: 10, moves: 9 })
    const code = challengeCode('vid-abc')
    expect(code).toMatch(/^[\w-]{8}$/)
    expect(daily.challenge('2026-12-12', code)).toMatchObject({ number: 13, name: 'Kirill', best: 120, log: 'w' })
    expect(daily.challenge('2026-12-12', 'vid-abc')).toBeNull()
    expect(daily.challenge('2026-12-12', 'AAAAAAAA')).toBeNull()
  })
})
