// Daily challenge generator: date -> a candidate day (board, enemy army,
// 1–2 modifiers). Deterministic from (day, attempt) so a day can always be
// rebuilt. The budget is left to validate.js, which plays the day with the
// AI and picks the smallest budget it can actually win with.
import { BOARD_PATTERNS } from '../../client/src/game/boardPatterns.js'
import { SHOP_PRICES } from '../../client/src/game/economy.js'
import { CARD_DEFS } from '../../client/src/game/cards.js'
import { mulberry32 } from '../../tools/balance/lib/rng.js'

// Bump to have days that haven't started yet rebuilt (service.js ensureAhead).
export const GENERATOR_VERSION = 10
// Who plays the enemy army (bot.js BOT_LEVELS). Stored with the day, so a
// change never hits a leaderboard that's already running.
const BOT_LEVEL = 'strong'

const CARD_IDS = Object.keys(CARD_DEFS)
const PIECES = ['pawn', 'knight', 'bishop', 'rook', 'queen']

export function hashSeed(str) {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) }
  return h >>> 0
}

const pick = (rng, list) => list[Math.floor(rng() * list.length)]
function weighted(rng, entries) {
  const total = entries.reduce((s, [, w]) => s + w, 0)
  let r = rng() * total
  for (const [v, w] of entries) { r -= w; if (r <= 0) return v }
  return entries.at(-1)[0]
}
function shuffled(rng, list) {
  const a = [...list]
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] }
  return a
}

const sq = (c, r) => String.fromCharCode(97 + c) + r
const colOf = s => s.charCodeAt(0) - 97
const rankOf = s => parseInt(s.slice(1), 10)
// Point mirror through the board centre — every generated layout is
// symmetric this way, so neither side's approach is easier.
const mirror = (s, rows, cols) => sq(cols - 1 - colOf(s), rows + 1 - rankOf(s))

// Middle band = everything between the two 2-rank home zones.
function bandSquares(rows, cols) {
  const out = []
  for (let r = 3; r <= rows - 2; r++) for (let c = 0; c < cols; c++) out.push(sq(c, r))
  return out
}

// Every open square reachable from every other by king steps.
function connected(rows, cols, blocked) {
  const open = []
  for (let r = 1; r <= rows; r++) for (let c = 0; c < cols; c++) if (!blocked.has(sq(c, r))) open.push(sq(c, r))
  const seen = new Set([open[0]])
  const stack = [open[0]]
  while (stack.length) {
    const cur = stack.pop()
    for (let dc = -1; dc <= 1; dc++) for (let dr = -1; dr <= 1; dr++) {
      const c = colOf(cur) + dc, r = rankOf(cur) + dr
      if (c < 0 || c >= cols || r < 1 || r > rows) continue
      const n = sq(c, r)
      if (!blocked.has(n) && !seen.has(n)) { seen.add(n); stack.push(n) }
    }
  }
  return seen.size === open.length
}

// Symmetric random pairs from the band (a centre square mirrors onto itself).
function symmetricPicks(rng, rows, cols, count, taken = new Set()) {
  const out = new Set()
  for (const s of shuffled(rng, bandSquares(rows, cols))) {
    if (out.size >= count) break
    const m = mirror(s, rows, cols)
    if (taken.has(s) || taken.has(m) || out.has(s)) continue
    out.add(s); out.add(m)
  }
  return [...out]
}

function ruins(rng, rows, cols) {
  const band = bandSquares(rows, cols)
  for (let tries = 0; tries < 30; tries++) {
    const want = Math.round(band.length * (0.15 + rng() * 0.15))
    const blocked = new Set(symmetricPicks(rng, rows, cols, want))
    if (connected(rows, cols, blocked)) return [...blocked].sort()
  }
  return []
}

