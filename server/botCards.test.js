// The bot reckons with every card in the catalog, its own and the
// opponent's, without per-card code: these run over CARD_DEFS, so a new card
// is checked the moment it is added.
import { describe, it, expect, vi } from 'vitest'
import { createDraftRoundState } from '../client/src/game/initialState.js'
import { buildPlacementPieces } from '../client/src/game/placementEngine.js'
import { getValidTargets } from '../client/src/game/cards.js'
import { tryMove, tryPlayCard } from './gameEngine.js'
import { advanceOnePly, quickCard, CARD_IDS } from '../tools/balance/lib/engine.js'
import { evaluate } from '../tools/balance/lib/ai/eval.js'
import { newMemory, perceive } from '../tools/balance/lib/ai/perception.js'
import { decide, searchMoves, STRENGTHS } from '../tools/balance/lib/ai/search.js'
import { squareForPick } from '../tools/balance/lib/ai/placementAI.js'
import { mulberry32 } from '../tools/balance/lib/rng.js'

// A card that destroys any enemy pawn: nothing in the bot knows about it.
vi.mock('../client/src/game/cardEffects.js', async real => {
  const m = await real()
  return { ...m, applyCardEffect: (id, gs, sq, color) => {
    if (id !== 'future_card') return m.applyCardEffect(id, gs, sq, color)
    const { [sq]: _, ...pieces } = gs.pieces
    return { ...gs, pieces }
  } }
})
vi.mock('../client/src/game/cards.js', async real => {
  const m = await real()
  return { ...m, getValidTargets: (id, gs, color) => id !== 'future_card' ? m.getValidTargets(id, gs, color)
    : Object.keys(gs.pieces).filter(sq => gs.pieces[sq].type === 'pawn' && gs.pieces[sq].color !== color) }
})

const hand = ids => ({ hand: ids.map(id => ({ id })), used: [] })
const battle = (white, black, whiteCards, blackCards, turn = 'white', board = { rows: 8, cols: 8 }) => ({
  ...createDraftRoundState(board, buildPlacementPieces('white', white), buildPlacementPieces('black', black), [], [], null, 0),
  cards: { white: hand(whiteCards), black: hand(blackCards) }, turn })
const look = (gs, me) => perceive(gs, me, newMemory(), mulberry32(1))

