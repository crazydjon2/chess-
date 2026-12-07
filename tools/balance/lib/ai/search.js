// Alpha-beta search over what the player could KNOW of the game — the
// positions perception.js considers possible (hidden enemy pieces/mines/
// meteor squares stay hidden — no cheating), with capture quiescence. With
// several possible positions a move is worth its average over them. A turn is "optionally one card, then one move" — cards are
// explored by actually applying them through the real card engine, so the
// search needs no per-card knowledge (see eval.js for how their effects
// are valued).
import { chess, cards, opp, legalMoves, quickMove, quickCard, quickTerminal, kingSquare, dist, advanceOnePly } from '../engine.js'
import { evaluate, pieceValue } from './eval.js'
import { playbookCandidates } from './playbook.js'
import { positionKeys } from './hash.js'
import { forcedWin, alsoWins, canTakeKing } from './mate.js'

const WIN = 100000
// A taken king scores WIN minus the plies it took: sooner is better for the
// winner, later for the loser.
const DECIDED = WIN - 1000

// Search score -> comparable worth: a decided game is worth SURE and a bit more
// the sooner it ends, so that risks and averages still weigh against it.
const SURE = 30
// A king taken in only some of the positions smoke leaves possible: about a rook.
const GUESSED_WIN = 5
const worth = s =>Math.abs(s) > DECIDED ? Math.sign(s) * (SURE + 10 / Math.max(1, WIN - Math.abs(s))) : Math.max(-SURE, Math.min(SURE, s))

export const STRENGTHS = {
  // depth = full plies searched before quiescence, as far as nodes (the
  // per-decision budget) last: few pieces on the board = a deeper look;
  // worlds = how many possible positions to weigh when smoke hides something
  // replies = opponent card plays weighed against each promising move
  // scan = budget for trying EVERY card play, theirs against the chosen move
  // and our own
  // mate = how many moves ahead a forced king capture, cards included, is seen
  // guard = the move about to be played is searched once more with the
  // opponent's card allowed on each of their turns (cardPly plies deep,
  // cardWidth plays per position): a move that loses the king so is dropped
  weak:   { depth: 1, nodes: 1500,  qDepth: 2, cardOptions: 3, noise: 0.35, worlds: 2 },
  normal: { depth: 2, nodes: 10000, qDepth: 4, cardOptions: 5, noise: 0.15, worlds: 4, replies: 3, mate: 2, mateNodes: 5000, scan: 6000 },
  strong: { depth: 12, nodes: 25000, qDepth: 4, cardOptions: 6, noise: 0.05, worlds: 8, checks: 2, replies: 6, mate: 3, mateNodes: 10000, scan: 20000, guard: { depth: 5, nodes: 20000, cardPly: 3, cardWidth: 3 } },
  // Fuzzing only: near-random play to reach weird positions.
  chaos:  { depth: 1, nodes: 300,   qDepth: 0, cardOptions: 2, noise: 25, cardChance: 0.35, worlds: 1 },
}

function victimValue(gs, to) {
  const t = gs.pieces[to]
  if (!t) return 0
  if (t.type === 'king') return (t.hp ?? 1) > 1 ? 50 : 1000
  return pieceValue(t)
}

const moveId = m => (m.play ? m.play.cardId + '@' + m.play.target + ':' : '') + m.from + m.to

function orderMoves(gs, moves, hot = null) {
  for (const m of moves) {
    const v = victimValue(gs, m.to)
    const a = gs.pieces[m.from]
    m.o = v ? 10 * v - (a ? pieceValue(a) * 0.1 : 0) : 0
    if (!v && hot) m.o = Math.min(5, (hot.get(m.from + m.to) ?? 0) * 0.01)
  }
  return moves.sort((x, y) => y.o - x.o)
}

// Could the side NOT to move take the mover's last-life king right now?
function kingHangs(gs) {
  const k = kingSquare(gs, gs.turn)
  if (!k || (gs.pieces[k].hp ?? 1) > 1) return false
  for (const sq in gs.pieces) {
    if (gs.pieces[sq].color === opp(gs.turn) && chess.getLegalMoves(gs, sq).includes(k)) return true
  }
  return false
}