function pickBoard(rng) {
  const kind = weighted(rng, [['pattern', 6], ['ruins', 3], ['long', 1], ['wide', 1]])
  if (kind === 'pattern') {
    const all = Object.values(BOARD_PATTERNS).flat()
    const p = pick(rng, all)
    return { id: p.id, rows: p.rows, cols: p.cols, blockedCells: [...(p.blockedCells ?? [])] }
  }
  if (kind === 'ruins') {
    const n = pick(rng, [6, 7, 8])
    return { id: 'ruins', rows: n, cols: n, blockedCells: ruins(rng, n, n) }
  }
  // Non-square: a long march (6 wide, 8 deep) or a wide front (8 wide, 6 deep).
  const [rows, cols] = kind === 'long' ? [8, 6] : [6, 8]
  const blockedCells = rng() < 0.5 ? ruins(rng, rows, cols) : []
  return { id: kind === 'long' ? 'longMarch' : 'wideFront', rows, cols, blockedCells }
}

// Enemy army: a theme sets the flavour (which pieces it leans on, a couple
// it always has), the rest is rolled — size, exact mix and formation — so
// the same theme looks different from day to day.
const THEMES = {
  pawnWall:    { core: 'pp',   w: { p: 8, b: 2, n: 1, r: 1 } },
  swarm:       { core: 'pn',   w: { p: 6, n: 3 } },
  knightHorde: { core: 'nn',   w: { n: 5, p: 3, b: 1 } },
  cavalry:     { core: 'nb',   w: { n: 3, b: 3, p: 1 } },
  bishops:     { core: 'bb',   w: { b: 4, p: 3, n: 1 } },
  rookFort:    { core: 'r',    w: { r: 3, p: 4, n: 1 } },
  queenGuard:  { core: 'q',    w: { p: 4, b: 2, n: 2, r: 1 } },
  glassCannon: { core: 'q',    w: { r: 1, b: 1, n: 1 }, max: 5 },
  mixed:       { core: '',     w: { p: 4, n: 2, b: 2, r: 1, q: 1 } },
}
const LETTER = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen' }
// army size (king excluded) by board width: S ≤ 6, M = 7, L ≥ 8 — picked
// uniformly, so small and big armies are equally common
const SIZE = { S: [3, 7], M: [4, 9], L: [4, 11] }
// most of one kind an army brings (pawns are unlimited)
const MOST = { queen: 1, rook: 2, bishop: 3, knight: 4 }

function enemyHome(board) {
  const blocked = new Set(board.blockedCells)
  const out = []
  for (let r = board.rows - 1; r <= board.rows; r++) for (let c = 0; c < board.cols; c++) if (!blocked.has(sq(c, r))) out.push(sq(c, r))
  return out
}

function rollArmy(rng, theme, tier, room) {
  const army = [...theme.core].map(l => LETTER[l])
  const [lo, hi] = SIZE[tier]
  const top = Math.max(army.length, Math.min(hi, room, theme.max ?? hi))
  const bottom = Math.min(top, Math.max(lo, army.length))
  const size = bottom + Math.floor(rng() * (top - bottom + 1))
  while (army.length < size) {
    const fits = Object.entries(theme.w)
      .map(([l, w]) => [LETTER[l], w])
      .filter(([t]) => army.filter(x => x === t).length < (MOST[t] ?? Infinity))
    if (!fits.length) break
    army.push(weighted(rng, fits))
  }
  return army
}

// Formations: a classic line (pawns in front), a huddle round the king, or
// loose. The king sits on the back rank — centre, off-centre or a corner.
function placeArmy(rng, board, pieces) {
  const free = new Set(enemyHome(board))
  const back = board.rows, front = board.rows - 1
  const formation = weighted(rng, [['line', 5], ['huddle', 3], ['loose', 2]])
  const kc = weighted(rng, [
    [Math.floor(board.cols / 2) - (rng() < 0.5 ? 1 : 0), 4],
    [1 + Math.floor(rng() * (board.cols - 2)), 4],
    [rng() < 0.5 ? 0 : board.cols - 1, 2],
  ])
  const placed = {}
  const put = (t, opts) => { const s = opts[0]; free.delete(s); placed[s] = t; return s }
  const near = (opts, c) => opts.map(s => [s, Math.abs(colOf(s) - c) + rng() * 1.5]).sort((a, b) => a[1] - b[1]).map(([s]) => s)
  const backRow = [...free].filter(s => rankOf(s) === back)
  const ks = put('king', near(backRow.length ? backRow : [...free], kc))
  // heavy first so they get the good squares
  const order = [...pieces].sort((a, b) => SHOP_PRICES[b] - SHOP_PRICES[a])
  for (const t of order) {
    let opts = [...free]
    if (!opts.length) break
    if (formation === 'loose') opts = shuffled(rng, opts)
    else if (formation === 'huddle') opts = opts.map(s => [s, Math.max(Math.abs(colOf(s) - colOf(ks)), Math.abs(rankOf(s) - rankOf(ks))) + rng() * 1.2]).sort((a, b) => a[1] - b[1]).map(([s]) => s)
    else {
      const want = t === 'pawn' ? front : back
      const onRank = opts.filter(s => rankOf(s) === want)
      opts = near(onRank.length ? onRank : opts, colOf(ks))
    }
    put(t, opts)
  }
  return { placed, formation }
}

