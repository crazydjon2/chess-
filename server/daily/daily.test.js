import { describe, it, expect } from 'vitest'
import { GENERATOR_VERSION, generateCandidate, withBudget, enemyValue, MOD_IDS, modsFor, modGroup, themeFor } from './generate.js'
import { createDailyService, streakOf, streakInfo } from './service.js'
import { createDailyMatch, tryDraftPick, tryDraftDone, applyRoundResult } from '../matchEngine.js'
import { createDailyDraft, createDailyBattle, dailyScore, dailyPoints, dayNumber, SPEED_PAR } from '../../client/src/game/daily.js'
import { nextItemCost, submitPick } from '../../client/src/game/draftEngine.js'
import { publicDailySpec } from '../rooms.js'

const KEYS = Array.from({ length: 40 }, (_, i) => new Date(Date.UTC(2026, 11, 1 + i)).toISOString().slice(0, 10))

function day(overrides = {}) {
  return { ...withBudget(generateCandidate('2026-12-01'), 1.2), ...overrides }
}

describe('daily generator', () => {
  it('is deterministic per (day, attempt)', () => {
    expect(generateCandidate('2026-12-05')).toEqual(generateCandidate('2026-12-05'))
    expect(generateCandidate('2026-12-05', 1)).not.toEqual(generateCandidate('2026-12-05'))
  })

  it('produces sane days: king on the enemy home ranks, 1–2 mods, no blocked/occupied overlap', () => {
    for (const k of KEYS) {
      const d = generateCandidate(k)
      const { rows, cols, blockedCells } = d.board
      const blocked = new Set(blockedCells)
      const enemy = Object.entries(d.enemy.placed)
      expect(enemy.filter(([, t]) => t === 'king')).toHaveLength(1)
      for (const [sq] of enemy) {
        expect(parseInt(sq.slice(1))).toBeGreaterThanOrEqual(rows - 1)
        expect(sq.charCodeAt(0) - 97).toBeLessThan(cols)
        expect(blocked.has(sq)).toBe(false)
      }
      expect(d.mods.length).toBeGreaterThanOrEqual(1)
      expect(d.mods.length).toBeLessThanOrEqual(2)
      for (const sq of [...d.neutral, ...d.mines]) {
        expect(blocked.has(sq)).toBe(false)
        expect(d.enemy.placed[sq]).toBeUndefined()
      }
      expect(d.enemyValue).toBe(enemyValue(d))
      expect(d.banned.cards.some(c => d.freeCards.includes(c))).toBe(false)
    }
  })
})

describe('daily variety', () => {
  const days = n => Array.from({ length: n }, (_, i) => new Date(Date.UTC(2026, 11, 1 + i)).toISOString().slice(0, 10))

  it('deals every modifier evenly and never repeats one from yesterday', () => {
    const seen = Object.fromEntries(MOD_IDS.map(m => [m, 0]))
    let prev = []
    for (const k of days(MOD_IDS.length * 10)) {
      const ids = modsFor(k)
      expect(ids.length === 1 || modGroup(ids[0]) !== modGroup(ids[1])).toBe(true)
      for (const id of ids) { seen[id]++; expect(prev).not.toContain(id) }
      prev = ids
    }
    const counts = Object.values(seen)
    expect(Math.min(...counts)).toBeGreaterThan(Math.max(...counts) * 0.55)
  })

  it('never gives the same enemy theme two days running', () => {
    const ks = days(200)
    for (let i = 1; i < ks.length; i++) expect(themeFor(ks[i])).not.toBe(themeFor(ks[i - 1]))
  })

  it('the battle carries armor, the player\'s mines and blitz', () => {
    const base = day()
    const enemySq = Object.keys(base.enemy.placed).filter(s => base.enemy.placed[s] !== 'king')
    const spec = { ...base, enemyArmor: [enemySq[0]], playerMines: ['c3'], speedMult: 2, mines: [] }
    const ds = createDailyDraft(spec, 0)
    const gs = createDailyBattle(spec, { ...ds, placed: { ...ds.placed, white: { a1: 'king' } } }, 0)
    expect(gs.pieces[enemySq[0]].hp).toBe(2)
    if (!gs.pieces.c3) expect(gs.mines).toContainEqual({ owner: 'white', square: 'c3' })
    expect(dailyPoints(spec, 0, 10)).toBe(spec.budget + (SPEED_PAR - 10) * 2)
  })
})

