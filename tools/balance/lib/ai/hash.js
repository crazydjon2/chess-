// Numbers that stand for positions: the same position always gets the same
// one, in any thread (perception.js makes them, the search compares them).
const codes = new Map()
function code(key) {
  let c = codes.get(key)
  if (c) return c
  let a = 0x811c9dc5, b = 0x9e3779b9
  for (let i = 0; i < key.length; i++) {
    a = Math.imul(a ^ key.charCodeAt(i), 0x01000193)
    b = Math.imul(b ^ key.charCodeAt(i), 0x5bd1e995)
    b ^= b >>> 13
  }
  const mix = x => { x = Math.imul(x ^ (x >>> 16), 0x85ebca6b); x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35); return x ^ (x >>> 16) }
  c = [mix(a), mix(b)]
  if (codes.size > 50000) codes.clear() // (recomputed the same when needed)
  codes.set(key, c)
  return c
}
const number = (a, b) => (a >>> 0) * 0x100000 + (b & 0xfffff)

// What a player would call "the same position": who stands where, whose turn.
// `full` also tells apart everything else that matters to what happens next.
export function positionKeys(gs) {
  let a = gs.turn === 'white' ? 1 : 2, b = 0
  const add = key => { const c = code(key); a ^= c[0]; b ^= c[1] }
  for (const sq in gs.pieces) {
    const p = gs.pieces[sq]
    add(sq + p.type + p.color + p.hp + (p.frozen || '') + (p.unstable ? p.unstable.turnsLeft + p.unstable.nextType + p.unstable.originalType : ''))
  }
  const same = number(a, b)
  for (const field of ['meteors', 'mines', 'fogZones']) if (gs[field]?.length) add(field + JSON.stringify(gs[field]))
  if (gs.board.extraCells?.length) add('+' + gs.board.extraCells.join())
  // (the cards still to play change what can happen next)
  for (const c of ['white', 'black']) if (gs.cards?.[c]?.hand?.length) add(c + gs.cards[c].hand.map(x => x.id).sort().join())
  return { same, full: number(a, b) }
}