export class Search {
  constructor(me, mem, cfg, rng) {
    this.me = me; this.mem = mem; this.cfg = cfg; this.rng = rng
    this.nodes = 0
    this.path = [] // positions on the way to the one being looked at
    this.table = new Map() // position -> { depth, s, kind, best } already searched
    this.hot = new Map() // quiet moves that refuted something before: try early
    this.cardCache = new Map() // position -> its few card plays worth a look
  }
  out() { return this.nodes > this.cfg.nodes }

  // Score from the perspective of the side to move in `gs`.
  leaf(gs, ply) {
    const t = quickTerminal(gs)
    if (t) return t === 'draw' ? 0 : (t === gs.turn ? WIN - ply : ply - WIN)
    const e = evaluate(gs, this.me, this.mem)
    return gs.turn === this.me ? e : -e
  }

  quiesce(gs, alpha, beta, qd, ply) {
    this.nodes++
    const stand = this.leaf(gs, ply)
    if (Math.abs(stand) > DECIDED || qd <= 0) return stand
    if (stand >= beta) return stand
    if (stand > alpha) alpha = stand
    const caps = orderMoves(gs, legalMoves(gs, gs.turn).filter(m => gs.pieces[m.to] && gs.pieces[m.to].color !== gs.turn))
    for (const m of caps) {
      const v = -this.quiesce(quickMove(gs, m.from, m.to), -beta, -alpha, qd - 1, ply + 1)
      if (v >= beta) return v
      if (v > alpha) alpha = v
      if (this.out()) break
    }
    return alpha
  }

  negamax(gs, depth, alpha, beta, ply = 0, checks = this.cfg.checks ?? 0) {
    this.nodes++
    const t = quickTerminal(gs)
    if (t) return t === 'draw' ? 0 : (t === gs.turn ? WIN - ply : ply - WIN)
    // A king under attack can't be judged standing still: look one ply on.
    if (depth <= 0 && checks > 0 && !this.out() && kingHangs(gs)) { depth = 1; checks-- }
    if (depth <= 0 || this.out()) return this.quiesce(gs, alpha, beta, this.cfg.qDepth, ply)
    const clock = gs.halfMoveClock ?? 0
    if (clock >= 100) return 0 // the 50-move rule
    const { same, full: key } = positionKeys(gs)
    // Back where we have been: no progress. Half of what it's worth, so that
    // whoever is better looks for something else (it isn't a draw by itself).
    if (ply > 0 && clock > 1 && (gs.played?.includes(same) || this.path.includes(same))) return this.leaf(gs, ply) / 2
    const known = clock < 80 ? this.table.get(key) : null
    if (known && known.depth >= depth) {
      const s = known.s > DECIDED ? known.s - ply : known.s < -DECIDED ? known.s + ply : known.s
      if (known.kind === 0 || (known.kind > 0 ? s >= beta : s <= alpha)) return s
    }
    let moves = orderMoves(gs, legalMoves(gs, gs.turn), this.hot)
    // A turn is "maybe a card, then a move": near the top of the tree the
    // opponent's card goes with their move, so "card, move, card and move
    // again" is seen like any plan. Only in the guard search (cfg.cardPly):
    // everywhere it made the bot timid and slow. (Our own cards: at the root.)
    if (ply % 2 === 1 && ply <= (this.cfg.cardPly ?? 0)) {
      const withCards = []
      for (const play of this.cardPlays(gs, key)) {
        for (const m of orderMoves(play.state, legalMoves(play.state, gs.turn))) withCards.push({ ...m, play, o: m.o - 0.5 })
      }
      if (withCards.length) moves = [...moves, ...withCards].sort((x, y) => y.o - x.o)
    }
    if (!moves.length) return -WIN / 2 // stuck = loses (no_moves), modulo rescue cards
    const first = known?.best ? moves.findIndex(m => moveId(m) === known.best) : -1
    if (first > 0) moves.unshift(...moves.splice(first, 1))
    let best = -Infinity, choice = null
    const floor = alpha
    this.path.push(same)
    for (const m of moves) {
      const v = -this.negamax(quickMove(m.play?.state ?? gs, m.from, m.to), depth - 1, -beta, -alpha, ply + 1, checks)
      if (v > best) { best = v; choice = m }
      if (v > alpha) alpha = v
      if (alpha >= beta) {
        if (!gs.pieces[m.to] && !m.play) this.hot.set(m.from + m.to, (this.hot.get(m.from + m.to) ?? 0) + depth * depth)
        break
      }
      if (this.out()) break
    }
    this.path.pop()
    if (!this.out() && clock < 80) this.table.set(key, {
      depth, best: choice && moveId(choice),
      s: best > DECIDED ? best + ply : best < -DECIDED ? best - ply : best, // counted from here, not from the root
      kind: best >= beta ? 1 : best <= floor ? -1 : 0,
    })
    return best
  }

