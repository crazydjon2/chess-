// Dice of the battle rules (what an unstable piece turns into). Normally plain
// Math.random; withRandom() lends them another source for one synchronous
// call — how the daily challenge rolls the same for everybody.
let source = null

export const random = () => (source ? source() : Math.random())

export function withRandom(rng, fn) {
  const before = source
  source = rng
  try { return fn() } finally { source = before }
}

// The same text always gives the same sequence of numbers (mulberry32).
export function seededRandom(text) {
  let a = 0x811c9dc5
  for (let i = 0; i < text.length; i++) a = Math.imul(a ^ text.charCodeAt(i), 0x01000193)
  return () => {
    a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
