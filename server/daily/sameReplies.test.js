// The daily challenge is the same game for everybody: the same army and the
// same play get the same answers, down to the dice.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { generateCandidate, withBudget } from './generate.js'
import { BOT_LEVELS, createDailyRoom, onRoomUpdate, disposeBot } from '../bot.js'
import * as rooms from '../rooms.js'
import { legalMoves } from '../../tools/balance/lib/engine.js'
import { getValidTargets } from '../../client/src/game/cards.js'
import { seededRandom } from '../../client/src/game/random.js'

const army = { rook: 1, knight: 2, queen: 1, pawn: 3 }
const hand = ['unstable', 'smoke_screen', 'meteor']

async function play(level, player, { reversed, offers } = {}) {
  const spec = {
    ...withBudget(generateCandidate('2026-12-05', 0), 200), botLevel: level, maxPieces: 20, banned: [],
    freeCards: [], enemyFirst: false, mines: [], playerMines: [], playerColor: 'white',
  }
  spec.enemy = { ...spec.enemy, cards: ['smoke_screen', 'unstable', 'meteor'] }
  const sockets = new Map()
  const io = { sockets: { sockets }, to: () => ({ emit() {} }) }
  const me = { id: `me-${Math.random()}`, data: {}, join() {}, leave() {}, emit(ev, p) { if (ev === 'game_error') throw new Error(p.message) } }
  sockets.set(me.id, me)
  const { code } = createDailyRoom(io, me, { name: 'x', spec })
  const room = rooms.getRoomByCode(code)

  const { rows, cols } = spec.board
  const free = []
  for (let r = 1; r <= Math.min(2, rows); r++) for (let c = 0; c < cols; c++) {
    const sq = String.fromCharCode(97 + c) + r
    if (!spec.board.blockedCells.includes(sq) && !(spec.neutral ?? []).includes(sq)) free.push(sq)
  }
  const items = Object.entries(army).flatMap(([t, n]) => Array(n).fill(t))
    .map((pieceType, i) => ({ kind: 'piece', pieceType, square: free[i + 1] }))
    .concat(hand.map(cardId => ({ kind: 'card', cardId })))
  rooms.handleDraftPick(io, me, { kind: 'piece', pieceType: 'king', square: free[0] })
  for (const it of reversed ? items.reverse() : items) rooms.handleDraftPick(io, me, it)
  rooms.handleDraftDone(io, me)
  expect(room.match.phase).toBe('battle')

  const rng = seededRandom(player)
  const pick = list => list[Math.floor(rng() * list.length)]
  for (let turn = 0; turn < 10 && room.match.phase === 'battle'; turn++) {
    const gs = room.match.gameState
    if (hand[turn] && gs.cards.white.hand.some(c => c.id === hand[turn])) {
      const targets = [...getValidTargets(hand[turn], gs, 'white')].sort()
      if (targets.length) rooms.handlePlayCard(io, me, { cardId: hand[turn], target: pick(targets) })
    }
    if (room.match.phase !== 'battle') break
    const now = room.match.gameState
    const key = m => m.from + m.to
    // (kings left alone, so the game goes on)
    const moves = legalMoves(now, 'white').filter(m => now.pieces[m.to]?.type !== 'king').sort((a, b) => (key(a) < key(b) ? -1 : 1))
    if (!moves.length) break
    const m = pick(moves)
    rooms.handleMove(io, me, { ...m, promotion: 'queen' })
    if (offers && turn % 3 === 1 && room.match.phase === 'battle') rooms.handleOfferDraw(io, me)
    const until = Date.now() + 20000
    while (room.match.phase === 'battle' && (room.match.gameState.turn !== 'white' || room.bot.busy)) {
      if (Date.now() > until) throw new Error('the bot is stuck')
      await new Promise(r => setTimeout(r, 5))
    }
  }
  disposeBot(room)
  return room.match.gameState.actionLog.map(e => JSON.stringify([e.kind, e.color, e.from, e.to, e.cardId, e.target, e.snapshot.pieces]))
}

describe('daily challenge', { timeout: 120000 }, () => {
  const think = {}
  beforeAll(() => { rooms.setBotHook(onRoomUpdate); for (const l in BOT_LEVELS) { think[l] = BOT_LEVELS[l].think; BOT_LEVELS[l].think = [0, 1] } })
  afterAll(() => { rooms.setBotHook(null); for (const l in BOT_LEVELS) BOT_LEVELS[l].think = think[l] })

  const LEVELS = process.env.WIDE ? ['weak', 'normal', 'strong'] : ['weak', 'normal']
  const GAMES = process.env.WIDE ? 8 : 3
  for (const level of LEVELS) for (let g = 0; g < GAMES; g++) {
    it(`answers the same play the same way (${level}, game ${g + 1})`, async () => {
      const first = await play(level, `player ${g}`)
      expect(first.length).toBeGreaterThan(6)
      expect(await play(level, `player ${g}`, { reversed: true })).toEqual(first)
      // (the bot may accept the draw: then the game up to there)
      const offered = await play(level, `player ${g}`, { offers: true })
      expect(offered).toEqual(first.slice(0, offered.length))
    })
  }
})