  // The side to move's card plays worth trying here: ones that act around a
  // king (the shield on the king it walks with, a wall on a king's last free
  // square) or on a piece that attacks or is attacked, best by the
  // evaluation first. Through the real card engine: nothing here knows a card.
  cardPlays(gs, key) {
    const color = gs.turn
    const hand = gs.cards?.[color]?.hand
    if (gs.cardPlayedThisTurn || !hand?.length) return []
    let out = this.cardCache.get(key)
    if (out) return out
    const kings = [kingSquare(gs, 'white'), kingSquare(gs, 'black')].filter(Boolean)
    const fights = new Set()
    for (const sq in gs.pieces) {
      const p = gs.pieces[sq]
      if (p.color === 'neutral' || p.frozen) continue
      for (const to of chess.getLegalMoves(gs, sq)) {
        const t = gs.pieces[to]
        if (t && t.color !== p.color && t.color !== 'neutral') { fights.add(sq); fights.add(to) }
      }
    }
    const near = sq => fights.has(sq) || kings.some(k => dist(k, sq) <= 2)
    out = []
    for (const cardId of new Set(hand.map(c => c.id))) {
      let targets
      try { targets = cards.getValidTargets(cardId, gs, color) } catch { targets = [] }
      for (const target of targets) {
        if (!near(target)) continue
        const state = quickCard(gs, color, cardId, target)
        this.nodes++
        out.push({ cardId, target, state, s: evaluate(state, color, this.mem) })
      }
    }
    out = out.sort((a, b) => b.s - a.s).slice(0, this.cfg.cardWidth ?? 2)
    this.cardCache.set(key, out)
    return out
  }

  // All root moves for the side to move, scored (iterative deepening).
  // Moves worse than the best by more than `margin` only get an upper bound.
  rootMoves(gs, margin = 0.3 + this.cfg.noise) {
    let scored = orderMoves(gs, legalMoves(gs, gs.turn)).map(m => ({ ...m, s: 0 }))
    const budget = this.cfg.nodes
    this.cfg = { ...this.cfg }
    for (let d = 1; d <= this.cfg.depth; d++) {
      const pass = []
      let best = -Infinity
      for (const m of scored) {
        const v = -this.negamax(quickMove(gs, m.from, m.to), d - 1, -Infinity, margin - best, 1)
        // out of budget halfway through this move: its score is unfinished
        if (this.out() && d > 1) break
        pass.push({ ...m, s: v, bound: v <= best - margin })
        // The favourite turns out bad at the last moment: time to find another.
        if (pass.length === 1 && d > 1 && v < m.s - 1) this.cfg.nodes = 2 * budget
        if (v > best) best = v
      }
      if (pass.length < scored.length) {
        // Unfinished depth: usable once last depth's favourite has been
        // re-judged — keep what was searched, the rest stays behind it.
        if (pass.length > 1) {
          pass.sort((x, y) => y.s - x.s)
          const floor = pass.at(-1).s
          scored = [...pass, ...scored.slice(pass.length).map((m, i) => ({ ...m, s: Math.min(m.s, floor) - 0.01 * (i + 1) - this.cfg.noise }))]
        }
        break
      }
      scored = pass.sort((x, y) => y.s - x.s)
      if (this.out() || Math.abs(best) > DECIDED) break
    }
    for (const m of scored) m.s += (this.rng() - 0.5) * this.cfg.noise
    return scored.sort((x, y) => y.s - x.s)
  }
}

