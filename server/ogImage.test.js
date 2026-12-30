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

describe("today's board card", () => {
  it('draws any board shape as a 1200×630 PNG, either side to move', async () => {
    const { dayCard } = await import('./ogImage.js')
    const spec = n => ({ number: 37, board: { rows: n, cols: n === 8 ? 6 : n, blockedCells: ['c4'] }, enemy: { placed: { a5: 'king', b5: 'pawn' } }, neutral: ['d3'] })
    for (const n of [5, 6, 7, 8]) for (const player of ['white', 'black']) {
      const png = dayCard(spec(n), { player, enemy: player === 'white' ? 'black' : 'white' })
      expect(png.subarray(1, 4).toString()).toBe('PNG')
      expect(png.readUInt32BE(16)).toBe(1200)
      expect(png.readUInt32BE(20)).toBe(630)
    }
  })
})

describe('jpeg cards', () => {
  it('encodes a baseline JPEG with the right size', async () => {
    const { encodeJpeg } = await import('./jpeg.js')
    const px = Buffer.alloc(20 * 13 * 4, 200)
    const j = encodeJpeg({ width: 20, height: 13, px })
    expect([j[0], j[1], j.at(-2), j.at(-1)]).toEqual([0xff, 0xd8, 0xff, 0xd9])
    const sof = j.indexOf(Buffer.from([0xff, 0xc0]))
    expect(j.readUInt16BE(sof + 5)).toBe(13)
    expect(j.readUInt16BE(sof + 7)).toBe(20)
  })
})
