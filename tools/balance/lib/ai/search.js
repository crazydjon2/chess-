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

const WIN = 100000

export const STRENGTHS = {
  // depth = full plies searched before quiescence; nodes = per-decision budget;
  // worlds = how many possible positions to weigh when smoke hides something
  // replies = opponent card plays weighed against each promising move
  weak:   { depth: 1, nodes: 1500,  qDepth: 2, cardOptions: 3, noise: 0.35, worlds: 2 },
  normal: { depth: 2, nodes: 10000, qDepth: 4, cardOptions: 5, noise: 0.15, worlds: 4, replies: 3 },
  strong: { depth: 4, nodes: 25000, qDepth: 4, cardOptions: 6, noise: 0.05, worlds: 8, checks: 2, replies: 6 },
  // Fuzzing only: near-random play to reach weird positions.
  chaos:  { depth: 1, nodes: 300,   qDepth: 0, cardOptions: 2, noise: 25, cardChance: 0.35, worlds: 1 },
}

function victimValue(gs, to) {
  const t = gs.pieces[to]
  if (!t) return 0
  if (t.type === 'king') return (t.hp ?? 1) > 1 ? 50 : 1000
  return pieceValue(t)
}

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

class Search {
  constructor(me, mem, cfg, rng) {
    this.me = me; this.mem = mem; this.cfg = cfg; this.rng = rng
    this.nodes = 0
    this.hot = new Map() // quiet moves that refuted something before: try early
  }
  out() { return this.nodes > this.cfg.nodes }

  // Score from the perspective of the side to move in `gs`.
  leaf(gs) {
    const t = quickTerminal(gs)
    if (t) return t === 'draw' ? 0 : (t === gs.turn ? WIN : -WIN)
    const e = evaluate(gs, this.me, this.mem)
    return gs.turn === this.me ? e : -e
  }

  quiesce(gs, alpha, beta, qd) {
    this.nodes++
    const stand = this.leaf(gs)
    if (Math.abs(stand) >= WIN || qd <= 0) return stand
    if (stand >= beta) return stand
    if (stand > alpha) alpha = stand
    const caps = orderMoves(gs, legalMoves(gs, gs.turn).filter(m => gs.pieces[m.to] && gs.pieces[m.to].color !== gs.turn))
    for (const m of caps) {
      const v = -this.quiesce(quickMove(gs, m.from, m.to), -beta, -alpha, qd - 1)
      if (v >= beta) return v
      if (v > alpha) alpha = v
      if (this.out()) break
    }
    return alpha
  }

  negamax(gs, depth, alpha, beta, checks = this.cfg.checks ?? 0) {
    this.nodes++
    const t = quickTerminal(gs)
    if (t) return t === 'draw' ? 0 : (t === gs.turn ? WIN + depth : -WIN - depth)
    // A king under attack can't be judged standing still: look one ply on.
    if (depth <= 0 && checks > 0 && !this.out() && kingHangs(gs)) { depth = 1; checks-- }
    if (depth <= 0 || this.out()) return this.quiesce(gs, alpha, beta, this.cfg.qDepth)
    const moves = orderMoves(gs, legalMoves(gs, gs.turn), this.hot)
    if (!moves.length) return -WIN / 2 // stuck = loses (no_moves), modulo rescue cards
    let best = -Infinity
    for (const m of moves) {
      const v = -this.negamax(quickMove(gs, m.from, m.to), depth - 1, -beta, -alpha, checks)
      if (v > best) best = v
      if (v > alpha) alpha = v
      if (alpha >= beta) {
        if (!gs.pieces[m.to]) this.hot.set(m.from + m.to, (this.hot.get(m.from + m.to) ?? 0) + depth * depth)
        break
      }
      if (this.out()) break
    }
    return best
  }