// Root moves over several possible positions: the average worth, so one
// lucky guess at the king doesn't outweigh everything else. A
// move that is illegal in some of them isn't judged there — trying it costs
// nothing (the board refuses and the next one is played).
function judgeWorlds(worlds, me, mem, cfg, rng) {
  if (worlds.length === 1) {
    const s = new Search(me, mem, cfg, rng)
    return { moves: s.rootMoves(worlds[0]), nodes: s.nodes }
  }
  const each = { ...cfg, nodes: Math.max(400, cfg.nodes * 1.2 / worlds.length), noise: 0 }
  const sum = new Map()
  let nodes = 0
  for (const w of worlds) {
    const s = new Search(me, mem, each, rng)
    for (const m of s.rootMoves(w, 6)) {
      const k = m.from + '-' + m.to
      const e = sum.get(k) ?? { from: m.from, to: m.to, t: 0, n: 0 }
      // Taking the king in one guess is a hope, not a won game: a sure win
      // in every world is found by findWin. Weighed like this, a queen
      // isn't thrown into the smoke on the chance the king stands there.
      e.t += m.s > DECIDED ? GUESSED_WIN : worth(m.s); e.n++
      sum.set(k, e)
    }
    nodes += s.nodes
  }
  const moves = [...sum.values()].map(e => ({ from: e.from, to: e.to, s: e.t / e.n + (rng() - 0.5) * cfg.noise }))
  return { moves: moves.sort((a, b) => b.s - a.s), nodes }
}

// A card's outcome may be random (the engine rolls inside applyCardEffect —
// e.g. which type an unstable piece turns into). Looking at ONE roll while
// deciding would be peeking at a future the real play won't have, so a
// card is judged over several rolls (identical results collapse to one,
// so deterministic cards cost nothing extra).
const ROLLS = 3
function cardOutcomes(view, me, cardId, target) {
  const out = [], seen = new Set()
  for (let i = 0; i < ROLLS; i++) {
    const s = quickCard(view, me, cardId, target)
    const key = JSON.stringify({ ...s, cards: 0, actionLog: 0, moveHistory: 0, played: 0 })
    if (seen.has(key)) continue
    seen.add(key)
    out.push(s)
  }
  return out
}

// What the opponent could grab next turn (their best capture, by value).
function bestEnemyCapture(gs, me) {
  let best = 0
  for (const sq in gs.pieces) {
    const p = gs.pieces[sq]
    if (p.color === me || p.color === 'neutral' || p.frozen) continue
    for (const to of chess.getLegalMoves(gs, sq)) {
      const t = gs.pieces[to]
      if (t && t.color === me) best = Math.max(best, victimValue(gs, to))
    }
  }
  return best
}

// Cheap first look at a card play: let one ply of time pass through the
// engine's upkeep (so delayed effects — a cursed piece's new type, a fog
// zone, a meteor countdown — have landed), then value the position minus
// whatever the opponent could still take. That's what catches "that enemy
// piece was bothering me and now it can't". The card doesn't end the turn,
// so the best capture it leaves open is looked at too.
function quickLook(state, me, mem) {
  const settle = later => evaluate(later, me, mem) - 0.9 * Math.min(bestEnemyCapture(later, me), 50)
  let top = null, won = 0
  for (const m of legalMoves(state, me)) {
    const v = state.pieces[m.to]?.color === opp(me) ? victimValue(state, m.to) : 0
    if (v > won) { won = v; top = m }
  }
  const quiet = settle(advanceOnePly(state, me))
  return top ? Math.max(quiet, settle(quickMove(state, top.from, top.to))) : quiet
}

// Card candidates worth searching: every legal target gets the quick look
// (averaged over rolls), keep the best few per card plus a random one so
// unusual uses still get tried.
function cardCandidates(view, me, mem, cfg, rng) {
  if (view.cardPlayedThisTurn) return { cands: [], looks: new Map() }
  const hand = view.cards?.[me]?.hand ?? []
  const seen = new Set()
  const out = []
  const looks = new Map() // every play looked at -> its quick score
  for (const c of hand) {
    if (seen.has(c.id)) continue
    seen.add(c.id)
    let targets
    try { targets = cards.getValidTargets(c.id, view, me) } catch { targets = [] }
    if (!targets.length) continue
    const scored = targets.map(t => {
      const outcomes = cardOutcomes(view, me, c.id, t)
      const s = outcomes.reduce((a, o) => a + quickLook(o, me, mem), 0) / outcomes.length
      return { cardId: c.id, target: t, s: s + (rng() - 0.5) * 0.05 }
    }).sort((a, b) => b.s - a.s)
    for (const x of scored) looks.set(x.cardId + '@' + x.target, x.s)
    out.push(...scored.slice(0, cfg.cardOptions))
    if (scored.length > cfg.cardOptions) out.push(scored[cfg.cardOptions + Math.floor(rng() * (scored.length - cfg.cardOptions))])
  }
  return { cands: out, looks }
}