// Themes come round in shuffled cycles of nine days, so a theme never
// shows up twice in a row and every one of them gets its turn.
const DAY_MS = 86400000
export function themeFor(key) {
  const names = Object.keys(THEMES)
  const idx = Math.floor(Date.parse(key + 'T00:00:00Z') / DAY_MS)
  const cycle = Math.floor(idx / names.length)
  const order = c => shuffled(mulberry32(hashSeed('themes#' + c)), names)
  const cur = order(cycle)
  // the seam between two cycles: don't repeat the previous cycle's last one
  if (cur[0] === order(cycle - 1).at(-1)) [cur[0], cur[1]] = [cur[1], cur[0]]
  return cur[idx % names.length]
}

function enemyArmy(rng, board, archetype) {
  const tier = board.cols <= 6 ? 'S' : board.cols === 7 ? 'M' : 'L'
  const room = enemyHome(board).length - 1 - Math.floor(board.cols / 2) // leave the home a little air
  const pieces = rollArmy(rng, THEMES[archetype], tier, Math.max(2, room))
  const { placed, formation } = placeArmy(rng, board, pieces)
  return { archetype, formation, placed }
}

// ── Modifiers ─────────────────────────────────────────────────────────
// Each edits the day in place and returns its display params (or null when
// it can't apply to this day). A day never stacks two of one group — they'd
// clash (two price rules, two card rules…). Groups apply in this order.
const GROUP_ORDER = ['field', 'army', 'price', 'cards', 'rule']
const nonKing = d => Object.keys(d.enemy.placed).filter(s => d.enemy.placed[s] !== 'king')
const enemyKing = d => Object.keys(d.enemy.placed).find(s => d.enemy.placed[s] === 'king')