  // All root moves for the side to move, scored (iterative deepening).
  // Moves worse than the best by more than `margin` only get an upper bound.
  rootMoves(gs, margin = 0.3 + this.cfg.noise) {
    let scored = orderMoves(gs, legalMoves(gs, gs.turn)).map(m => ({ ...m, s: 0 }))
    for (let d = 1; d <= this.cfg.depth; d++) {
      const pass = []
      let best = -Infinity
      for (const m of scored) {
        const v = -this.negamax(quickMove(gs, m.from, m.to), d - 1, -Infinity, margin - best)
        // out of budget halfway through this move: its score is unfinished
        if (this.out() && d > 1) break
        pass.push({ ...m, s: v, bound: v <= best - margin })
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
      if (this.out() || Math.abs(best) >= WIN) break
    }
    for (const m of scored) m.s += (this.rng() - 0.5) * this.cfg.noise
    return scored.sort((x, y) => y.s - x.s)
  }
}

// Root moves over several possible positions: the average score, a won or
// lost king capped so one lucky guess doesn't outweigh everything else. A
// move that is illegal in some of them isn't judged there — trying it costs
// nothing (the board refuses and the next one is played).
const SURE = 30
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
      e.t += Math.max(-SURE, Math.min(SURE, m.s)); e.n++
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
    const key = JSON.stringify({ ...s, cards: 0, actionLog: 0, moveHistory: 0 })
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
  let cands = []
  if (!card) {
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
    const promise = c => (generic.looks.get(c.cardId + '@' + c.target) ?? -Infinity) + (c.bonus ?? 0)
    cands = [...byKey.values()].sort((a, b) => promise(b) - promise(a)).slice(0, MAX_PLAYS)
  }
  if (cands.length) {
    const few = worlds.slice(0, 2)
    // Card or no card is decided at ONE shared, equal depth: comparing a
    // deep no-card search against shallower card searches is biased (a
    // shallow search misses replies and looks rosier), which made the AI
    // throw cards away for nothing.
    // The whole comparison shares one budget, however many plays there are.
    const share = cfg.nodes / (cands.length + 1)
    const cmpCfg = { ...cfg, depth: Math.min(cfg.depth, 2), nodes: Math.max(600, Math.min(cfg.nodes / 4, share)), qDepth: Math.min(cfg.qDepth, 2), noise: 0 }
    const judge = (states, replies) => {
      const r = judgeWorlds(states, me, mem, cmpCfg, rng)
      nodes += r.nodes
      const moves = replies ? weighCardReplies(states, me, r.moves, cmpCfg, rng) : r.moves
      return moves[0] ?? { s: -WIN }
    }
    // If an enemy card threatens something whatever we move, our own card may
    // be the answer: then every play is judged against their cards as well.
    const plain = judge(few, false), wary = judge(few, true)
    const alert = (wary.risk ?? 0) >= 1 || wary.s < plain.s - 1
    let best = alert ? wary.s : plain.s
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
  const res = searchMoves(worlds, me, mem, cfg, rng)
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
  const cap = v => Math.max(-SURE, Math.min(SURE, v))
  const look = (state, alpha = -Infinity) => {
    const s = new Search(them, {}, { ...cfg, nodes: 3000, qDepth: 2, checks: 0 }, rng)
    const v = cap(s.negamax(state, 2, alpha, Infinity))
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
const MAX_JUDGED = 8 // (more while everything looked at loses something)
function weighCardReplies(worlds, me, moves, cfg, rng) {
  const them = opp(me)
  if (!cfg.replies || !moves.length || !worlds[0].cards?.[them]?.hand?.length) return moves
  const few = worlds.slice(0, 2)
  // Their most promising plays if we did nothing: plans that don't hinge on
  // our exact move (a meteor on a stuck piece, a shield, a wall...).
  const plays = few.map(w => cardCandidates(advanceOnePly(w, me), them, {}, { cardOptions: cfg.replies }, rng).cands
    .sort((a, b) => b.s - a.s).slice(0, cfg.replies))
  const judged = []
  const budget = { nodes: cfg.nodes }
  let best = -Infinity, i = 0
  for (; i < moves.length && budget.nodes > 0 && moves[i].s > best && (i < MAX_JUDGED || best < moves[0].s - 3); i++) {
    const m = moves[i]
    let risk = 0, s = m.s
    few.forEach((w, n) => {
      // taking the king ends it first
      if (!w.pieces[m.from] || quickTerminal(quickMove(w, m.from, m.to))) return
      const t = cardThreat(quickMove(w, m.from, m.to), me, plays[n], cfg, rng, budget)
      risk = Math.max(risk, t.risk)
      if (m.bound) s = Math.min(s, -t.base) // never searched exactly
    })
    judged.push({ ...m, s: s - 0.8 * risk, risk })
    best = Math.max(best, s - 0.8 * risk)
  }
  // the ones not looked at never pass the best of those that were
  return [...judged, ...moves.slice(i).map(m => ({ ...m, s: Math.min(m.s, best) }))].sort((x, y) => y.s - x.s)
}

export function searchMoves(worlds, me, mem, cfg, rng) {
  const { moves: ranked, nodes } = judgeWorlds(worlds.slice(0, cfg.worlds ?? 1), me, mem, cfg, rng)
  const moves = weighCardReplies(worlds, me, ranked, cfg, rng)
  return { moves, score: moves.length ? moves[0].s : -WIN, nodes }
}

export { WIN }