// EVERY legal card play of the side to move, each followed by a real (short)
// search: a move, the reply, then captures. The quick look can't see a card
// that wins nothing by itself but leaves a piece without a way out. Returns
// the best few; plays worse than those only got as far as proving it.
// Cheap because all these positions share one table of searched ones.
function scanPlays(gs, cfg, rng, count, nodes, alpha = -Infinity) {
  const color = gs.turn, out = []
  if (gs.cardPlayedThisTurn) return { plays: out, nodes: 0 }
  const s = new Search(color, {}, { ...cfg, nodes, qDepth: 2, checks: 0 }, rng)
  for (const cardId of new Set((gs.cards?.[color]?.hand ?? []).map(c => c.id))) {
    for (const target of cards.getValidTargets(cardId, gs, color)) {
      if (s.out()) break
      const bar = out.length < count ? alpha : Math.max(alpha, out.at(-1).s)
      const v = worth(s.negamax(quickCard(gs, color, cardId, target), 2, bar, Infinity))
      if (v <= bar) continue
      out.push({ cardId, target, s: v })
      out.sort((a, b) => b.s - a.s)
      if (out.length > count) out.pop()
    }
  }
  return { plays: out, nodes: s.nodes }
}

// Where `color` would most want to play this card, best first: how we guess
// the square of a card the opponent played in secret.
export function likelyTargets(gs, color, cardId, count) {
  const state = { ...gs, turn: color, cardPlayedThisTurn: false, cards: { ...gs.cards, [color]: { hand: [{ id: cardId }], used: [] } } }
  const bonus = new Map(playbookCandidates(state, color).map(p => [p.target, p.bonus]))
  return cards.getValidTargets(cardId, state, color)
    .map(target => ({ target, s: quickLook(quickCard(state, color, cardId, target), color, {}) + (bonus.get(target) ?? 0) }))
    .sort((a, b) => b.s - a.s).slice(0, count).map(x => x.target)
}

const MAX_PLAYS = 10

// A forced king capture that works in every position considered possible.
function findWin(worlds, cfg) {
  if (cfg.cardChance) return null // (fuzzing plays on)
  // Any level takes a king it can take.
  const now = canTakeKing(worlds[0], worlds[0].turn)
  if (now && worlds.every(w => w.pieces[now.to]?.type === 'king' && w.pieces[now.to].hp <= 1 && w.pieces[now.from] && chess.getLegalMoves(w, now.from).includes(now.to))) return { move: now }
  if (!cfg.mate) return null
  const win = forcedWin(worlds[0], cfg.mate, 3 * cfg.mateNodes)
  return win && worlds.slice(1, cfg.worlds).every(w => alsoWins(w, win, cfg.mate, cfg.mateNodes)) ? win : null
}

// Own card plays after which some move isn't lost by force. Asked only when
// every move without a card is.
const MAX_RESCUES = 5
const RESCUE_NODES = 60000
function rescues(gs, me, plays, cfg) {
  const out = []
  let left = RESCUE_NODES
  for (const c of plays) {
    const after = quickCard(gs, me, c.cardId, c.target)
    const safe = orderMoves(after, legalMoves(after, me)).some(m => {
      if (left <= 0) return false
      const next = quickMove(after, m.from, m.to)
      const spent = { nodes: 0 }
      const lost = forcedWin(next, 2, Math.min(left, cfg.mateNodes), spent)
      left -= spent.nodes
      return !lost
    })
    if (safe) out.push(c)
    if (left <= 0 || out.length >= MAX_RESCUES) break
  }
  return out
}

