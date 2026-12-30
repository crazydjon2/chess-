// "Beat my score" share card: server/og/challenge.png with the player's
// score, attempt row and day number pasted in. The pieces are pre-rendered by
// `npm --prefix local run og:challenge` (fonts and all), so the server only
// composites PNGs: no image library, no fonts on the server.
import { readFileSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import zlib from 'zlib'
import { encodeJpeg } from './jpeg.js'

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'og')

// --- minimal PNG codec (8-bit RGB/RGBA, non-interlaced: what Chrome writes) ---

export function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG')
  let pos = 8, width = 0, height = 0, type = 0
  const idat = []
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos)
    const kind = buf.toString('ascii', pos + 4, pos + 8)
    const data = buf.subarray(pos + 8, pos + 8 + len)
    if (kind === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4); type = data[9]
      if (data[8] !== 8 || data[12] !== 0 || (type !== 2 && type !== 6)) throw new Error('unsupported PNG')
    } else if (kind === 'IDAT') idat.push(data)
    else if (kind === 'IEND') break
    pos += 12 + len
  }
  const bpp = type === 6 ? 4 : 3
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const stride = width * bpp
  const px = Buffer.alloc(width * height * 4)
  let prev = Buffer.alloc(stride)
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)))
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0
      let v = line[i]
      if (f === 1) v += a
      else if (f === 2) v += b
      else if (f === 3) v += (a + b) >> 1
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c }
      line[i] = v & 255
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4
      px[o] = line[x * bpp]; px[o + 1] = line[x * bpp + 1]; px[o + 2] = line[x * bpp + 2]
      px[o + 3] = bpp === 4 ? line[x * bpp + 3] : 255
    }
    prev = line
  }
  return { width, height, px }
}

function chunk(kind, data) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(kind, 4, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0)
  return Buffer.concat([head, data, crc])
}

// RGB out (the card is opaque), filter 0 per row: on this art the adaptive
// filters came out larger and 7× slower. ~450 KB, like the static og images.
export function encodePng({ width, height, px }) {
  const raw = Buffer.alloc(height * (width * 3 + 1))
  for (let y = 0; y < height; y++) {
    const o = y * (width * 3 + 1)
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4, d = o + 1 + x * 3
      raw[d] = px[s]; raw[d + 1] = px[s + 1]; raw[d + 2] = px[s + 2]
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0)),
  ])
}

// Alpha-blend `src` onto `dst` with its top-left at (x, y).
function paste(dst, src, x, y) {
  for (let sy = 0; sy < src.height; sy++) {
    const dy = y + sy
    if (dy < 0 || dy >= dst.height) continue
    for (let sx = 0; sx < src.width; sx++) {
      const dx = x + sx
      if (dx < 0 || dx >= dst.width) continue
      const s = (sy * src.width + sx) * 4, d = (dy * dst.width + dx) * 4
      const a = src.px[s + 3]
      if (!a) continue
      for (let k = 0; k < 3; k++) dst.px[d + k] = (src.px[s + k] * a + dst.px[d + k] * (255 - a) + 127) / 255 | 0
    }
  }
}

// --- the card ---

let assets = null
function load() {
  if (assets) return assets
  const layout = JSON.parse(readFileSync(path.join(DIR, 'layout.json'), 'utf8'))
  const glyphs = {}
  for (const [id, g] of Object.entries(layout.glyphs)) glyphs[id] = decodePng(readFileSync(path.join(DIR, g.file)))
  assets = { layout, glyphs, bg: decodePng(readFileSync(path.join(DIR, 'challenge.png'))) }
  return assets
}

// Glyphs side by side from (x, y), vertically centred on a line of height h.
function write(card, ids, x, y, h, gap = -6) {
  const { glyphs } = load()
  for (const id of ids) {
    const g = glyphs[id]
    if (!g) continue
    paste(card, g, x, y + Math.round((h - g.height) / 2))
    x += g.width + gap
  }
  return x
}