describe('daily recruit rules', () => {
  it('applies day prices, bans and free cards', () => {
    const spec = day({
      prices: { pawn: 4, knight: 5, bishop: 9, rook: 17, queen: 28 },
      banned: { pieces: ['queen'], cards: ['meteor'] },
      freeCards: ['shield'],
    })
    const ds = createDailyDraft(spec, 0)
    expect(ds.budgets.white).toBe(spec.budget)
    expect(ds.done.black).toBe(true)
    expect(ds.picks.white.cards).toEqual(['shield'])
    expect(nextItemCost(ds, 'white', { kind: 'piece', pieceType: 'knight' })).toBe(5)
    expect(nextItemCost(ds, 'white', { kind: 'piece', pieceType: 'queen' })).toBe(Infinity)
    expect(nextItemCost(ds, 'white', { kind: 'card', cardId: 'meteor' })).toBe(Infinity)
    // the gifted shield isn't a "copy bought" — the first bought one is full price
    expect(nextItemCost(ds, 'white', { kind: 'card', cardId: 'shield' })).toBe(spec.cardCosts.shield)
    const withKing = submitPick(ds, 'white', { kind: 'piece', pieceType: 'king', square: 'a1' }, 0).draftState
    expect(submitPick(withKing, 'white', { kind: 'card', cardId: 'meteor' }, 0).error).toBe('err.badItem')
  })

  it('the battle carries the day extras', () => {
    const spec = day({ neutral: ['a4'], mines: ['b5'], enemyKingShield: true, enemyFirst: true })
    const ds = createDailyDraft(spec, 0)
    const gs = createDailyBattle(spec, { ...ds, placed: { ...ds.placed, white: { a1: 'king' } } }, 0)
    expect(gs.turn).toBe('black')
    if (!spec.enemy.placed.a4) expect(gs.pieces.a4).toMatchObject({ type: 'barricade', color: 'neutral' })
    expect(gs.mines).toEqual(spec.enemy.placed.b5 ? [] : [{ owner: 'black', square: 'b5' }])
    const k = Object.values(gs.pieces).find(p => p.type === 'king' && p.color === 'black')
    expect(k.hp).toBe(2)
    expect(gs.timers).toBe(null)
  })

  it('hides mines from the public spec', () => {
    const pub = publicDailySpec(day({ mines: ['b5', 'c5'] }))
    expect(pub.mines).toBeUndefined()
    expect(pub.mineCount).toBe(2)
  })
})

describe('daily match', () => {
  it('runs recruit → battle → match over with a score', () => {
    const spec = day()
    let m = createDailyMatch(spec, 0)
    m = tryDraftPick(m, 'white', { kind: 'piece', pieceType: 'king', square: 'a1' }, 0).match
    m = tryDraftPick(m, 'white', { kind: 'piece', pieceType: 'pawn', square: 'b2' }, 0).match
    m = tryDraftDone(m, 'white', 0).match
    expect(m.phase).toBe('battle')
    const gs = { ...m.gameState, moveHistory: [
      { from: 'b2', to: 'b3', piece: { type: 'pawn', color: 'white' } },
      { from: 'a7', to: 'a6', piece: { type: 'pawn', color: 'black' } },
      { from: null, to: 'c3', piece: null, captured: { type: 'pawn', color: 'black' }, cause: 'meteor' },
    ] }
    const over = applyRoundResult({ ...m, gameState: gs }, { type: 'king_captured', winner: 'white', loser: 'black' })
    expect(over.phase).toBe('match_over')
    expect(over.dailyResult).toEqual({ won: true, spent: 4, moves: 1, score: spec.budget - 4 + SPEED_PAR - 1 })
    const lost = applyRoundResult({ ...m, gameState: gs }, { type: 'surrender', winner: 'black', loser: 'white' })
    expect(lost.dailyResult.won).toBe(false)
    expect(lost.dailyResult.score).toBe(null)
  })

  it('a draw scores nothing', () => {
    expect(dailyScore(day(), null, { moveHistory: [] }, { type: 'draw' }).score).toBe(null)
  })
})

