// What the bot believes about pieces hidden in smoke, and that it plays on
// those beliefs (tools/balance/lib/ai).
import { describe, it, expect } from 'vitest'
import { createDraftRoundState } from '../client/src/game/initialState.js'
import { buildPlacementPieces } from '../client/src/game/placementEngine.js'
import { tryMove, tryPlayCard } from './gameEngine.js'
import { newMemory, perceive, MAX_WORLDS } from '../tools/balance/lib/ai/perception.js'
import { decide, searchMoves, STRENGTHS, WIN } from '../tools/balance/lib/ai/search.js'
import { mulberry32 } from '../tools/balance/lib/rng.js'

const battle = (white, black, whiteCards = ['smoke_screen'], blackCards = []) => createDraftRoundState(
  { rows: 8, cols: 8 }, buildPlacementPieces('white', white), buildPlacementPieces('black', black), whiteCards, blackCards, null, 0)
const card = (gs, c, id, sq) => { const r = tryPlayCard(gs, c, id, sq); expect(r.error).toBeUndefined(); return r.gameState }
const move = (gs, c, from, to) => { const r = tryMove(gs, c, from, to, 'queen', 0); expect(r.error).toBeUndefined(); return r.gameState }
const at = (worlds, color, type) => [...new Set(worlds.map(w => Object.keys(w.pieces).find(sq => w.pieces[sq].color === color && w.pieces[sq].type === type)))].sort()