const MODS = {
  // the field
  stones: ['field', (d, rng) => {
    d.neutral = symmetricPicks(rng, d.board.rows, d.board.cols, 2 + Math.floor(rng() * 2) * 2, new Set(d.board.blockedCells))
    return { n: d.neutral.length }
  }],
  minefield: ['field', (d, rng) => {
    const band = bandSquares(d.board.rows, d.board.cols).filter(s => !d.board.blockedCells.includes(s) && rankOf(s) > d.board.rows / 2)
    d.mines = shuffled(rng, band).slice(0, 2 + Math.floor(rng() * 2))
    return { n: d.mines.length }
  }],
  traps: ['field', (d, rng) => {
    // the player's own hidden mines on their half of the band
    const band = bandSquares(d.board.rows, d.board.cols).filter(s => !d.board.blockedCells.includes(s) && rankOf(s) <= (d.board.rows + 1) / 2)
    d.playerMines = shuffled(rng, band).slice(0, 2 + Math.floor(rng() * 2))
    return { n: d.playerMines.length }
  }],
  gorge: ['field', (d) => {
    // both edge files walled off across the middle
    const { rows, cols } = d.board
    const blocked = new Set(d.board.blockedCells)
    for (let r = 3; r <= rows - 2; r++) { blocked.add(sq(0, r)); blocked.add(sq(cols - 1, r)) }
    if (!connected(rows, cols, blocked)) return null
    d.board = { ...d.board, blockedCells: [...blocked].sort() }
    return {}
  }],

  // the enemy army
  armor: ['army', (d, rng) => {
    d.enemyArmor = shuffled(rng, nonKing(d)).slice(0, 2)
    return { n: d.enemyArmor.length }
  }],
  reinforcements: ['army', (d, rng) => {
    const free = enemyHome(d.board).filter(s => !d.enemy.placed[s])
    if (!free.length) return null
    const hasQueen = Object.values(d.enemy.placed).includes('queen')
    const piece = pick(rng, hasQueen ? ['rook', 'bishop', 'knight'] : ['queen', 'rook', 'bishop', 'knight'])
    d.enemy.placed[pick(rng, free)] = piece
    return { piece }
  }],
  exposedKing: ['army', (d, rng) => {
    // the enemy king steps out to the front rank of its home
    const k = enemyKing(d)
    const front = enemyHome(d.board).filter(s => rankOf(s) === d.board.rows - 1)
    if (!k || !front.length) return null
    const to = front.map(s => [s, Math.abs(colOf(s) - colOf(k)) + rng() * 0.5]).sort((a, b) => a[1] - b[1])[0][0]
    const other = d.enemy.placed[to]
    d.enemy.placed[to] = 'king'
    if (other) d.enemy.placed[k] = other; else delete d.enemy.placed[k]
    return {}
  }],
  kingShield: ['army', (d) => { d.enemyKingShield = true; return {} }],
  enemyCards: ['army', (d, rng) => {
    d.enemy.cards = shuffled(rng, ['shield', 'freeze', 'meteor', 'barricade', 'smoke_screen']).slice(0, 1 + Math.floor(rng() * 2))
    return { cards: d.enemy.cards }
  }],

  // the shop's pieces
  discount: ['price', (d, rng) => {
    const piece = pick(rng, ['knight', 'bishop', 'rook', 'queen'])
    d.prices[piece] = Math.ceil(d.prices[piece] / 2)
    return { piece, price: d.prices[piece] }
  }],
  markup: ['price', (d, rng) => {
    const piece = pick(rng, ['pawn', 'knight', 'bishop', 'rook'])
    d.prices[piece] *= 2
    return { piece, price: d.prices[piece] }
  }],
  pieceBan: ['price', (d, rng) => {
    const piece = pick(rng, ['pawn', 'knight', 'bishop', 'rook', 'queen'])
    d.banned.pieces.push(piece)
    return { piece }
  }],
  lightOnly: ['price', (d) => { d.banned.pieces.push('rook', 'queen'); return {} }],
  noLight: ['price', (d) => { d.banned.pieces.push('knight', 'bishop'); return {} }],
  cheapPawns: ['price', (d) => { d.prices.pawn = 1; return { price: 1 } }],
  flatPrices: ['price', (d) => {
    for (const p of ['knight', 'bishop', 'rook', 'queen']) d.prices[p] = 12
    return { price: 12 }
  }],
  greedyTax: ['price', (d) => { d.dupRate = 0.5; return {} }],
  bulk: ['price', (d) => { d.dupRate = 0; return {} }],

  // the shop's cards
  cardFree: ['cards', (d, rng) => {
    d.freeCards = [pick(rng, CARD_IDS.filter(c => c !== 'add_cell'))]
    return { card: d.freeCards[0] }
  }],
  cardSale: ['cards', (d, rng) => {
    const card = pick(rng, CARD_IDS.filter(c => CARD_DEFS[c].cost > 3))
    d.cardCosts[card] = 1
    return { card }
  }],
  cardBan: ['cards', (d, rng) => {
    const cards = shuffled(rng, CARD_IDS).slice(0, 2)
    d.banned.cards.push(...cards)
    return { cards }
  }],
  cardLimited: ['cards', (d, rng) => {
    const cards = shuffled(rng, CARD_IDS).slice(0, 3)
    d.banned.cards.push(...CARD_IDS.filter(c => !cards.includes(c)))
    return { cards }
  }],
  noCards: ['cards', (d) => { d.banned.cards.push(...CARD_IDS); return {} }],
  magicFair: ['cards', (d) => {
    for (const c of CARD_IDS) d.cardCosts[c] = Math.ceil(CARD_DEFS[c].cost / 2)
    return {}
  }],
  magicTax: ['cards', (d) => {
    for (const c of CARD_IDS) d.cardCosts[c] = CARD_DEFS[c].cost * 2
    return {}
  }],

  // how the game runs
  tight: ['rule', (d) => { d.maxPieces = 6; return { n: 5 } }],
  // (on a black day the enemy is white and moves first anyway)
  enemyFirst: ['rule', (d) => { if (d.playerColor === 'black') return null; d.enemyFirst = true; return {} }],
  blitz: ['rule', (d) => { d.speedMult = 2; return {} }],
}
export const MOD_IDS = Object.keys(MODS)
export const modGroup = id => MODS[id][0]