describe('daily service', () => {
  const fake = { build: async key => ({ ...day(), id: key }), log: () => {} }

  it('builds a day once and serves it', async () => {
    let calls = 0
    const svc = createDailyService({ build: async key => { calls++; return { ...day(), id: key } }, log: () => {} })
    const now = Date.parse('2026-12-03T10:00:00Z')
    expect(svc.today(now)).toBe(null)
    await svc.ensure('2026-12-03')
    await svc.ensure('2026-12-03')
    expect(calls).toBe(1)
    expect(svc.today(now).number).toBe(dayNumber('2026-12-03'))
  })

  it('never builds on its own with autoBuild off (DAILY=off)', async () => {
    let calls = 0
    const svc = createDailyService({ build: async key => { calls++; return { ...day(), id: key } }, log: () => {}, autoBuild: false })
    expect(svc.today(Date.parse('2026-12-03T10:00:00Z'))).toBe(null)
    await Promise.resolve()
    expect(calls).toBe(0)
  })

  it('a failed build doesn\'t block the next one', async () => {
    let n = 0
    const svc = createDailyService({ build: async key => { if (n++ === 0) throw new Error('worker died'); return { ...day(), id: key } }, log: () => {} })
    await expect(svc.ensure('2026-12-03')).rejects.toThrow('worker died')
    await expect(svc.ensure('2026-12-04')).resolves.toMatchObject({ id: '2026-12-04' })
  })

  it('rebuilds future days of an older generator, never today', async () => {
    let v = GENERATOR_VERSION - 1
    const svc = createDailyService({ build: async key => ({ ...day(), id: key, v }), log: () => {} })
    const now = Date.parse('2026-12-03T10:00:00Z')
    await svc.ensure('2026-12-03')
    await svc.ensure('2026-12-04')
    v = GENERATOR_VERSION
    svc.ensureAhead(now)
    expect((await svc.ensure('2026-12-04')).v).toBe(GENERATOR_VERSION)
    expect(svc.today(now).v).toBe(GENERATOR_VERSION - 1)
  })

  it('keeps each player\'s best and ranks more points first', () => {
    const svc = createDailyService(fake)
    const k = '2026-12-03'
    svc.record(k, 'aaaaaaaa', 'Ann', { won: true, score: 40, spent: 30, moves: 10 })
    svc.record(k, 'aaaaaaaa', 'Ann', { won: true, score: 30, spent: 40, moves: 10 })
    svc.record(k, 'bbbbbbbb', 'Bob', { won: true, score: 45, spent: 25, moves: 10 })
    svc.record(k, 'cccccccc', 'Cid', { won: false, score: null, spent: 20, moves: 30 })
    const b = svc.board(k, 'aaaaaaaa')
    expect(b.players).toBe(3)
    expect(b.finishers).toBe(2)
    expect(b.top.map(r => r.name)).toEqual(['Bob', 'Ann'])
    expect(b.me).toMatchObject({ best: 40, rank: 2, attempts: 2, wins: 2 })
    expect(svc.board(k, 'cccccccc').me).toMatchObject({ best: null, rank: null, attempts: 1 })
  })

  it('a streak counts only days won', () => {
    const svc = createDailyService(fake)
    svc.record('2026-12-01', 'aaaaaaaa', 'Ann', { won: true, score: 40, spent: 30, moves: 10 })
    svc.record('2026-12-02', 'aaaaaaaa', 'Ann', { won: false, score: null, spent: 30, moves: 10 })
    svc.record('2026-12-03', 'aaaaaaaa', 'Ann', { won: true, score: 40, spent: 30, moves: 10 })
    expect(svc.board('2026-12-03', 'aaaaaaaa', { today: '2026-12-03' }).streak).toBe(1)
    svc.record('2026-12-02', 'aaaaaaaa', 'Ann', { won: true, score: 20, spent: 30, moves: 10 })
    expect(svc.board('2026-12-03', 'aaaaaaaa', { today: '2026-12-03' }).streak).toBe(3)
  })

  it('counts streaks of consecutive days', () => {
    expect(streakOf(['2026-12-03', '2026-12-02', '2026-12-01'], '2026-12-03')).toBe(3)
    expect(streakOf(['2026-12-02', '2026-12-01'], '2026-12-03')).toBe(2) // today not played yet
    expect(streakOf(['2026-12-01'], '2026-12-03')).toBe(0)
    expect(streakInfo(['2026-12-03', '2026-12-01'], '2026-12-03').week).toEqual([false, false, false, false, true, false, true])
  })
})
