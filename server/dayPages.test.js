import { describe, it, expect } from 'vitest'
import { dayPage, daysPage, sitemap } from './dayPages.js'

const spec = {
  board: { id: 'wideFront', rows: 6, cols: 8, blockedCells: ['c3'] }, playerColor: 'white', budget: 57, speedMult: 2,
  enemy: { placed: { d6: 'king', e6: 'bishop', d5: 'pawn' } }, mods: [{ id: 'cardBan', cards: ['freeze', 'shield'] }, { id: 'blitz' }],
}

describe('day pages', () => {
  it('describe the day in English, with no army of any player', () => {
    const html = dayPage({ key: '2026-12-13', number: 14, spec, players: 3, finishers: 2, best: 101, today: '2026-12-14' })
    expect(html).toContain('<title>Mischess #14 — daily chess puzzle for December 13, 2026</title>')
    expect(html).toContain('Banned: Freeze Mine, Shield')
    expect(html).toContain('Best score <b>101</b>')
    expect(html).toContain('href="/day/15"')
    expect(html).not.toMatch(/\{[a-z]+\}/) // no unfilled placeholders
  })
  it('list every day and put them in the sitemap', () => {
    expect(daysPage([{ key: '2026-12-14', number: 15, players: 1, best: 140 }])).toContain('href="/day/15"')
    expect(sitemap([1, 2])).toContain('<loc>https://mischess.com/day/2</loc>')
  })
})