// Modifiers are dealt from a shuffled deck, two cards a day, in cycles: in
// every cycle each modifier comes up exactly once, so none is more common
// than another and none repeats before the whole deck has been through.
// The second card is skipped when it's the same group as the first (that
// day just has one).
const SEAM = 4
function deckCard(pos) {
  const n = MOD_IDS.length
  const cycle = Math.floor(pos / n)
  const order = c => shuffled(mulberry32(hashSeed('mods#' + c)), MOD_IDS)
  const cur = order(cycle)
  // the seam: nothing from the end of the last cycle in the first few of
  // this one (swapped with mid-deck cards, which no seam ever looks at)
  const tail = order(cycle - 1).slice(-SEAM)
  for (let i = 0, j = SEAM; i < SEAM; i++) {
    while (tail.includes(cur[i])) { [cur[i], cur[j]] = [cur[j], cur[i]]; j++ }
  }
  return cur[pos % n]
}
export function modsFor(key) {
  const idx = Math.floor(Date.parse(key + 'T00:00:00Z') / DAY_MS)
  const a = deckCard(idx * 2), b = deckCard(idx * 2 + 1)
  return modGroup(a) === modGroup(b) ? [a] : [a, b]
}

const neighbours = key => [-1, 1].map(dd => new Date(Date.parse(key + 'T00:00:00Z') + dd * DAY_MS).toISOString().slice(0, 10))

// What the day is dealt: its theme and modifiers. `swap` > 0 deals the n-th
// replacement instead, for a day whose own deal the AI can't win on any board
// (validate.js): nothing from the day's own deal or its neighbours'.
export function dealFor(key, swap = 0) {
  const theme = themeFor(key), ids = modsFor(key)
  const near = neighbours(key).flatMap(modsFor)
  if (!swap) return { theme, ids, avoid: near }
  const avoid = [...near, ...ids]
  const themes = shuffled(mulberry32(hashSeed(`${key}#swapThemes`)), Object.keys(THEMES))
    .filter(t => t !== theme && !neighbours(key).some(k => themeFor(k) === t))
  const pool = shuffled(mulberry32(hashSeed(`${key}#swapMods${swap}`)), MOD_IDS.filter(m => !avoid.includes(m)))
  const second = pool.find(m => modGroup(m) !== modGroup(pool[0]))
  return { theme: themes[(swap - 1) % themes.length], ids: [pool[0], second], avoid }
}

// Worth of the enemy side in standard coins — the budget is a multiple of it.
export function enemyValue(day) {
  let v = Object.values(day.enemy.placed).reduce((s, t) => s + (SHOP_PRICES[t] ?? 0), 0)
  v += (day.enemy.cards ?? []).reduce((s, c) => s + CARD_DEFS[c].cost, 0)
  if (day.enemyKingShield) v += CARD_DEFS.shield.cost
  if (day.enemyFirst || day.playerColor === 'black') v += 4
  v += (day.mines?.length ?? 0) * 2
  v += (day.enemyArmor?.length ?? 0) * 6
  v -= (day.playerMines?.length ?? 0) * 2
  return Math.max(10, v)
}