// One full decision for `me`: maybe a card, then an ordered list of moves
// (best first — the caller falls back down the list if the real board
// rejects one, e.g. a slide into a fog-hidden piece).
// `worlds` = the positions perceive() returned.
export function decide(worlds, me, mem, cfg, rng) {
  const view = worlds[0]
  let nodes = 0
  let card = null
  // Fuzzing: sometimes play any card at any legal target, sensible or not.
  if (cfg.cardChance && !view.cardPlayedThisTurn && rng() < cfg.cardChance) {
    const hand = view.cards?.[me]?.hand ?? []
    if (hand.length) {
      const c = hand[Math.floor(rng() * hand.length)]
      let targets = []
      try { targets = cards.getValidTargets(c.id, view, me) } catch { targets = [] }
      if (targets.length) card = { cardId: c.id, target: targets[Math.floor(rng() * targets.length)] }
    }
  }
  const win = findWin(worlds, cfg)
  if (win?.card) return { card: win.card, moves: null, score: null, nodes }
  let cands = [], all = []
  if (!card && !win) {
    const generic = cardCandidates(view, me, mem, cfg, rng)
    // Human intents (playbook.js) propose plays the generic look would
    // miss, each with the long-term value a person sees in it.
    const human = playbookCandidates(view, me).slice(0, cfg.cardOptions + 2)
    const byKey = new Map(generic.cands.map(c => [c.cardId + '@' + c.target, { ...c, bonus: 0 }]))
    for (const h of human) {
      const k = h.cardId + '@' + h.target
      byKey.set(k, { ...(byKey.get(k) ?? { cardId: h.cardId, target: h.target }), bonus: h.bonus, why: h.why })
    }
    // A full comparison is expensive: only the most promising plays get one.
    if (cfg.scan) {
      const still = new Search(me, {}, { ...cfg, nodes: cfg.scan, qDepth: 2, checks: 0 }, rng)
      const base = worth(still.negamax(view, 2, -Infinity, Infinity))
      const found = scanPlays(view, cfg, rng, 3, cfg.scan, base + THREAT)
      nodes += still.nodes + found.nodes
      for (const f of found.plays) {
        const k = f.cardId + '@' + f.target
        byKey.set(k, { bonus: 0, ...byKey.get(k), cardId: f.cardId, target: f.target, gain: f.s - base })
      }
    }
    const promise = c => c.gain ? 100 + c.gain : (generic.looks.get(c.cardId + '@' + c.target) ?? -Infinity) + (c.bonus ?? 0)
    cands = [...byKey.values()].sort((a, b) => promise(b) - promise(a)).slice(0, MAX_PLAYS)
    all = [...generic.looks].sort((a, b) => b[1] - a[1]).map(([k]) => ({ cardId: k.split('@')[0], target: k.split('@')[1] }))
  }
  if (cands.length) {
    const few = worlds.slice(0, 2)
    // Card or no card is decided at ONE shared, equal depth: comparing a
    // deep no-card search against shallower card searches is biased (a
    // shallow search misses replies and looks rosier), which made the AI
    // throw cards away for nothing.
    // The whole comparison shares one budget, however many plays there are.
    const share = cfg.nodes / (cands.length + 1)
    const cmpCfg = { ...cfg, depth: Math.min(cfg.depth, 2), nodes: Math.max(600, Math.min(cfg.nodes / 4, share)), qDepth: Math.min(cfg.qDepth, 2), noise: 0, mate: cfg.mate && 2, mateNodes: 2500, scan: 0 }
    const judge = (states, replies) => {
      const r = judgeWorlds(states, me, mem, cmpCfg, rng)
      nodes += r.nodes
      const moves = replies ? weighCardReplies(states, me, r.moves, cmpCfg, rng) : r.moves
      return moves[0] ? { ...moves[0], s: worth(moves[0].s) } : { s: -SURE }
    }
    // If an enemy card threatens something whatever we move, our own card may
    // be the answer: then every play is judged against their cards as well.
    const plain = judge(few, false), wary = judge(few, true)
    const alert = (wary.risk ?? 0) >= 1 || wary.s < plain.s - 1
    let best = alert ? wary.s : plain.s
    if (cfg.mate && wary.s <= -SURE) {
      const saving = rescues(view, me, all, cmpCfg)
      const key = c => c.cardId + '@' + c.target
      const known = new Set(cands.map(key))
      cands.push(...saving.filter(c => !known.has(key(c))))
    }
    for (const c of cands) {
      // averaged over rolls — a gamble is worth its expected outcome
      const outcomes = cardOutcomes(view, me, c.cardId, c.target)
      const score = (few.length > 1
        ? judge(few.map(w => quickCard(w, me, c.cardId, c.target)), alert).s
        : outcomes.reduce((a, o) => a + judge([o], alert).s, 0) / outcomes.length) + (c.bonus ?? 0)
      // Playing a card must beat holding it (its hand value is already in
      // the eval) by a small margin.
      if (score > best + 0.25) { best = score; card = c }
    }
  }
  // With a card chosen, the move is searched only AFTER the card has really
  // been played (the caller re-asks via searchMoves on the real board) —
  // otherwise it'd be planned around an imagined roll.
  if (card) return { card, moves: null, score: null, nodes }
  const res = searchMoves(worlds, me, mem, cfg, rng, win)
  return { card: null, moves: res.moves, score: res.score, nodes: nodes + res.nodes }
}

