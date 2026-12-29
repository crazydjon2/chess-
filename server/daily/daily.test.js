import { describe, it, expect } from 'vitest'
import { GENERATOR_VERSION, generateCandidate, withBudget, enemyValue, MOD_IDS, modsFor, modGroup, themeFor, dealFor } from './generate.js'
import { buildDay } from './validate.js'
import { createDailyService, streakOf, streakInfo, MAX_ATTEMPTS } from './service.js'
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

  it('produces sane days: king on the enemy home ranks, 1–3 mods (the third only a queen/shield curb), no blocked/occupied overlap', () => {
    for (const k of KEYS) {
      const d = generateCandidate(k)
      const { rows, cols, blockedCells } = d.board
      const blocked = new Set(blockedCells)
      const enemy = Object.entries(d.enemy.placed)
      expect(enemy.filter(([, t]) => t === 'king')).toHaveLength(1)
      for (const [sq] of enemy) {
        if (d.playerColor === 'black') expect(parseInt(sq.slice(1))).toBeLessThanOrEqual(2)
        else expect(parseInt(sq.slice(1))).toBeGreaterThanOrEqual(rows - 1)
        expect(sq.charCodeAt(0) - 97).toBeLessThan(cols)
        expect(blocked.has(sq)).toBe(false)
      }
      expect(d.mods.length).toBeGreaterThanOrEqual(1)
      expect(d.mods.length).toBeLessThanOrEqual(3)
      if (d.mods.length === 3) expect(d.mods[2]).toMatchObject(d.mods[2].id === 'pieceBan' ? { piece: 'queen' } : d.mods[2].id === 'kingShield' ? {} : { id: 'cardBan', cards: ['shield'] })
      for (const sq of [...d.neutral, ...d.mines]) {
        expect(blocked.has(sq)).toBe(false)
        expect(d.enemy.placed[sq]).toBeUndefined()
      }
      expect(d.enemyValue).toBe(enemyValue(d))
      expect(d.banned.cards.some(c => d.freeCards.includes(c))).toBe(false)
    }
  })
})

