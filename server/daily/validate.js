// Plays a candidate day with the balance lab's AI on the player's seat
// against the same AI the live bot uses, to pick the day's budget: the
// smallest multiple of the enemy's worth the AI can win with at least half
// the time. A day nothing wins is thrown away (generate the next attempt).
import { submitPick, submitDone, isDraftComplete, defaultKingSquare, homeSquares } from '../../client/src/game/draftEngine.js'
import { getLegalMoves } from '../../client/src/game/chess.js'
import { createDailyDraft, createDailyBattle, dailyScore, dailyPlayer, dailyEnemy } from '../../client/src/game/daily.js'
import { tryMove, tryPlayCard } from '../gameEngine.js'
import { humanDrafter } from '../../tools/balance/lib/ai/draftAI.js'
import { squareForPick, kingSquareFor } from '../../tools/balance/lib/ai/placementAI.js'
import { decide, searchMoves, STRENGTHS } from '../../tools/balance/lib/ai/search.js'
import { newMemory, perceive } from '../../tools/balance/lib/ai/perception.js'
import { mulberry32 } from '../../tools/balance/lib/rng.js'
import { generateCandidate, withBudget, hashSeed } from './generate.js'

export const BUDGET_FACTORS = [1.0, 1.2, 1.45, 1.75]
const GAMES = 6
const NEED_WINS = 3
const MAX_PLIES = 160
const PERSONAS = ['aggro', 'control', 'defensive']

function recruit(spec, rng, persona) {
  let ds = createDailyDraft(spec, 0)
  const policy = humanDrafter(persona)
  const st = {}
  const me = dailyPlayer(spec), DAILY_ENEMY = dailyEnemy(spec)
  const ksq = kingSquareFor(spec.board, me, {}, ds.placed[DAILY_ENEMY], rng) ?? defaultKingSquare(ds, me)
  ds = submitPick(ds, me, { kind: 'piece', pieceType: 'king', square: ksq }, 0).draftState
  for (let guard = 0; guard < 60 && !isDraftComplete(ds); guard++) {
    const item = policy(ds, me, st, rng, { pattern: spec.board })
    if (item?.kind === 'piece') item.square = squareForPick(spec.board, me, ds.placed[me], ds.placed[DAILY_ENEMY], item.pieceType, rng, { oppCards: ds.picks[DAILY_ENEMY].cards })
    let res = item ? submitPick(ds, me, item, 0) : submitDone(ds, me, 0)
    if (res.error) res = submitDone(ds, me, 0)
    ds = res.draftState
  }
  return ds
}

// The enemy king sits on an open line (or a knight's jump) from the
// player's zone and the player moves first: a piece bought onto that square
// takes the king on move one. Such a day is thrown away.
export function openShot(day) {
  if (day.enemyFirst) return null
  const me = dailyPlayer(day), enemy = dailyEnemy(day)
  const taken = new Set([...(day.neutral ?? []), ...Object.keys(day.enemy.placed)])
  const types = ['queen', 'rook', 'bishop', 'knight'].filter(t => !day.banned.pieces.includes(t))
  const base = createDailyDraft({ ...day, budget: 999 }, 0)
  const ksq = defaultKingSquare(base, me)
  for (const sq of homeSquares(day.board, me)) {
    if (taken.has(sq) || sq === ksq) continue
    for (const type of types) {
      const ds = { ...base, placed: { ...base.placed, [me]: { [ksq]: 'king', [sq]: type } } }
      const gs = createDailyBattle(day, ds, 0)
      const hits = getLegalMoves(gs, sq).some(to => gs.pieces[to]?.type === 'king' && gs.pieces[to].color === enemy)
      if (hits) return { square: sq, type }
    }
  }
  return null
}

// One full game; the result as dailyScore reports it.
export function playDaily(spec, rng, persona = 'aggro', strength = 'normal', enemyStrength = strength) {
  const ds = recruit(spec, rng, persona)
  let gs = createDailyBattle(spec, ds, 0)
  const mem = { white: newMemory(), black: newMemory() }
  const DAILY_PLAYER = dailyPlayer(spec), DAILY_ENEMY = dailyEnemy(spec)
  const cfgs = { [DAILY_PLAYER]: STRENGTHS[strength], [DAILY_ENEMY]: STRENGTHS[enemyStrength] }
  let result = null
  for (let ply = 0; ply < MAX_PLIES && !result; ply++) {
    const me = gs.turn
    const cfg = cfgs[me]
    const worlds = perceive(gs, me, mem[me], rng)
    const d = decide(worlds, me, mem[me], cfg, rng)
    if (d.card) {
      const r = tryPlayCard(gs, me, d.card.cardId, d.card.target)
      if (!r.error) {
        gs = r.gameState
        if (r.result) { result = r.result; break }
      }
    }
    const moves = d.moves ?? searchMoves(perceive(gs, me, mem[me], rng), me, mem[me], cfg, rng).moves
    let moved = false
    for (const mv of moves ?? []) {
      const r = tryMove(gs, me, mv.from, mv.to, 'queen', 0)
      if (r.error) continue
      gs = r.gameState
      result = r.result
      moved = true
      break
    }
    if (!moved) result = { type: 'stuck', winner: me === DAILY_PLAYER ? DAILY_ENEMY : DAILY_PLAYER }
  }
  return dailyScore(spec, ds, gs, result ?? { type: 'cap' })
}

// Smallest budget factor the AI wins at least NEED_WINS of GAMES with.
export function tuneBudget(day, { log = () => {} } = {}) {
  for (const factor of BUDGET_FACTORS) {
    const spec = withBudget(day, factor)
    let wins = 0, losses = 0
    const scores = []
    for (let i = 0; i < GAMES && wins < NEED_WINS && losses <= GAMES - NEED_WINS; i++) {
      const rng = mulberry32(hashSeed(`${day.id}:${factor}:${i}`))
      const r = playDaily(spec, rng, PERSONAS[i % PERSONAS.length], spec.botLevel)
      if (r.won) { wins++; scores.push(r.score) } else losses++
    }
    log(`  factor ${factor}: ${wins} wins / ${wins + losses}`)
    if (wins >= NEED_WINS) return { ...spec, aiScores: scores }
  }
  return null
}

// The day for `key`: the first candidate that turns out winnable. First the
// day's own theme and modifiers on different boards; if the AI can't win any
// of them the deal itself is too hard, so other themes and modifiers follow.
export function buildDay(key, { maxAttempts = 6, log = () => {}, tune = tuneBudget } = {}) {
  let last = null, attempt = 0
  for (const swapping of [false, true]) {
    // a skipped candidate (open king) doesn't use up one of the played attempts
    for (let played = 0, n = 1; played < maxAttempts && n <= maxAttempts * 4; n++, attempt++) {
      const swap = swapping ? n : 0
      const day = { ...generateCandidate(key, attempt, swap), attempt, ...(swap && { swap }) }
      const shot = openShot(day)
      if (shot) { log(`[daily] ${key} attempt ${attempt}: king open to a ${shot.type} on ${shot.square}, skipped`); continue }
      last = day; played++
      log(`[daily] ${key} attempt ${attempt}: ${day.board.id} ${day.board.cols}x${day.board.rows}, ${day.enemy.archetype}, mods ${day.mods.map(m => m.id).join('+')}`)
      const tuned = tune(day, { log })
      if (tuned) return tuned
    }
  }
  // Nothing passed — ship the last candidate with the most generous budget.
  // service.js logs it: nobody has shown this day can be won.
  return { ...withBudget(last ?? generateCandidate(key, 0), BUDGET_FACTORS.at(-1)), unvalidated: true }
}