// ── The opponent's cards ────────────────────────────────────────────────
// The search itself moves pieces only. What the opponent could do by playing
// a card first is asked separately, through the same engine and the same
// quick look we use for our own hand — so any card, present or future, counts.

// Captures a card makes possible that weren't there without it: the square a
// line opens through depends on our move, so this is looked up per move.
export function strikes(gs, me) {
  const them = opp(me)
  const theirs = Object.keys(gs.pieces).filter(sq => gs.pieces[sq].color === them)
  const out = []
  let plain = null
  for (const id of new Set((gs.cards?.[them]?.hand ?? []).map(c => c.id))) {
    for (const target of cards.getValidTargets(id, gs, them)) {
      const after = quickCard(gs, them, id, target)
      if (after.pieces === gs.pieces && after.board === gs.board) continue // nothing changed right away
      plain ??= new Map(theirs.map(sq => [sq, new Set(chess.getLegalMoves(gs, sq))]))
      for (const from of theirs) {
        if (!after.pieces[from]) continue
        for (const to of chess.getLegalMoves(after, from)) {
          if (after.pieces[to]?.color !== me || plain.get(from).has(to)) continue
          out.push({ cardId: id, target, s: victimValue(after, to) })
        }
      }
    }
  }
  return out.sort((a, b) => b.s - a.s).slice(0, 2)
}

// How much better the opponent (to move in `gs`) does with a card than
// without one, and what `gs` is worth to them without.
// Only real gains count: below THREAT it's the noise of a short search.
const THREAT = 0.75
function cardThreat(gs, me, plays, cfg, rng, budget) {
  const them = opp(me)
  const look = (state, alpha = -Infinity) => {
    const s = new Search(them, {}, { ...cfg, nodes: 3000, qDepth: 2, checks: 0 }, rng)
    const v = worth(s.negamax(state, 2, alpha, Infinity))
    budget.nodes -= s.nodes
    return v
  }
  const base = look(gs)
  let best = base + THREAT
  const tried = new Set()
  for (const p of [...strikes(gs, me), ...plays]) {
    const key = p.cardId + '@' + p.target
    if (tried.has(key) || best >= SURE || budget.nodes <= 0) continue
    tried.add(key)
    if (!cards.getValidTargets(p.cardId, gs, them).includes(p.target)) continue
    const outcomes = cardOutcomes(gs, them, p.cardId, p.target)
    best = Math.max(best, outcomes.reduce((a, o) => a + look(o, outcomes.length > 1 ? undefined : best), 0) / outcomes.length)
  }
  return { base, risk: best > base + THREAT ? best - base : 0 }
}