describe('a day too hard for the AI', () => {
  const key = '2026-12-29'
  const near = ['2026-12-28', '2026-12-30']

  it('replacement deals share nothing with the day or its neighbours', () => {
    for (const k of KEYS) for (let s = 1; s <= 24; s++) {
      const around = [k, ...[-1, 1].map(d => new Date(Date.parse(k) + d * 86400000).toISOString().slice(0, 10))]
      const { theme, ids } = dealFor(k, s)
      expect(around.map(x => themeFor(x))).not.toContain(theme)
      expect(modGroup(ids[0])).not.toBe(modGroup(ids[1]))
      for (const id of ids) expect(around.flatMap(x => modsFor(x))).not.toContain(id)
    }
  })

  it('gets another theme once its own boards all fail', () => {
    const seen = []
    const d = buildDay(key, { tune: c => { seen.push(c); return c.swap ? { ...withBudget(c, 1), aiScores: [40] } : null } })
    expect(seen.filter(c => !c.swap)).toHaveLength(6)
    expect(seen.filter(c => !c.swap).every(c => c.enemy.archetype === themeFor(key))).toBe(true)
    expect([key, ...near].map(themeFor)).not.toContain(d.enemy.archetype)
    expect(d.unvalidated).toBeUndefined()
    expect(publicDailySpec(d).swap).toBeUndefined()
  })

  it('is shipped unvalidated, with a warning in the log, only when nothing passes', async () => {
    let n = 0
    const lines = []
    const svc = createDailyService({ build: async k => buildDay(k, { tune: () => { n++; return null } }), log: (...a) => lines.push(a.join(' ')) })
    const d = await svc.ensure(key)
    expect(n).toBe(12)
    expect(d).toMatchObject({ unvalidated: true, budgetFactor: 1.75 })
    expect(lines.some(l => l.includes('WARNING') && l.includes(key))).toBe(true)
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
    // the meteor's pawn counts as taken: +its price
    expect(over.dailyResult).toEqual({ won: true, spent: 4, moves: 1, taken: spec.prices.pawn, score: spec.budget - 4 + spec.prices.pawn + SPEED_PAR - 1 })
    const lost = applyRoundResult({ ...m, gameState: gs }, { type: 'surrender', winner: 'black', loser: 'white' })
    expect(lost.dailyResult.won).toBe(false)
    expect(lost.dailyResult.score).toBe(null)
  })

  it('taken enemy pieces add their price; the king and own losses add nothing', () => {
    const spec = day()
    const gs = { moveHistory: [
      { from: 'b2', to: 'c3', piece: { type: 'knight', color: 'white' }, captured: { type: 'rook', color: 'black' } },
      { from: 'c6', to: 'c3', piece: { type: 'queen', color: 'black' }, captured: { type: 'knight', color: 'white' } },
      { from: 'd1', to: 'd8', piece: { type: 'rook', color: 'white' }, captured: { type: 'king', color: 'black' } },
    ] }
    const r = dailyScore(spec, null, gs, { type: 'king_captured', winner: 'white' })
    expect(r.taken).toBe(spec.prices.rook)
    expect(r.score).toBe(spec.budget + spec.prices.rook + SPEED_PAR - 2)
    // days built before capture points score as they always did
    expect(dailyScore({ ...spec, capturePoints: undefined }, null, gs, { type: 'king_captured', winner: 'white' }).score).toBe(spec.budget + SPEED_PAR - 2)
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
    // one loss is enough to be in the table (0 points, after the winners)
    expect(b.failed).toEqual([{ name: 'Cid', me: false, log: 'x' }])
    // more attempts spent → higher among them
    svc.record(k, 'dddddddd', 'Dee', { won: false, score: null, spent: 20, moves: 30 })
    svc.record(k, 'dddddddd', 'Dee', { won: false, score: null, spent: 20, moves: 30 })
    expect(svc.board(k, 'aaaaaaaa').failed.map(r => r.name)).toEqual(['Dee', 'Cid'])
  })

  it("Rooky's validation runs take places in the table; a tie goes to the human", () => {
    const k = '2026-12-05'
    const svc = createDailyService({ build: async key => ({ ...day(), id: key, aiScores: [50, 30, 40] }), log: () => {} })
    return svc.ensure(k).then(() => {
      svc.record(k, 'aaaaaaaa', 'Ann', { won: true, score: 40, spent: 40, moves: 10 })
      svc.record(k, 'bbbbbbbb', 'Bob', { won: true, score: 60, spent: 25, moves: 10 })
      const b = svc.board(k, 'aaaaaaaa')
      expect(b.top.map(r => `${r.rank}:${r.bot ? 'Rooky' : r.name}:${r.score}`)).toEqual(['1:Bob:60', '2:Rooky:50', '3:Ann:40', '4:Rooky:40', '5:Rooky:30'])
      expect(b.finishers).toBe(2) // people only
      expect(b.me.rank).toBe(3)
      expect(svc.board(k, null, { top: 2 }).top).toHaveLength(2)
      // nobody played: the table still has Rooky's three
      expect(svc.board('2026-12-06', null).top).toEqual([])
    })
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

describe('daily queen + shield', () => {
  it('every day that leaves both open takes one out or shields the enemy king, never banning what the day hands out', async () => {
    const { generateCandidate } = await import('./generate.js')
    const { SHOP_PRICES } = await import('../../client/src/game/economy.js')
    const { CARD_DEFS } = await import('../../client/src/game/cards.js')
    let open = 0
    for (let i = 0; i < 200; i++) {
      const d = generateCandidate(new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10), 0)
      const q = d.banned.pieces.includes('queen'), s = d.banned.cards.includes('shield')
      if (!q && !s && d.cardCosts.shield <= CARD_DEFS.shield.cost && d.prices.queen <= SHOP_PRICES.queen && !d.enemyKingShield) open++
      if (s) expect(d.freeCards).not.toContain('shield')
      if (q) expect(d.prices.queen).toBeGreaterThanOrEqual(SHOP_PRICES.queen)
      for (const id of ['pieceBan', 'cardBan']) expect(d.mods.filter(m => m.id === id && (m.piece === 'queen' || m.cards?.includes('shield'))).length).toBeLessThanOrEqual(1)
    }
    expect(open).toBe(0)
  })
})

describe('daily black days', () => {
  it('every other day the player is black, the board turned round', async () => {
    const { generateCandidate, playerColorFor } = await import('./generate.js')
    const keys = ['2027-02-01', '2027-02-02', '2027-02-03', '2027-02-04']
    expect(keys.map(playerColorFor).sort()).toEqual(['black', 'black', 'white', 'white'])
    for (const key of keys) {
      const day = generateCandidate(key, 0)
      const enemyRanks = Object.keys(day.enemy.placed).map(s => parseInt(s.slice(1), 10))
      if (day.playerColor === 'black') {
        expect(Math.max(...enemyRanks)).toBeLessThanOrEqual(2)
        expect(day.mods.map(m => m.id)).not.toContain('enemyFirst')
      } else expect(Math.min(...enemyRanks)).toBeGreaterThanOrEqual(day.board.rows - 1)
      const blocked = new Set(day.board.blockedCells)
      for (const s of [...Object.keys(day.enemy.placed), ...day.neutral, ...day.mines, ...day.playerMines]) expect(blocked.has(s)).toBe(false)
    }
  })

  it('a black day plays through: player recruits black, the enemy (white) moves first, the score counts black', { timeout: 60000 }, async () => {
    const { generateCandidate, withBudget } = await import('./generate.js')
    const { playDaily } = await import('./validate.js')
    const { createDailyDraft, createDailyBattle, dailyPlayer } = await import('../../client/src/game/daily.js')
    const key = ['2027-02-01', '2027-02-02'].find(k => generateCandidate(k, 0).playerColor === 'black')
    const spec = withBudget(generateCandidate(key, 0), 1.75)
    expect(dailyPlayer(spec)).toBe('black')
    const ds = createDailyDraft(spec, 0)
    expect(ds.budgets.black).toBe(spec.budget)
    expect(ds.done).toEqual({ white: true, black: false })
    expect(ds.placed.white).toEqual(spec.enemy.placed)
    const gs = createDailyBattle(spec, { ...ds, placed: { ...ds.placed, black: { [Object.keys(spec.enemy.placed)[0].replace(/\d+$/, String(spec.board.rows))]: 'king' } } }, 0)
    expect(gs.turn).toBe('white')
    // each side's cards in its own hand
    const withCards = { ...ds, placed: { ...ds.placed, black: { [Object.keys(spec.enemy.placed)[0].replace(/d+$/, String(spec.board.rows))]: 'king' } },
      picks: { white: { ...ds.picks.white, cards: ['shield'] }, black: { ...ds.picks.black, cards: ['meteor', 'freeze'] } } }
    const armed = createDailyBattle(spec, withCards, 0)
    expect(armed.cards.black.hand.map(c => c.id).sort()).toEqual(['freeze', 'meteor'])
    expect(armed.cards.white.hand.map(c => c.id)).toEqual(['shield'])
    const r = playDaily(spec, (await import('../../tools/balance/lib/rng.js')).mulberry32(3), 'aggro', 'normal')
    expect(r.spent).toBeGreaterThan(0)
    expect(r.moves).toBeGreaterThan(0)
  })
})

describe('daily attempts (Wordle format)', () => {
  const quiet = { build: async () => ({ v: 1, budget: 30 }), log: () => {}, autoBuild: false }
  const k = '2026-12-05'

  it('an attempt starts with the battle and the day allows five', () => {
    const svc = createDailyService(quiet)
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      expect(svc.canStart(k, 'aaaaaaaa')).toBe(true)
      expect(svc.start(k, 'aaaaaaaa', 'Ann')).toBe(true)
      svc.record(k, 'aaaaaaaa', 'Ann', { won: i === 1, score: i === 1 ? 40 : null, spent: 10, moves: 10, taken: 5 })
    }
    expect(svc.canStart(k, 'aaaaaaaa')).toBe(false)
    expect(svc.start(k, 'aaaaaaaa', 'Ann')).toBe(false)
    expect(svc.board(k, 'aaaaaaaa').me).toMatchObject({ log: 'xwxxx', attempts: 5, wins: 1, best: 40, taken: 5, rank: 1 })
  })

  it('a win does not close the day and the best one counts', () => {
    const svc = createDailyService(quiet)
    svc.start(k, 'aaaaaaaa', 'Ann'); svc.record(k, 'aaaaaaaa', 'Ann', { won: true, score: 40, spent: 10, moves: 10, taken: 0 }, { placed: { e1: 'king' }, cards: [] })
    svc.start(k, 'aaaaaaaa', 'Ann'); svc.record(k, 'aaaaaaaa', 'Ann', { won: true, score: 55, spent: 5, moves: 10, taken: 10 }, { placed: { d1: 'king' }, cards: [] })
    svc.start(k, 'aaaaaaaa', 'Ann'); svc.record(k, 'aaaaaaaa', 'Ann', { won: true, score: 20, spent: 20, moves: 10, taken: 0 })
    const b = svc.board(k, 'aaaaaaaa')
    expect(b.me).toMatchObject({ best: 55, log: 'www', taken: 10 })
    expect(b.top[0]).toMatchObject({ name: 'Ann', score: 55, log: 'www', spent: 5, moves: 10, taken: 10 })
  })

  it('an abandoned battle becomes a loss; a running one shows as n', () => {
    const svc = createDailyService(quiet)
    svc.start(k, 'aaaaaaaa', 'Ann')
    expect(svc.board(k, 'aaaaaaaa').me.log).toBe('n')
    expect(svc.attemptsUsed(k, 'aaaaaaaa')).toBe(1)
    svc.abandon(k, 'aaaaaaaa')
    expect(svc.board(k, 'aaaaaaaa').me.log).toBe('x')
  })

  it('stats: days played, cleared, first-win distribution, best streak', () => {
    const svc = createDailyService(quiet)
    const play = (day, log) => { for (const c of log) { svc.start(day, 'aaaaaaaa', 'Ann'); svc.record(day, 'aaaaaaaa', 'Ann', { won: c === 'w', score: c === 'w' ? 30 : null, spent: 1, moves: 1 }) } }
    play('2026-12-01', 'w')
    play('2026-12-02', 'xw')
    play('2026-12-03', 'xxxxx')
    play('2026-12-04', 'xxw')
    play('2026-12-05', 'w')
    const s = svc.stats('aaaaaaaa', '2026-12-05')
    expect(s).toMatchObject({ played: 5, cleared: 4, bestStreak: 2, streak: 2 })
    expect(s.dist).toEqual([2, 1, 1, 0, 0, 1])
    expect(s.avgAttempts).toBe(1.8)
    const h = svc.history('aaaaaaaa', '2026-12-05', 3)
    expect(h.map(d => d.log)).toEqual(['w', 'xxw', 'xxxxx'])
    expect(h[0]).toMatchObject({ day: '2026-12-05', rank: 1, finishers: 1 })
  })

  it('rows from before the log keep their counts', async () => {
    const { attemptLog } = await import('./service.js')
    expect(attemptLog({ attempts: 3, wins: 1, log: null })).toBe('xxw')
    expect(attemptLog(null)).toBe('')
  })
})

describe('daily open king', () => {
  it('spots a king a piece bought into the zone takes on move one', async () => {
    const { openShot } = await import('./validate.js')
    // 2026-12-10 #0: the black king faces the player's zone down an open file
    expect(openShot(generateCandidate('2026-12-10', 0))).toEqual({ square: 'd7', type: 'queen' })
    expect(openShot({ ...generateCandidate('2026-12-10', 0), enemyFirst: true })).toBeNull()
  })
})
