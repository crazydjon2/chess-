// Minimal baseline JPEG encoder (4:4:4, standard tables), so the share cards
// can go out as JPEG: Telegram's inline photo results accept only JPEG, and
// the server has no image library (see ogImage.js). ~0.1 s for 1200×630.
// Input: { width, height, px } with px = RGBA bytes (what decodePng returns).

const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
]
// JPEG spec Annex K tables
const LUMA_Q = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
]
const CHROMA_Q = [
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99,
  ...new Array(32).fill(99),
]
const DC_LUMA = { bits: [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], vals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] }
const DC_CHROMA = { bits: [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0], vals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] }
const AC_LUMA = {
  bits: [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d],
  vals: [
    0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
    0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
    0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
    0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
    0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
    0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
    0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
    0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
    0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
    0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
    0xf9, 0xfa,
  ],
}
const AC_CHROMA = {
  bits: [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77],
  vals: [
    0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71,
    0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0,
    0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
    0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48,
    0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68,
    0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
    0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5,
    0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
    0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
    0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
    0xf9, 0xfa,
  ],
}

// Canonical Huffman codes: symbol → [code, length]
function codes({ bits, vals }) {
  const out = new Map()
  let code = 0, k = 0
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < bits[len - 1]; i++) out.set(vals[k++], [code++, len])
    code <<= 1
  }
  return out
}
const H = { dc: [codes(DC_LUMA), codes(DC_CHROMA)], ac: [codes(AC_LUMA), codes(AC_CHROMA)] }

// cos((2x+1)uπ/16) · C(u)/2
const COS = new Float64Array(64)
for (let u = 0; u < 8; u++) for (let x = 0; x < 8; x++) COS[u * 8 + x] = Math.cos(((2 * x + 1) * u * Math.PI) / 16) * (u === 0 ? Math.SQRT1_2 : 1) / 2

function scaled(table, quality) {
  const q = Math.min(100, Math.max(1, quality))
  const s = q < 50 ? 5000 / q : 200 - 2 * q
  return table.map(v => Math.min(255, Math.max(1, Math.floor((v * s + 50) / 100))))
}

function writer() {
  const bytes = []
  let acc = 0, n = 0
  return {
    bytes,
    byte: b => bytes.push(b & 255),
    word: w => { bytes.push((w >> 8) & 255, w & 255) },
    bits(code, len) {
      for (let i = len - 1; i >= 0; i--) {
        acc = (acc << 1) | ((code >> i) & 1)
        if (++n === 8) { bytes.push(acc); if (acc === 0xff) bytes.push(0); acc = 0; n = 0 }
      }
    },
    flush() { if (n) this.bits(0x7f, 8 - n) }, // pad with 1s
  }
}

const sizeOf = v => { let a = Math.abs(v), s = 0; while (a) { s++; a >>= 1 } return s }

export function encodeJpeg({ width, height, px }, quality = 86) {
  const qt = [scaled(LUMA_Q, quality), scaled(CHROMA_Q, quality)]
  const w = writer()
  w.word(0xffd8)
  w.word(0xffe0); w.word(16); [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0].forEach(w.byte); w.word(1); w.word(1); w.byte(0); w.byte(0)
  for (let t = 0; t < 2; t++) { w.word(0xffdb); w.word(67); w.byte(t); for (let i = 0; i < 64; i++) w.byte(qt[t][ZIGZAG[i]]) }
  w.word(0xffc0); w.word(17); w.byte(8); w.word(height); w.word(width); w.byte(3)
  for (let c = 0; c < 3; c++) { w.byte(c + 1); w.byte(0x11); w.byte(c ? 1 : 0) }
  for (const [cls, id, t] of [[0, 0, DC_LUMA], [1, 0, AC_LUMA], [0, 1, DC_CHROMA], [1, 1, AC_CHROMA]]) {
    w.word(0xffc4); w.word(3 + 16 + t.vals.length); w.byte((cls << 4) | id)
    t.bits.forEach(w.byte); t.vals.forEach(w.byte)
  }
  w.word(0xffda); w.word(12); w.byte(3)
  for (let c = 0; c < 3; c++) { w.byte(c + 1); w.byte(c ? 0x11 : 0) }
  w.byte(0); w.byte(63); w.byte(0)

  const blk = [new Float64Array(64), new Float64Array(64), new Float64Array(64)]
  const tmp = new Float64Array(64), coef = new Float64Array(64)
  const prevDc = [0, 0, 0]
  for (let by = 0; by < height; by += 8) {
    for (let bx = 0; bx < width; bx += 8) {
      for (let y = 0; y < 8; y++) {
        const sy = Math.min(height - 1, by + y)
        for (let x = 0; x < 8; x++) {
          const i = (sy * width + Math.min(width - 1, bx + x)) * 4
          const r = px[i], g = px[i + 1], b = px[i + 2]
          blk[0][y * 8 + x] = 0.299 * r + 0.587 * g + 0.114 * b - 128
          blk[1][y * 8 + x] = -0.168736 * r - 0.331264 * g + 0.5 * b
          blk[2][y * 8 + x] = 0.5 * r - 0.418688 * g - 0.081312 * b
        }
      }
      for (let c = 0; c < 3; c++) {
        const f = blk[c], t = c ? 1 : 0, q = qt[t]
        // separable 2-D DCT: rows, then columns
        for (let y = 0; y < 8; y++) for (let u = 0; u < 8; u++) {
          let s = 0
          for (let x = 0; x < 8; x++) s += f[y * 8 + x] * COS[u * 8 + x]
          tmp[y * 8 + u] = s
        }
        for (let u = 0; u < 8; u++) for (let v = 0; v < 8; v++) {
          let s = 0
          for (let y = 0; y < 8; y++) s += tmp[y * 8 + u] * COS[v * 8 + y]
          coef[v * 8 + u] = Math.round(s / q[v * 8 + u])
        }
        // DC: difference from the previous block of this component
        const dc = coef[0], diff = dc - prevDc[c]
        prevDc[c] = dc
        const ds = sizeOf(diff)
        const [dcCode, dcLen] = H.dc[t].get(ds)
        w.bits(dcCode, dcLen)
        if (ds) w.bits(diff < 0 ? diff + (1 << ds) - 1 : diff, ds)
        // AC: (zero run, size) symbols in zigzag order
        let run = 0
        for (let k = 1; k < 64; k++) {
          const v = coef[ZIGZAG[k]]
          if (!v) { run++; continue }
          while (run > 15) { const [zc, zl] = H.ac[t].get(0xf0); w.bits(zc, zl); run -= 16 }
          const s = sizeOf(v)
          const [ac, al] = H.ac[t].get((run << 4) | s)
          w.bits(ac, al)
          w.bits(v < 0 ? v + (1 << s) - 1 : v, s)
          run = 0
        }
        if (run) { const [ec, el] = H.ac[t].get(0); w.bits(ec, el) }
      }
    }
  }
  w.flush()
  w.word(0xffd9)
  return Buffer.from(w.bytes)
}