// { number, best (null = not cleared), log ('w'/'x' per attempt) } → PNG bytes
// format 'jpeg' for Telegram inline photos (they take only JPEG).
export function challengeCard({ number, best, log }, { format = 'png' } = {}) {
  const { layout, bg } = load()
  const card = { width: bg.width, height: bg.height, px: Buffer.from(bg.px) }
  const { score, tiles, day } = layout.slots
  const won = best != null
  const big = won ? String(best) : 'X/5'
  const end = write(card, [...big].map(c => `big:${c}`), score.x - 6, score.y, score.h)
  if (won) write(card, ['word:pts'], end + 14, score.y + 34, score.h - 34)
  const row = (log + '.....').slice(0, 5)
  let tx = tiles.x
  for (const c of row) {
    const g = load().glyphs[`tile:${c === 'w' ? 'w' : c === 'x' ? 'x' : 'e'}`]
    paste(card, g, tx, tiles.y + Math.round((tiles.h - g.height) / 2))
    tx += g.width + 7
  }
  write(card, [...`#${number}`].map(c => `small:${c}`), Math.max(day.x, tx + 12), day.y, day.h, -8)
  return format === 'jpeg' ? encodeJpeg(card) : encodePng(card)
}

// --- today's-board card (pieces from `npm --prefix local run og:day`) ---

const DAY_DIR = path.join(DIR, 'day')
const TILE_SIDE = 12 // the tile's 3D edge below it (og-quiz.css .dp-tile)
let dayAssets = null
function loadDay() {
  if (dayAssets) return dayAssets
  const layout = JSON.parse(readFileSync(path.join(DAY_DIR, 'layout.json'), 'utf8'))
  const glyphs = {}
  for (const [id, g] of Object.entries(layout.glyphs)) glyphs[id] = decodePng(readFileSync(path.join(DAY_DIR, g.file)))
  dayAssets = { layout, glyphs, bg: decodePng(readFileSync(path.join(DAY_DIR, 'day.png'))) }
  return dayAssets
}

// A day's spec ({ number, board: { rows, cols, blockedCells }, enemy: { placed },
// neutral }) → PNG bytes: the starting position everyone sees, never the mines.
// player/enemy: dailyPlayer(spec) / dailyEnemy(spec) colours.
export function dayCard(spec, { player = 'white', enemy = 'black', format = 'png' } = {}) {
  const { layout, glyphs, bg } = loadDay()
  const card = { width: bg.width, height: bg.height, px: Buffer.from(bg.px) }
  const { num, board: slot, rooky } = layout.slots
  let x = num.x
  for (const c of `#${spec.number}`) {
    const g = glyphs[`mid:${c}`]
    if (!g) continue
    paste(card, g, x, num.y + Math.round((num.h - g.height) / 2))
    x += g.width - 8
  }

  const { rows, cols, blockedCells = [] } = spec.board
  const n = Math.max(rows, cols)
  const cell = n <= 6 ? 58 : n === 7 ? 50 : 44
  const black = player === 'black'
  const blocked = new Set(blockedCells)
  const stones = new Set(spec.neutral ?? [])
  const placed = spec.enemy?.placed ?? {}
  const x0 = slot.x + Math.round((slot.w - cols * cell) / 2)
  const y0 = slot.y + Math.round((slot.h - rows * cell - TILE_SIDE) / 2)
  const squares = [] // top row first, so each row's edge hides under the next
  for (let i = 0; i < rows; i++) {
    const rank = black ? i + 1 : rows - i
    for (let j = 0; j < cols; j++) {
      const c = black ? cols - 1 - j : j
      squares.push({ sq: String.fromCharCode(97 + c) + rank, rank, c, x: x0 + j * cell, y: y0 + i * cell })
    }
  }
  for (const s of squares) {
    if (blocked.has(s.sq)) continue
    const home = black ? s.rank > rows - 2 : s.rank <= 2
    const g = glyphs[`t${cell}:${(s.rank + s.c) % 2 ? 'dark' : 'light'}${home ? '-home' : ''}`]
    if (g) paste(card, g, s.x, s.y)
  }
  for (const s of squares) {
    const id = placed[s.sq] ? `p${cell}:${enemy}-${placed[s.sq]}` : stones.has(s.sq) ? `p${cell}:neutral-barricade` : null
    const g = id && glyphs[id]
    if (g) paste(card, g, s.x, s.y - 6)
  }
  const rk = glyphs['rooky:think']
  if (rk) paste(card, rk, rooky.x, rooky.y)
  return format === 'jpeg' ? encodeJpeg(card) : encodePng(card)
}
