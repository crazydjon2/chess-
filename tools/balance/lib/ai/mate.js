// Can a side take the enemy king by force, cards included? The main search
// (search.js) moves pieces only and judges cards by a quick look, which
// misses plays that win nothing by themselves — a wall on the king's last
// free square, then a check. Here EVERY legal card play is tried, followed by
// attacks on the king, against every reply of the defender (their cards too).
// Cards go through the real engine, so nothing here knows any of them.
import { chess, cards, opp, legalMoves, quickMove, quickCard, quickTerminal, kingSquare } from '../engine.js'

const ROLLS = 3 // a card with a random outcome has to win on each of these

const moveKey = m => m.from + m.to

// The move that takes the enemy king right now, or null.
export function canTakeKing(gs, by) {
  const k = kingSquare(gs, opp(by))
  if (!k || (gs.pieces[k].hp ?? 1) > 1) return null
  for (const sq in gs.pieces) {
    if (gs.pieces[sq].color === by && chess.getLegalMoves(gs, sq).includes(k)) return { from: sq, to: k }
  }
  return null
}

// Nothing but new pieces on empty squares: that never opens a line.
function onlyAdds(before, after) {
  if (before.board !== after.board) return false
  for (const sq in before.pieces) if (after.pieces[sq] !== before.pieces[sq]) return false
  return true
}

class Mate {
  constructor(nodes) { this.left = nodes; this.replies = new Map() }

  *plays(gs, color) {
    if (gs.cardPlayedThisTurn) return
    for (const id of new Set((gs.cards?.[color]?.hand ?? []).map(c => c.id))) {
      for (const target of cards.getValidTargets(id, gs, color)) {
        if (this.left <= 0) return
        this.left--
        yield { cardId: id, target, after: quickCard(gs, color, id, target) }
      }
    }
  }

  // Moves after which the enemy king could be taken.
  checks(gs) {
    const me = gs.turn, out = []
    for (const m of legalMoves(gs, me)) {
      if (this.left-- <= 0) break
      const next = quickMove(gs, m.from, m.to)
      if (canTakeKing(next, me)) out.push({ ...m, next })
    }
    // taking something with check first: it tends to leave fewer defenders
    return out.sort((a, b) => !!gs.pieces[b.to] - !!gs.pieces[a.to])
  }

  // The side to move takes the king within `n` of its own moves whatever the
  // other side does -> how it starts ({ card?, move }), or null.
  wins(gs, n) {
    if (this.left <= 0) return null
    const now = canTakeKing(gs, gs.turn)
    this.left--
    if (now) return { move: now }
    const plain = n > 1 ? this.checks(gs) : []
    for (const m of plain) if (this.holds(m.next, n - 1, moveKey(m))) return { move: m }
    for (const { cardId, target, after } of this.plays(gs, gs.turn)) {
      const move = this.follow(gs, after, n, plain)
      if (!move) continue
      let sure = true
      for (let i = 1; i < ROLLS && sure; i++) {
        const again = quickCard(gs, gs.turn, cardId, target)
        sure = !!this.follow(gs, again, n, plain)
      }
      if (sure) return { card: { cardId, target }, move }
    }
    return null
  }

  // The winning move once a card has been played.
  follow(before, after, n, plain) {
    const adds = onlyAdds(before, after)
    if (!adds) {
      this.left--
      const now = canTakeKing(after, after.turn)
      if (now) return now
    }
    if (n <= 1) return null
    const checks = adds
      ? plain.filter(m => chess.getLegalMoves(after, m.from).includes(m.to)).map(m => ({ ...m, next: quickMove(after, m.from, m.to) }))
        .filter(m => canTakeKing(m.next, after.turn))
      : this.checks(after)
    return checks.find(m => this.holds(m.next, n - 1, moveKey(m))) ?? null
  }

  // Does the attack survive every reply? (the defender is to move)
  holds(gs, n, key) {
    const end = quickTerminal(gs)
    if (end) return end === opp(gs.turn)
    if (this.escapes(gs, n, key)) return false
    for (const { after } of this.plays(gs, gs.turn)) if (this.escapes(after, n, key)) return false
    return this.left > 0 // out of budget = not proven
  }

  escapes(gs, n, key) {
    const me = gs.turn
    const last = this.replies.get(key) // what saved the king from this before
    const moves = legalMoves(gs, me)
    if (last) moves.sort((a, b) => (moveKey(b) === last) - (moveKey(a) === last))
    for (const m of moves) {
      if (this.left-- <= 0) return true
      const next = quickMove(gs, m.from, m.to)
      const end = quickTerminal(next)
      if (end ? end !== opp(me) : !this.wins(next, n)) {
        this.replies.set(key, moveKey(m))
        return true
      }
    }
    return false
  }
}

// `gs.turn` is the attacker. Looks for the shortest win of up to `n` moves.
// `spent.nodes` reports the cost, if asked for.
export function forcedWin(gs, n, nodes, spent = {}) {
  const search = new Mate(nodes)
  let win = null
  for (let i = 1; i <= n && !win && search.left > 0; i++) win = search.wins(gs, i)
  spent.nodes = nodes - search.left
  return win
}

// Does the same start win here too? (another position that looks the same)
export function alsoWins(gs, { card, move }, n, nodes) {
  if (card && !cards.getValidTargets(card.cardId, gs, gs.turn).includes(card.target)) return false
  const now = card ? quickCard(gs, gs.turn, card.cardId, card.target) : gs
  if (!now.pieces[move.from] || !chess.getLegalMoves(now, move.from).includes(move.to)) return false
  return new Mate(nodes).holds(quickMove(now, move.from, move.to), n - 1, moveKey(move))
}