describe('bot sight through smoke', { timeout: 30000 }, () => {
  it('knows the king is in smoke cast before its first look, wherever it stepped', () => {
    let gs = battle({ b2: 'king', h2: 'pawn' }, { e8: 'king', a7: 'rook' })
    gs = card(gs, 'white', 'smoke_screen', 'b2')
    const still = perceive(move(gs, 'white', 'h2', 'h3'), 'black', newMemory(), mulberry32(1))
    expect(at(still, 'white', 'king')).toEqual(['b2'])

    const stepped = perceive(move(gs, 'white', 'b2', 'b1'), 'black', newMemory(), mulberry32(1))
    const squares = at(stepped, 'white', 'king')
    expect(squares).toContain('b1')
    expect(squares).not.toContain('b2') // some hidden piece moved, and only the king could
    expect(squares.length).toBeGreaterThan(1) // it can't tell which square
  })

  it('never mistakes a hidden king for a won game', () => {
    let gs = battle({ b2: 'king', h2: 'pawn' }, { e8: 'king', a7: 'rook' })
    gs = move(card(gs, 'white', 'smoke_screen', 'b2'), 'white', 'b2', 'b1')
    const { score } = searchMoves(perceive(gs, 'black', newMemory(), mulberry32(1)), 'black', {}, STRENGTHS.normal, mulberry32(2))
    expect(Math.abs(score)).toBeLessThan(WIN / 2)
  })

  it('takes a king it knows is there', () => {
    let gs = battle({ b2: 'king', h2: 'pawn' }, { e8: 'king', b7: 'rook' })
    gs = move(card(gs, 'white', 'smoke_screen', 'b2'), 'white', 'h2', 'h3')
    const d = decide(perceive(gs, 'black', newMemory(), mulberry32(1)), 'black', {}, STRENGTHS.strong, mulberry32(2))
    expect(d.moves[0]).toMatchObject({ from: 'b7', to: 'b2' })
  })

  // Daily #8 (2026-12-07): a lone king in smoke. It may stand on c2, where
  // the queen would take it — but it may as well be next to c2.
  it("doesn't throw its queen into the smoke on the chance the king is there", () => {
    const board = { rows: 6, cols: 6, blockedCells: ['b3', 'b4', 'e3', 'e4'] }
    let gs = createDraftRoundState(board, buildPlacementPieces('white', { d2: 'king' }),
      buildPlacementPieces('black', { d6: 'king', c6: 'queen', f6: 'rook', b6: 'knight', d5: 'pawn' }), ['smoke_screen'], [], null, 0)
    gs = move(card(gs, 'white', 'smoke_screen', 'c3'), 'white', 'd2', 'd3')
    const smoke = new Set(gs.fogZones.flatMap(z => z.cells))
    for (let seed = 1; seed <= 3; seed++) {
      const d = decide(perceive(gs, 'black', newMemory(), mulberry32(seed)), 'black', {}, STRENGTHS.strong, mulberry32(seed + 10))
      const best = d.moves[0].s
      for (const m of d.moves) if (m.from === 'c6' && smoke.has(m.to)) expect(m.s).toBeLessThan(best - 1)
    }
  })

  it('keeps track when a piece in plain sight gets a shield', () => {
    let gs = battle({ b2: 'king', h2: 'pawn' }, { e8: 'king', a7: 'rook' }, ['smoke_screen', 'shield'])
    const mem = newMemory()
    gs = move(card(gs, 'white', 'smoke_screen', 'b2'), 'white', 'h2', 'h3')
    perceive(gs, 'black', mem, mulberry32(1))
    gs = move(card(move(gs, 'black', 'e8', 'e7'), 'white', 'shield', 'h3'), 'white', 'h3', 'h4')
    const worlds = perceive(gs, 'black', mem, mulberry32(1))
    expect(at(worlds, 'white', 'king')).toEqual(['b2'])
    expect(worlds[0].pieces.h4.hp).toBe(2)
  })

  // The real position is always among those it considers possible (until
  // there are too many to keep them all).
  it('keeps the truth among its guesses through a whole smoky game', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const rng = mulberry32(seed)
      const pick = a => a[Math.floor(rng() * a.length)]
      let gs = battle({ b1: 'king', c1: 'knight', b2: 'pawn', a1: 'rook' }, { e8: 'king', d8: 'bishop', e7: 'pawn' }, ['smoke_screen', 'shield'])
      const mem = newMemory()
      let overflow = false
      for (let ply = 0; ply < 10; ply++) {
        const me = gs.turn
        if (me === 'black') {
          const real = JSON.stringify(Object.keys(gs.pieces).sort().map(sq => sq + gs.pieces[sq].type + gs.pieces[sq].hp))
          const guesses = perceive(gs, 'black', mem, rng)
          overflow ||= guesses.length >= MAX_WORLDS
          if (!overflow) expect(guesses.map(w => JSON.stringify(Object.keys(w.pieces).sort().map(sq => sq + w.pieces[sq].type + w.pieces[sq].hp)))).toContain(real)
        } else if (ply === 0) gs = card(gs, 'white', 'smoke_screen', 'b2')
        else if (ply === 2) gs = card(gs, 'white', 'shield', pick(Object.keys(gs.pieces).filter(sq => gs.pieces[sq].color === 'white')))
        const all = Object.keys(gs.pieces).filter(sq => gs.pieces[sq].color === me)
        let r
        for (let i = 0; i < 400 && (!r || r.error); i++) r = tryMove(gs, me, pick(all), pick('abcdefgh'.split('')) + (1 + Math.floor(rng() * 8)), 'queen', 0)
        if (!r || r.error) break
        gs = r.gameState
        if (r.result) break
      }
    }
  })
})

describe('bot against a card played together with a move', { timeout: 30000 }, () => {
  it('leaves a line the opponent can open with a card and shoot through', () => {
    // e5 is a hole between the white rook and the black king
    let gs = createDraftRoundState({ rows: 8, cols: 8, blockedCells: ['e5'] },
      buildPlacementPieces('white', { a1: 'king', e2: 'rook' }),
      buildPlacementPieces('black', { e8: 'king', h7: 'pawn', b6: 'knight', g6: 'rook' }), ['add_cell'], [], null, 0)
    gs = { ...gs, turn: 'black' }
    for (let seed = 1; seed <= 5; seed++) {
      const { moves } = searchMoves(perceive(gs, 'black', newMemory(), mulberry32(seed)), 'black', {}, STRENGTHS.strong, mulberry32(seed))
      const after = move(gs, 'black', moves[0].from, moves[0].to)
      const opened = card(after, 'white', 'add_cell', 'e5')
      const king = Object.keys(opened.pieces).find(sq => opened.pieces[sq].color === 'black' && opened.pieces[sq].type === 'king')
      expect(tryMove(opened, 'white', 'e2', king, 'queen', 0).error).toBeDefined()
    }
  })
})
