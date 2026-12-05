// Daily challenge ("Испытание дня"): one battle against the AI on a board
// generated for the day (server/daily/). The enemy army is fixed and already
// standing; the player recruits against it with the day's budget and rules.
// Points (wins only, higher is better) = coins left over + a bonus for a
// quick win: SPEED_PAR minus the player's own moves (never below 0).
//
// This file is the pure, shared half: turning a day's `spec` into a recruit
// state and a battle state, and scoring a finished game. The spec itself is
// built (and checked by AI self-play) on the server.
import { createDraftState } from './draftEngine.js'
import { createDraftRoundState } from './initialState.js'
import { buildPlacementPieces } from './placementEngine.js'

export const DAILY_PLAYER = 'white'
export const DAILY_ENEMY = 'black'
// Day #1. Days roll over at 00:00 UTC.
export const DAILY_EPOCH = '2026-11-30'
const DAY_MS = 86400000

export function dayKey(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10)
}

export function dayNumber(key) {
  return Math.round((Date.parse(key) - Date.parse(DAILY_EPOCH)) / DAY_MS) + 1
}

export function msToNextDay(now = Date.now()) {
  return DAY_MS - (now % DAY_MS)
}

// The catalog overrides draftEngine.js reads (prices, card costs, bans,
// duplicate tax) — see its nextItemCost.
export function dailyRules(spec) {
  return {
    prices: spec.prices,
    cardCosts: spec.cardCosts,
    banned: spec.banned,
    dupRate: spec.dupRate,
  }
}

// The recruit as it stands when the player walks in: the enemy is already
// on the board and done, the player has the day's budget, any free cards
// are in hand. No recruit clock — time isn't part of the score.
export function createDailyDraft(spec, now = Date.now()) {
  const base = createDraftState(1, DAILY_PLAYER, now, spec.board)
  const free = spec.freeCards ?? []
  return {
    ...base,
    budgets: { [DAILY_PLAYER]: spec.budget, [DAILY_ENEMY]: 0 },
    maxPieces: spec.maxPieces,
    clocks: null,
    rules: dailyRules(spec),
    freeCards: { [DAILY_PLAYER]: [...free], [DAILY_ENEMY]: [] },
    neutral: [...(spec.neutral ?? [])],
    picks: {
      [DAILY_PLAYER]: { pieces: ['king'], cards: [...free] },
      [DAILY_ENEMY]: { pieces: Object.values(spec.enemy.placed), cards: [...(spec.enemy.cards ?? [])] },
    },
    placed: { [DAILY_PLAYER]: {}, [DAILY_ENEMY]: { ...spec.enemy.placed } },
    done: { [DAILY_PLAYER]: false, [DAILY_ENEMY]: true },
    log: free.map(cardId => ({ color: DAILY_PLAYER, kind: 'card', cardId, cost: 0 })),
  }
}

// The battle on top of a finished daily recruit, plus the day's extras:
// neutral stones, hidden mines (the enemy's and the player's own), shielded
// enemy pieces, the enemy moving first. Untimed.
// Pieces and the player's cards are put in a fixed order: the AI answers the
// same army the same way, whatever order it was bought and placed in.
export function createDailyBattle(spec, draft, now = Date.now()) {
  const gs = createDraftRoundState(
    spec.board,
    buildPlacementPieces(DAILY_PLAYER, draft.placed[DAILY_PLAYER]),
    buildPlacementPieces(DAILY_ENEMY, draft.placed[DAILY_ENEMY]),
    [...draft.picks[DAILY_PLAYER].cards].sort(), draft.picks[DAILY_ENEMY].cards,
    null, now,
  )
  const pieces = Object.fromEntries(Object.entries(gs.pieces).sort(([a], [b]) => (a < b ? -1 : 1)))
  for (const sq of spec.neutral ?? []) if (!pieces[sq]) pieces[sq] = { type: 'barricade', color: 'neutral', hp: 2 }
  for (const sq of spec.enemyArmor ?? []) if (pieces[sq]?.color === DAILY_ENEMY) pieces[sq] = { ...pieces[sq], hp: 2 }
  if (spec.enemyKingShield) {
    const k = Object.keys(pieces).find(sq => pieces[sq].type === 'king' && pieces[sq].color === DAILY_ENEMY)
    if (k) pieces[k] = { ...pieces[k], hp: 2 }
  }
  const mines = [
    ...(spec.mines ?? []).filter(sq => !pieces[sq]).map(square => ({ owner: DAILY_ENEMY, square })),
    ...(spec.playerMines ?? []).filter(sq => !pieces[sq]).map(square => ({ owner: DAILY_PLAYER, square })),
  ]
  const turn = spec.enemyFirst ? DAILY_ENEMY : DAILY_PLAYER
  return {
    ...gs,
    pieces,
    mines,
    turn,
    actionLog: [{ ...gs.actionLog[0], snapshot: { ...gs.actionLog[0].snapshot, pieces, mines } }],
  }
}

// The player's own moves (meteor strikes and enemy moves don't count).
export function playerMoves(gameState) {
  return (gameState?.moveHistory ?? []).filter(m => m.from && m.piece?.color === DAILY_PLAYER).length
}

// Moves at or past this earn no speed bonus.
export const SPEED_PAR = 50

// What a win would be worth right now.
export function dailyPoints(spec, spent, moves) {
  return (spec.budget - spent) + Math.max(0, SPEED_PAR - moves) * (spec.speedMult ?? 1)
}

const DECISIVE = ['checkmate', 'king_captured', 'elimination', 'timeout', 'no_moves', 'surrender']

export function dailyScore(spec, draft, gameState, result) {
  const spent = spec.budget - (draft?.budgets?.[DAILY_PLAYER] ?? spec.budget)
  const moves = playerMoves(gameState)
  const won = !!result && DECISIVE.includes(result.type) && result.winner === DAILY_PLAYER
  return { won, spent, moves, score: won ? dailyPoints(spec, spent, moves) : null }
}
