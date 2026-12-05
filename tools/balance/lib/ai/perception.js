// What the AI "sees" each turn: the server's redacted view plus the memory
// of a person who watches the board. Shared by the balance lab (game.js),
// the daily validator and the in-game bot (server/bot.js) so all play with
// the same eyes.
//
// Enemy pieces in smoke are missing from the view, so the AI keeps a set of
// "worlds": every full position that agrees with all it has been shown so
// far. Each battle-log entry (already redacted for this player) moves every
// world forward through the real engine and drops the ones it contradicts.
// No smoke = exactly one world, the view itself. The search then plays over
// several worlds at once (search.js).
//
// Cards played on a secret square (mine, meteor) are put where the opponent
// would most want them, judged from their side of the board.
import { viewFor, opp, chess, cards, cardEffects } from '../engine.js'
import { likelyTargets } from './search.js'
import { positionKeys } from './hash.js'

export const MAX_WORLDS = 120

export function newMemory() {
  return { worlds: null, cursor: 0, secrets: {} }
}

// Returns the positions `me` considers possible right now, most recent
// knowledge included (worlds[0] alone when nothing is hidden). `mem` is
// updated in place; calling again without new log entries changes nothing.
export function perceive(gs, me, mem, rng = Math.random) {
  const view = viewFor(gs, me)
  follow(view, me, mem, rng)
  // (the histories are dead weight in a search that copies states constantly)
  const played = playedPositions(view)
  const worlds = mem.worlds.map(pieces => ({ ...view, pieces, played, actionLog: [], moveHistory: [] }))
  return placeSecrets(worlds, view, me, mem)
}

// The positions seen since the last capture or pawn move: the search avoids
// going round in circles through them.
function playedPositions(view) {
  return (view.actionLog ?? []).filter(e => e.kind === 'move').slice(-(view.halfMoveClock ?? 0) - 1)
    .map(e => positionKeys({ pieces: e.snapshot.pieces, turn: opp(e.color), board: view.board }).same)
}

const GUESSES = 6
function placeSecrets(worlds, view, me, mem) {
  const them = opp(me)
  const filled = {} // state field -> variant number -> its items, squares guessed
  let variants = 1
  for (const field in view) {
    const items = view[field]
    if (!Array.isArray(items) || field === 'actionLog' || field === 'moveHistory') continue
    const hidden = items.filter(x => x?.hidden)
    const known = mem.secrets[field] ??= [] // one ranked list of squares per hidden item
    while (known.length > hidden.length) known.shift()
    while (known.length < hidden.length) known.push(guessSquares(worlds[0], view, them, field, hidden.length - known.length))
    if (!hidden.length) continue
    // something that goes off by itself is soon over: worth weighing two guesses
    if (hidden.some(x => x.turnsLeft)) variants = 2
    filled[field] = n => {
      let i = 0
      const taken = new Set()
      return items.map(x => {
        if (!x?.hidden) return x
        // what lies in wait isn't where we already stand
        const open = known[i++].filter(sq => !taken.has(sq) && (x.turnsLeft || view.pieces[sq]?.color !== me))
        const square = open[x.turnsLeft ? Math.min(n, open.length - 1) : 0]
        if (!square) return x
        taken.add(square)
        const { hidden: _, ...rest } = x
        return { ...rest, square }
      })
    }
  }
  if (!Object.keys(filled).length) return worlds
  const out = []
  for (const w of worlds) for (let n = 0; n < variants; n++) {
    out.push({ ...w, ...Object.fromEntries(Object.entries(filled).map(([f, fill]) => [f, fill(n)])) })
  }
  return out
}

// The `back`-th latest secret card, seen as they saw the board playing it.
function guessSquares(world, view, them, field, back) {
  const count = e => (e.snapshot[field] ?? []).filter(x => x.hidden).length
  const log = view.actionLog ?? []
  const casts = log.filter((e, i) => e.kind === 'card' && e.color === them && !e.target
    && count(e) > (i ? count(log[i - 1]) : 0))
  const cast = casts.at(-back)
  if (!cast) return []
  const seen = cast.snapshot.pieces
  const pieces = Object.values(seen).some(p => p.type === 'king' && p.color === them) ? seen : world.pieces
  return likelyTargets({ ...world, pieces, [field]: [] }, them, cast.cardId, GUESSES)
}