describe('the bot and cards', { timeout: 30000 }, () => {
  it('places a piece where it stops a card from opening a line to its king', () => {
    const board = { rows: 8, cols: 8, blockedCells: ['e5'] }
    for (const piece of ['knight', 'bishop', 'rook']) for (let seed = 1; seed <= 5; seed++) {
      const sq = squareForPick(board, 'black', { e8: 'king' }, { a1: 'king', e2: 'rook' }, piece, mulberry32(seed), { oppCards: ['add_cell'] })
      expect(sq[0]).toBe('e')
    }
  })

  // A card whose effect the evaluation can't see would be played blindly and
  // never feared. If this fails for a new card, add a term at a HOOK in eval.js.
  // (b3 / g6: a hole in front of each side's pawn — filling it helps only
  // that side; d4 opens the rooks' file for both)
  it.each(CARD_IDS)('sees what %s does, for either side', id => {
    const gs = battle({ b1: 'king', b2: 'pawn', d1: 'rook', e4: 'knight' }, { g8: 'king', g7: 'pawn', d8: 'rook', c5: 'bishop' }, [id], [id], 'white',
      { rows: 8, cols: 8, blockedCells: ['d4', 'f3', 'b3', 'g6'] })
    for (const color of ['white', 'black']) {
      const now = { ...gs, turn: color }
      const spent = { ...now, cards: { ...now.cards, [color]: { hand: [], used: [] } } }
      const idle = evaluate(advanceOnePly(spent, color), color)
      const values = getValidTargets(id, now, color).map(t => evaluate(advanceOnePly(quickCard(now, color, id, t), color), color) - idle)
      expect(Math.max(...values), `${id} never helps ${color}`).toBeGreaterThan(0.01)
      const feared = getValidTargets(id, now, color).map(t => {
        const other = color === 'white' ? 'black' : 'white'
        return evaluate(advanceOnePly(quickCard(now, color, id, t), color), other) - evaluate(advanceOnePly(spent, color), other)
      })
      expect(Math.min(...feared), `${id} by ${color} never worries the other side`).toBeLessThan(-0.01)
    }
  })

  it('plays a card it has never heard of when that wins', () => {
    // the pawn on e5 is all that stands between the rook and the king
    const gs = battle({ a1: 'king', e1: 'rook' }, { e8: 'king', e5: 'pawn' }, ['future_card'], [])
    for (const level of ['normal', 'strong']) {
      const d = decide(look(gs, 'white'), 'white', {}, STRENGTHS[level], mulberry32(3))
      expect(d.card).toMatchObject({ cardId: 'future_card', target: 'e5' })
    }
  })

  it('does not leave its king behind a pawn such a card can remove', () => {
    const gs = battle({ a1: 'king', e1: 'rook' }, { e8: 'king', e5: 'pawn', h8: 'knight' }, ['future_card'], [], 'black')
    for (const level of ['normal', 'strong']) for (let seed = 1; seed <= 5; seed++) {
      const { moves } = searchMoves(look(gs, 'black'), 'black', {}, STRENGTHS[level], mulberry32(seed))
      const after = tryMove(gs, 'black', moves[0].from, moves[0].to, 'queen', 0).gameState
      const open = quickCard(after, 'white', 'future_card', Object.keys(after.pieces).find(s => after.pieces[s].type === 'pawn'))
      const king = Object.keys(open.pieces).find(s => open.pieces[s].type === 'king' && open.pieces[s].color === 'black')
      expect(tryMove(open, 'white', 'e1', king, 'queen', 0).error).toBeDefined()
    }
  })

  it('guesses where a secret card went by looking from the other side', () => {
    // the boxed-in queen is the obvious meteor target
    let gs = battle({ a1: 'king', h1: 'rook' }, { e8: 'king', a8: 'queen', a7: 'pawn', b8: 'knight', b7: 'pawn', h7: 'pawn' }, ['meteor', 'freeze'], [])
    const mem = newMemory()
    gs = tryPlayCard(gs, 'white', 'meteor', 'a8').gameState
    gs = tryMove(gs, 'white', 'h1', 'h2', 'queen', 0).gameState
    const worlds = perceive(gs, 'black', mem, mulberry32(1))
    expect(worlds.some(w => w.meteors[0].square === 'a8')).toBe(true)
    gs = tryMove(gs, 'black', 'h7', 'h6', 'queen', 0).gameState
    gs = tryPlayCard(gs, 'white', 'freeze', 'd8').gameState
    gs = tryMove(gs, 'white', 'h2', 'h1', 'queen', 0).gameState
    for (const w of perceive(gs, 'black', mem, mulberry32(1))) {
      expect(w.mines[0].square).toBeDefined()
      expect(w.pieces[w.mines[0].square]).toBeUndefined()
    }
  })

  it('never peeks at the secret square itself', () => {
    const seen = ['a8', 'c3'].map(sq => {
      let gs = battle({ a1: 'king', h1: 'rook' }, { e8: 'king', a8: 'queen', h7: 'pawn' }, ['meteor'], [])
      gs = tryMove(tryPlayCard(gs, 'white', 'meteor', sq).gameState, 'white', 'h1', 'h2', 'queen', 0).gameState
      return perceive(gs, 'black', newMemory(), mulberry32(1)).map(w => w.meteors)
    })
    expect(seen[0]).toEqual(seen[1])
  })

  it('answers with a card when no move parries the opponent\'s', () => {
    // Walled in: the king can't leave the file the enemy card would open.
    const gs = battle({ a1: 'king', e1: 'rook' }, { e8: 'king', d8: 'knight', f8: 'bishop', d7: 'pawn', e7: 'pawn', f7: 'pawn' }, ['future_card'], ['shield'], 'black')
    const d = decide(look(gs, 'black'), 'black', {}, STRENGTHS.strong, mulberry32(2))
    let now = gs
    if (d.card) { const r = tryPlayCard(gs, 'black', d.card.cardId, d.card.target); expect(r.error).toBeUndefined(); now = r.gameState }
    const moves = d.moves ?? searchMoves(look(now, 'black'), 'black', {}, STRENGTHS.strong, mulberry32(2)).moves
    const after = tryMove(now, 'black', moves[0].from, moves[0].to, 'queen', 0).gameState
    for (const t of getValidTargets('future_card', after, 'white')) {
      const open = quickCard(after, 'white', 'future_card', t)
      const king = Object.keys(open.pieces).find(s => open.pieces[s].type === 'king' && open.pieces[s].color === 'black')
      const shot = tryMove(open, 'white', 'e1', king, 'queen', 0)
      expect(!shot.error && shot.result?.winner === 'white').toBe(false)
    }
  })
})
