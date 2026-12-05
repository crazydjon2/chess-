// Positions from real games where the bot lost (or spared) a king it
// shouldn't have: cards that trap a king, hopeless and won positions.
import { describe, it, expect } from 'vitest'
import { createDraftRoundState } from '../client/src/game/initialState.js'
import { buildPlacementPieces } from '../client/src/game/placementEngine.js'
import { tryMove, tryPlayCard } from './gameEngine.js'
import { quickMove } from '../tools/balance/lib/engine.js'
import { newMemory, perceive } from '../tools/balance/lib/ai/perception.js'
import { decide, STRENGTHS } from '../tools/balance/lib/ai/search.js'
import { forcedWin } from '../tools/balance/lib/ai/mate.js'
import { mulberry32 } from '../tools/balance/lib/rng.js'

const board = { rows: 8, cols: 8, blockedCells: ['c6', 'e6', 'd5', 'e5', 'd4', 'e4', 'd3', 'f3'] }
const battle = (white, black, whiteCards, blackCards, turn) => ({
  ...createDraftRoundState(board, buildPlacementPieces('white', white), buildPlacementPieces('black', black), whiteCards, blackCards, null, 0), turn })
const think = (gs, level, seed) => decide(perceive(gs, gs.turn, newMemory(), mulberry32(seed)), gs.turn, {}, STRENGTHS[level], mulberry32(seed))
const seeds = [1, 2, 3]

describe('the bot and kings', { timeout: 30000 }, () => {
  const trap = battle({ d1: 'king', a1: 'rook', a8: 'queen' },
    { d8: 'king', b8: 'knight', e8: 'rook', g8: 'bishop', b7: 'pawn', c7: 'pawn', d7: 'pawn', e7: 'pawn', g7: 'pawn' }, ['barricade'], [], 'black')

  it('sees a card close the square its king would flee to', () => {
    expect(forcedWin(quickMove(trap, 'd7', 'd6'), 2, 20000)).toMatchObject({ card: { cardId: 'barricade', target: 'd7' }, move: { from: 'a8', to: 'b8' } })
    for (const level of ['normal', 'strong']) for (const seed of seeds) {
      const [m] = think(trap, level, seed).moves
      expect(forcedWin(quickMove(trap, m.from, m.to), 2, 20000)).toBe(null)
    }
  })

  it('plays such a trap itself', () => {
    const d = think(quickMove(trap, 'd7', 'd6'), 'strong', 1)
    expect(d.card).toMatchObject({ cardId: 'barricade', target: 'd7' })
  })

  const lone = battle({ f7: 'king' },
    { d8: 'king', a8: 'pawn', b8: 'knight', g8: 'rook', h7: 'bishop', h5: 'pawn', b7: 'pawn', c7: 'pawn', d7: 'pawn', e7: 'pawn' }, ['shield'], [], 'black')

  it('does not take a game for won while a card can turn it', () => {
    for (const seed of seeds) {
      const [m] = think(lone, 'strong', seed).moves
      expect(forcedWin(quickMove(lone, m.from, m.to), 3, 60000)).toBe(null)
    }
  })

  it('still moves its king out of attack when the game is lost anyway', () => {
    let gs = tryMove(lone, 'black', 'a8', 'a7', 'queen', 0).gameState
    gs = tryPlayCard(gs, 'white', 'shield', 'f7').gameState
    gs = tryMove(gs, 'white', 'f7', 'e8', 'queen', 0).gameState
    for (const level of ['normal', 'strong']) for (const seed of seeds) {
      expect(think(gs, level, seed).moves[0]).toMatchObject({ from: 'd8', to: 'c8' })
    }
  })

  it('takes a king at once at any level, whatever else wins or is pending', () => {
    let gs = battle({ a1: 'king', h8: 'rook', g7: 'queen' }, { d8: 'king', a7: 'pawn' }, ['meteor', 'shield'], ['meteor'], 'black')
    gs = tryPlayCard(gs, 'black', 'meteor', 'g7').gameState
    gs = { ...tryMove(gs, 'black', 'a7', 'a6', 'queen', 0).gameState }
    for (const level of ['weak', 'normal', 'strong']) for (const seed of seeds) {
      const d = think(gs, level, seed)
      expect(d.card).toBe(null)
      expect(d.moves[0]).toMatchObject({ from: 'h8', to: 'd8' })
    }
  })

  // The stone on h7 takes nothing by itself: it leaves the queen no way out
  // of the knight's attack from g6.
  it('traps a piece with a card, not only a king', () => {
    const gs = battle({ a1: 'king', e5: 'knight', a2: 'pawn', b2: 'pawn' }, { b8: 'king', h8: 'queen', g8: 'rook', g7: 'pawn', a7: 'pawn', b7: 'pawn' }, ['barricade'], [], 'white')
    for (const level of ['normal', 'strong']) for (const seed of seeds) {
      expect(think({ ...gs, board: { ...gs.board, blockedCells: [] } }, level, seed).card).toMatchObject({ cardId: 'barricade', target: 'h7' })
    }
  })

  it('finishes a won ending instead of going round in circles', () => {
    let gs = battle({ b2: 'king', g3: 'rook' }, { e5: 'king' }, [], [], 'white')
    gs = { ...gs, board: { ...gs.board, blockedCells: [] } }
    const mem = { white: newMemory(), black: newMemory() }, rng = mulberry32(4)
    let result = null
    for (let ply = 0; ply < 100 && !result; ply++) {
      const me = gs.turn
      const [m] = decide(perceive(gs, me, mem[me], rng), me, {}, STRENGTHS.strong, rng).moves
      const r = tryMove(gs, me, m.from, m.to, 'queen', 0)
      gs = r.gameState; result = r.result
    }
    expect(result?.winner).toBe('white')
  })
})