function shuffle(list, rng) {
  const a = [...list]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

const fogOf = (snap, me) => new Set((snap.fogZones ?? []).filter(z => z.owner !== me).flatMap(z => z.cells))

function follow(view, me, mem, rng) {
  const log = view.actionLog ?? []
  const fogNow = fogOf(view, me)
  if (!fogNow.size) {
    mem.worlds = [view.pieces]
    mem.cursor = log.length
    return
  }
  for (; mem.cursor < log.length; mem.cursor++) {
    const entry = log[mem.cursor]
    const fog = fogOf(entry.snapshot, me)
    mem.worlds = !fog.size || !mem.worlds
      ? [entry.snapshot.pieces]
      : step(mem.worlds, entry, fog, view.board, me, rng)
  }
  mem.worlds ??= [view.pieces]
}

function step(worlds, entry, fog, board, me, rng) {
  const seen = new Map()
  for (const w of worlds) {
    for (const next of successors(w, entry, fog, board, me)) {
      const merged = reconcile(next, entry.snapshot.pieces, fog, me)
      if (!merged) continue
      const key = Object.keys(merged).filter(sq => fog.has(sq)).sort().map(sq => sq + merged[sq].type + merged[sq].hp + (merged[sq].unstable?.nextType ?? '')).join()
      if (!seen.has(key)) seen.set(key, merged)
    }
  }
  if (!seen.size) return [patchUp(worlds[0], entry.snapshot.pieces, fog, board, me, rng)]
  return shuffle(seen.values(), rng).slice(0, MAX_WORLDS)
}

// Every position `w` could have become through this log entry.
function* successors(w, entry, fog, board, me) {
  if (entry.kind === 'card') {
    // Cast in the open: whatever it did is on the visible board already.
    // Inside the smoke it may have hit any piece there.
    if (!entry.hidden) {
      const { target } = entry
      const now = entry.snapshot.pieces[target]
      yield now ? { ...w, [target]: now } : w
      return
    }
    const gs = { board, pieces: w, eliminationMode: true, turn: entry.color, fogZones: [], meteors: [], mines: [] }
    let touched = false
    for (const sq of cards.getValidTargets(entry.cardId, gs, entry.color)) {
      if (!fog.has(sq)) continue
      // our own pieces are in plain sight: if it had been one of them, we'd see it
      if (w[sq]?.color === me && JSON.stringify(w[sq]) === JSON.stringify(entry.snapshot.pieces[sq])) continue
      const after = cardEffects.applyCardEffect(entry.cardId, gs, sq, entry.color).pieces
      if (after !== w) { touched = true; yield after }
    }
    if (!touched) yield w // a card that doesn't act on pieces (mine, meteor...)
    return
  }
  if (entry.kind !== 'move') { yield w; return }
  const gs = { board, pieces: w, eliminationMode: true, turn: entry.color, fogZones: [], meteors: [], mines: [] }
  for (const from in w) {
    if (w[from].color !== entry.color || (!entry.hidden && from !== entry.from)) continue
    for (const to of chess.getLegalMoves(gs, from)) {
      if (entry.hidden ? !(fog.has(from) || fog.has(to)) : to !== entry.to) continue
      const t = w[to]
      if (((t && t.hp <= 1) ? t.type : null) !== (entry.capturedType ?? null)) continue
      const pieces = land(chess.applyMove(gs, from, to, 'queen', 0).pieces, entry, to)
      if (pieces) yield pieces
    }
  }
}

// Detonations are public: apply the reported ones, or reject the guess if
// they couldn't have happened in it.
function land(pieces, entry, to) {
  const out = { ...pieces }
  if (entry.mineStrike) {
    if (entry.mineStrike.square !== to || !out[to]) return null
    out[to] = { ...out[to], frozen: 1 }
  }
  for (const s of entry.meteorStrikes ?? []) {
    const p = out[s.square]
    if (s.destroyed) {
      if (p?.color !== s.destroyed.color) return null
      delete out[s.square]
    } else if (p && p.type !== 'king') {
      if (p.hp <= 1) return null
      out[s.square] = { ...p, hp: p.hp - 1 }
    }
  }
  return out
}

// The guess laid over what is actually visible, or null if they disagree.
function reconcile(guess, seen, fog, me) {
  for (const sq in seen) {
    const g = guess[sq], s = seen[sq]
    if (!g || g.color !== s.color || g.hp !== s.hp) return null
    if (g.type !== s.type && !g.unstable && !s.unstable && g.type !== 'queen') return null // (a promotion may not be a queen)
  }
  const out = { ...seen }
  for (const sq in guess) {
    if (seen[sq]) continue
    if (guess[sq].color !== opp(me) || !fog.has(sq)) return null
    out[sq] = guess[sq]
  }
  return out
}

// Nothing fits (a rare case the steps above don't model): keep what can
// still be there, and never lose the king — no king reads as a won game.
function patchUp(w, seen, fog, board, me, rng) {
  const out = { ...seen }
  for (const sq in w) if (fog.has(sq) && !out[sq] && w[sq].color === opp(me)) out[sq] = w[sq]
  const isKing = p => p.type === 'king' && p.color === opp(me)
  if (Object.values(out).some(isKing)) return out
  const king = Object.values(w).find(isKing)
  const free = [...fog].filter(sq => !out[sq] && chess.getValidSquares(board).has(sq))
  const spot = free.length ? free[Math.floor(rng() * free.length)] : [...fog][0]
  if (king && spot) out[spot] = king
  return out
}