// Re-ranks the best moves by what the opponent's cards could do to them.
// LOST: the king falls by force, but the opponent still has to find how.
const LOST = SURE + 2
// A card risk lowers a move, but never below a king lost by force: a loss
// that is only feared still beats one that is proven.
const withRisk = (s, risk) => Math.max(s - 0.8 * risk, Math.min(s, -SURE) - 1)
const MAX_JUDGED = 8 // (more while everything looked at loses something)
function weighCardReplies(worlds, me, ranked, cfg, rng) {
  const them = opp(me)
  if (!cfg.replies || !ranked.length) return ranked
  const moves = ranked.map(m => ({ ...m, s: worth(m.s) }))
  const armed = worlds[0].cards?.[them]?.hand?.length > 0
  const few = worlds.slice(0, 2)
  const judged = []
  const budget = { nodes: cfg.nodes }
  let best = -Infinity, i = 0
  for (; i < moves.length && (budget.nodes > 0 || best <= -SURE) && moves[i].s > best && (i < MAX_JUDGED || best < moves[0].s - 3); i++) {
    const m = moves[i]
    let risk = 0, s = m.s, lost = 0
    const nexts = few.filter(w => w.pieces[m.from]).map(w => quickMove(w, m.from, m.to))
      .filter(next => !quickTerminal(next)) // taking the king ends it first
    if (cfg.mate) lost = nexts.filter(next => forcedWin(next, cfg.mate, cfg.mateNodes)).length / few.length
    if (lost < 1) nexts.forEach(next => {
      if (!armed) return
      // Their most promising plays against this very move: what it vacates,
      // blocks or leaves unguarded decides where a card hurts.
      const plays = cardCandidates(next, them, {}, { cardOptions: cfg.replies }, rng).cands
        .sort((a, b) => b.s - a.s).slice(0, cfg.replies)
      const t = cardThreat(next, me, plays, cfg, rng, budget)
      risk = Math.max(risk, t.risk)
      if (m.bound) s = Math.min(s, -t.base) // never searched exactly
    })
    s = withRisk(s, risk)
    if (lost === 1) s = Math.min(s, s / 100 - LOST)
    else if (lost) s = Math.min(s, s * (1 - lost) - SURE * lost)
    judged.push({ ...m, s, risk, nexts, lost })
    best = Math.max(best, s)
  }
  // The move about to be played faces every card play they have; if one
  // refutes it, the next best is tried.
  if (armed && cfg.scan) {
    let left = cfg.scan
    for (const checked = new Set(); left > 0;) {
      judged.sort((x, y) => y.s - x.s)
      const top = judged[0]
      if (checked.has(top) || top.lost) break
      checked.add(top)
      if (cfg.guard && top.s > -SURE) {
        const lost = top.nexts.some(next => {
          const g = losesToCards(next, me, cfg, rng)
          left -= g.nodes
          return g.lost
        })
        if (lost) { top.s = Math.min(top.s, -LOST); continue }
      }
      let risk = 0
      for (const next of top.nexts) {
        const bare = new Search(them, {}, { ...cfg, nodes: 3000, qDepth: 2, checks: 0 }, rng)
        const base = worth(bare.negamax(next, 2, -Infinity, Infinity))
        const found = scanPlays(next, cfg, rng, 1, left, base + Math.max(THREAT, top.risk))
        left -= bare.nodes + found.nodes
        if (!found.plays.length) continue
        const { cardId, target } = found.plays[0]
        const sure = cardOutcomes(next, them, cardId, target)
        // (a lucky roll isn't a threat: average it)
        const gain = sure.length === 1 ? found.plays[0].s - base
          : sure.reduce((a, o) => a + worth(new Search(them, {}, { ...cfg, nodes: 3000, qDepth: 2, checks: 0 }, rng).negamax(o, 2, -Infinity, Infinity)), 0) / sure.length - base
        risk = Math.max(risk, gain)
      }
      if (risk > top.risk) { top.s = withRisk(top.s, risk - top.risk); top.risk = risk }
    }
    best = Math.max(...judged.map(m => m.s))
  }
  // the ones not looked at never pass the best of those that were
  return [...judged.map(({ nexts, lost, ...m }) => m), ...moves.slice(i).map(m => ({ ...m, s: Math.min(m.s, best) }))].sort((x, y) => y.s - x.s)
}

// "Card and move, then card and move again" is a plan the checks above see
// only the first step of. Here the opponent may play a card on each of their
// turns; only a lost king counts.
function losesToCards(next, me, cfg, rng) {
  const s = new Search(me, {}, { ...cfg, ...cfg.guard, checks: 0 }, rng)
  // only a depth searched to the end counts: a cut-off one says anything
  for (let d = 2; d <= cfg.guard.depth; d++) {
    const v = -s.negamax(next, d, -Infinity, Infinity, 1)
    if (s.out()) break
    if (v <= -SURE) return { lost: true, nodes: s.nodes }
  }
  return { lost: false, nodes: s.nodes }
}

export function searchMoves(worlds, me, mem, cfg, rng, win = findWin(worlds, cfg)) {
  // (with hidden pieces about, the others stay ranked in case it's refused)
  if (win && !win.card && worlds.length === 1) return { moves: [{ ...win.move, s: WIN / 2 }], score: WIN / 2, nodes: 0 }
  const { moves: ranked, nodes } = judgeWorlds(worlds.slice(0, cfg.worlds ?? 1), me, mem, cfg, rng)
  let moves = weighCardReplies(worlds, me, ranked, cfg, rng)
  if (win && !win.card) moves = [{ ...win.move, s: WIN / 2 }, ...moves.filter(m => m.from !== win.move.from || m.to !== win.move.to)]
  return { moves, score: moves.length ? moves[0].s : -WIN, nodes }
}

export { WIN }