// Queen + shield on the queen is the cheapest way through most days, on any
// terrain (balance lab, local/testing/daily/combo.mjs). When neither half of
// it is already held back by the day, every other such day takes one of them
// out of the shop (shown as a ban modifier); the rest give the enemy king a
// shield — the one counter that takes the combo's edge away.
function curbQueenShield(day, rng) {
  const queenOut = day.banned.pieces.includes('queen') || day.prices.queen > SHOP_PRICES.queen
  const shieldOut = day.banned.cards.includes('shield') || day.cardCosts.shield > CARD_DEFS.shield.cost
  if (queenOut || shieldOut) return
  const queenPushed = day.prices.queen < SHOP_PRICES.queen
  const shieldPushed = day.freeCards.includes('shield') || day.cardCosts.shield < CARD_DEFS.shield.cost
  if (rng() < 0.5 || (queenPushed && shieldPushed)) {
    if (!day.enemyKingShield) {
      day.enemyKingShield = true
      day.mods.push({ id: 'kingShield' })
    }
    return
  }
  if (shieldPushed || (!queenPushed && rng() < 0.5)) {
    day.banned.pieces.push('queen')
    day.mods.push({ id: 'pieceBan', piece: 'queen' })
  } else {
    day.banned.cards.push('shield')
    const ban = day.mods.find(m => m.id === 'cardBan')
    if (ban) ban.cards = [...ban.cards, 'shield']
    else day.mods.push({ id: 'cardBan', cards: ['shield'] })
  }
}

// Every other day the player takes black. The day is built as usual (enemy
// at the top) and then turned round, so the player still sees it from below.
export const playerColorFor = key => (Math.floor(Date.parse(key + 'T00:00:00Z') / DAY_MS) % 2 ? 'black' : 'white')
function turnRound(day) {
  const { rows, cols } = day.board
  const m = s => mirror(s, rows, cols)
  return {
    ...day,
    board: { ...day.board, blockedCells: day.board.blockedCells.map(m).sort() },
    enemy: { ...day.enemy, placed: Object.fromEntries(Object.entries(day.enemy.placed).map(([s, t]) => [m(s), t])) },
    neutral: day.neutral.map(m),
    mines: day.mines.map(m),
    playerMines: day.playerMines.map(m),
    enemyArmor: day.enemyArmor.map(m),
  }
}

export function generateCandidate(key, attempt = 0, swap = 0) {
  const deal = dealFor(key, swap)
  const rng = mulberry32(hashSeed(`${key}#${attempt}`))
  const board = pickBoard(rng)
  const day = {
    v: GENERATOR_VERSION,
    botLevel: BOT_LEVEL,
    id: key,
    board,
    enemy: { ...enemyArmy(rng, board, deal.theme), cards: [] },
    prices: { ...SHOP_PRICES },
    cardCosts: Object.fromEntries(CARD_IDS.map(c => [c, CARD_DEFS[c].cost])),
    banned: { pieces: [], cards: [] },
    dupRate: 0.25,
    maxPieces: board.cols * 2,
    freeCards: [],
    neutral: [],
    mines: [],
    playerMines: [],
    enemyArmor: [],
    enemyKingShield: false,
    enemyFirst: false,
    playerColor: playerColorFor(key),
    speedMult: 1,
    // taken enemy pieces add their price to the points (daily.js takenValue)
    capturePoints: true,
    mods: [],
    budget: 0,
  }
  const ids = [...deal.ids].sort((a, b) => GROUP_ORDER.indexOf(modGroup(a)) - GROUP_ORDER.indexOf(modGroup(b)))
  for (const id of ids) {
    // can't apply on this board (e.g. a gorge through ruins) — another of
    // the same group stands in (never one from yesterday or tomorrow); none
    // fits → the day goes without it
    const tries = [id, ...shuffled(rng, MOD_IDS.filter(m => modGroup(m) === modGroup(id) && !ids.includes(m) && !deal.avoid.includes(m)))]
    for (const used of tries) {
      const res = MODS[used][1](day, rng)
      if (res) { day.mods.push({ id: used, ...res }); break }
    }
  }
  // a free card that the day also bans would be a contradiction — unban it
  day.banned.cards = [...new Set(day.banned.cards)].filter(c => !day.freeCards.includes(c))
  curbQueenShield(day, rng)
  day.enemyValue = enemyValue(day)
  return day.playerColor === 'black' ? turnRound(day) : day
}

export function withBudget(day, factor) {
  return { ...day, budgetFactor: factor, budget: Math.round(day.enemyValue * factor) }
}

export { PIECES }
