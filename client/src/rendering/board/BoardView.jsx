// The board as it's drawn — tilted table, flat squares, upright pieces.
// Purely presentational + raw input: it knows nothing about chess rules,
// recruit or cards. Controllers (BattleBoard, the recruit screen) pass
// pieces + highlight lists and get square clicks / drags back.
//
// Structure (all inside one 3D-tilted frame, see board.css):
//   .bd-svg     — squares + every FLAT effect (highlights, fog, mines…)
//   .bd-cell    — invisible hit squares (click / drop targets)
//   .bd-piece   — one per piece, positioned in the board plane; its inner
//                 .bd-stand counter-rotates by the tilt so the art stands up
//                 (and is itself clickable — you click what you see).
// Piece art comes from the active skin (skins/Piece.jsx); the board only
// sizes and positions it, so any skin works without touching this file.
import { memo, useContext, useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { squareName, cellXY } from '../../game/coords'
import { Piece, CardIcon, usePieceSkin } from '../../skins/Piece'
import { useSkins } from '../../skins/SkinContext'
import './board.css'
import { BoardIntroKey } from './boardIntro'
import { MeteorFx, MineFx, MorphFx, MINE_HIT } from './BoardFx'

const U = 100 // svg units per cell
const FRAME_PAD = 0
const COORD = 0
const TILE_R = 12      // tile corner radius (svg units)
const SLAB = 16        // tile thickness: coloured side…
const SLAB_RIM = 22    // …and the dark rim under it
const ASSEMBLE_STEP = 45 // ms between diagonals when the board builds itself
// a card's effect on the board (new tile, mine, meteor) lands as the card
// splash leaves (CardSplash ≈1.9s, the card fades from ~1.5s) — not under it
const CARD_BEAT = 1350
const DRAG_THRESHOLD = 6
// one shared style object, so memoised pieces see unchanged props
const ART_FILL = { width: '100%', height: '100%' }

const colOf = sq => sq.charCodeAt(0) - 97
const rankOf = sq => parseInt(sq.slice(1), 10)
const isDark = (col, rank) => (rank + col) % 2 === 1

const ASSEMBLED = new Set()

function readTilt(el) {
  const raw = getComputedStyle(el).getPropertyValue('--board-tilt').trim()
  const deg = parseFloat(raw)
  return Number.isFinite(deg) ? deg : 0
}

function readVar(el, name, fallback) {
  const v = parseFloat(getComputedStyle(el).getPropertyValue(name))
  return Number.isFinite(v) ? v : fallback
}

// Where the tilted frame actually lands on screen — computed exactly, the
// same way the browser does it for .bd-frame.tilted:
//   transform: perspective(P) rotateX(tilt) scale(s); origin 50% 62%
// with P = 2.4·W. Returns the projected width/height and how far the
// projected centre sits below the flat box's centre. Exact maths instead of
// measuring the drawn element: a measurement taken at the wrong moment (an
// entrance animation, fonts still loading) left the board oversized until
// the next resize.
// share of the (projected) square height the base line sits below its centre
const BASE_DROP = 0.3

export function projectFrame(W, H, tiltDeg, scale, persp = 2.4) {
  if (!tiltDeg) return { w: W * scale, h: H * scale, cy: 0 }
  const a = (tiltDeg * Math.PI) / 180
  const P = W * persp
  const oy = H * 0.62
  const proj = (x, y) => {
    const ys = y * scale, xs = x * scale
    const z = ys * Math.sin(a)
    const k = P / (P - z)
    return [xs * k, ys * Math.cos(a) * k]
  }
  const top = proj(W / 2, -oy)
  const bot = proj(W / 2, H - oy)
  const w = 2 * Math.max(Math.abs(top[0]), Math.abs(bot[0]))
  const h = bot[1] - top[1]
  const cy = oy + (top[1] + bot[1]) / 2 - H / 2
  return { w, h, cy }
}

// Largest cell size whose (projected) framed board fits the scene, centred.
// Squares that just left `list` stay a moment (flagged leaving) so their
// highlight can fade out instead of vanishing.
const HOME_FADE_MS = 320
function useLingering(list) {
  const key = list.join(' ')
  const [leaving, setLeaving] = useState([])
  const prev = useRef(list)
  useEffect(() => {
    const now = new Set(list)
    const gone = prev.current.filter(sq => !now.has(sq))
    prev.current = list
    setLeaving(l => [...l.filter(sq => !now.has(sq) && !gone.includes(sq)), ...gone])
    if (!gone.length) return
    const t = setTimeout(() => setLeaving(l => l.filter(sq => !gone.includes(sq))), HOME_FADE_MS)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return leaving.filter(sq => !list.includes(sq))
}

function useBoardFit(cols, rows) {
  const ref = useRef(null)
  const frameRef = useRef(null)
  const [fit, setFit] = useState({ cell: 0, tilt: 0, dx: 0, dy: 0, fp: FRAME_PAD, co: COORD })
  const compute = useCallback(() => {
    const el = ref.current
    if (!el) return
    // share of the scene the board may fill (phones: almost all of it)
    const fill = readVar(el, '--board-fill', 0.97)
    // the frame's chunky drop (box-shadow) hangs below its box: keep room
    const depth = readVar(el, '--board-depth', 20)
    const w = el.clientWidth * fill
    const h = el.clientHeight * fill - depth
    if (!w || h <= 0) return
    const tilt = readTilt(el)
    const scale = readVar(el, '--board-scale', 1)
    // frame padding / coordinate gutter are tokens (phones use slimmer ones)
    const fp = readVar(el, '--board-pad', FRAME_PAD)
    const co = readVar(el, '--board-coord', COORD)
    const pad = fp * 2 + co
    // pieces on the back rank stand up above the frame: keep room for them
    const HEAD = readVar(el, '--board-head', 0.45)
    // camera distance in frame widths: farther = less perspective widening
    const persp = readVar(el, '--board-persp', 2.4)
    // projected size is ~proportional to the flat size: two refinements settle it
    let cell = Math.min((w - pad) / cols, (h - pad) / rows)
    for (let i = 0; i < 3; i++) {
      const W = cols * cell + pad, H = rows * cell + pad
      const p = projectFrame(W, H, tilt, scale, persp)
      cell = Math.min((w * W / p.w - pad) / cols, ((h - HEAD * cell) * H / p.h - pad) / rows)
    }
    cell = Math.max(8, Math.floor(cell))
    const p = projectFrame(cols * cell + pad, rows * cell + pad, tilt, scale, persp)
    const dy = Math.round(-p.cy + HEAD * cell / 2 - depth / 2)
    setFit(prev => (prev.cell === cell && prev.tilt === tilt && prev.dy === dy && prev.fp === fp && prev.co === co && prev.persp === persp ? prev : { cell, tilt, dx: 0, dy, fp, co, persp }))
  }, [cols, rows])
  useLayoutEffect(() => {
    compute()
    const ro = new ResizeObserver(compute)
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [compute])
  return [ref, frameRef, fit]
}

// One flat highlight rect per (square, kind).
const HL_CLASS = {
  home: 'hl-home', move: 'hl-move', capture: 'hl-capture', card: 'hl-card',
  premove: 'hl-premove', last: 'hl-last', check: 'hl-check', drop: 'hl-drop',
}

export default function BoardView({
  rows, cols, blockedCells = [], extraCells = [], pieces = {}, flipped = false,
  highlights = [],          // [{ square, kind }] — see HL_CLASS
  selected = null,          // square with the gold outline
  outlines = [],            // [{ square, kind: 'premove'|'target' }]
  ghost = null,             // { square, type, color } — translucent preview piece
  liftSquare = null,        // piece drawn raised (selected)
  hideSquare = null,        // piece hidden (being dragged)
  borderTargets = [],       // squares outside the rectangle that need hit cells
  fogZones = [], meteors = [], mines = [],
  lastMoveAnim = null, meteorStrikeAnim = null, mineStrikeAnim = null,
  interactive = true,
  canDrag,                  // (square) => bool
  onSquareClick, onDragStart, onDragOver, onDrop, onDragCancel,
  testAttrs = {},
  children,                 // extra overlays rendered inside the scene (popovers anchor to cells)
}) {
  const [sceneRef, frameRef, fit] = useBoardFit(cols, rows)
  // On-screen centre + width of every square (incl. outside cells), relative
  // to the scene — measured from the hit cells after the 3D frame is laid out.
  const [proj, setProj] = useState({})
  const measureKey = `${fit.cell}|${fit.dy}|${rows}|${cols}|${flipped}|${extraCells.join(',')}|${borderTargets.join(',')}`
  useLayoutEffect(() => {
    const scene = sceneRef.current
    if (!scene || !fit.cell) return
    const measure = () => {
      const s0 = scene.getBoundingClientRect()
      const out = {}
      scene.querySelectorAll('.bd-cell[data-square]').forEach(el => {
        const r = el.getBoundingClientRect()
        out[el.dataset.square] = { cx: r.left - s0.left + r.width / 2, cy: r.top - s0.top + r.height / 2, w: r.width, h: r.height }
      })
      setProj(prev => {
        const keys = Object.keys(out)
        if (keys.length === Object.keys(prev).length && keys.every(k => prev[k] && Math.abs(prev[k].cx - out[k].cx) < 0.5 && Math.abs(prev[k].cy - out[k].cy) < 0.5 && Math.abs(prev[k].w - out[k].w) < 0.5)) return prev
        return out
      })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(scene)
    return () => ro.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measureKey])
  const [hoverSq, setHoverSq] = useState(null)
  // pieces of the previous render (to notice a piece appearing / changing
  // shape) and how long each running piece effect is held
  const prevPiecesRef = useRef({})
  useEffect(() => { prevPiecesRef.current = pieces })
  const fxHold = useRef(new Map())
  // a CSS animation delay must not change while the animation runs (the
  // browser would jump it forward on every re-render): each one is fixed
  // the first time it's computed
  const fxDelays = useRef(new Map())
  const fixedDelay = (key, ms) => {
    const m = fxDelays.current
    if (!m.has(key)) { if (m.size > 200) m.clear(); m.set(key, ms) }
    return `${m.get(key)}ms`
  }
  // the board builds itself tile by tile the first time it shows for its
  // intro key; tiles / marks that mount LATER than the board's first frame
  // (Add Cell, a new mine) land on their own — but nothing that is there when
  // the board (re)mounts ever does
  const introKey = useContext(BoardIntroKey)
  const [assembling, setAssembling] = useState(() => introKey == null || !ASSEMBLED.has(introKey))
  const ready = fit.cell > 0
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!ready) return
    setShown(true)
    if (!assembling) return
    if (introKey != null) ASSEMBLED.add(introKey)
    const t = setTimeout(() => setAssembling(false), (rows + cols) * ASSEMBLE_STEP + 700)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready])
  const late = shown && !assembling
  const pieceSkin = usePieceSkin()
  const { boardSkin } = useSkins()
  const cell = fit.cell
  const W = cols * U
  const H = rows * U
  const at = (col, rank) => cellXY(col, rank, rows, cols, 1, flipped)
  const atSq = sq => at(colOf(sq), rankOf(sq))

  const blocked = new Set(blockedCells)
  const extra = new Set(extraCells)

  // ── Squares ───────────────────────────────────────────────────────
  // tiles are drawn back-to-front (by screen row): each one's thick front
  // edge is covered by the tile in front of it, so the slab shows only
  // where nothing stands in front — the near edge and the rims of holes
  const tiles = []
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const rank = rows - row
      const sq = squareName(row, col, rows)
      const { x, y } = at(col, rank)
      if (blocked.has(sq) && !extra.has(sq)) {
        continue
      }
      tiles.push({ key: sq, sq, x, y, dark: isDark(col, rank) })
    }
  }
  extraCells.forEach(sq => {
    const { x, y } = atSq(sq)
    const inRect = rankOf(sq) >= 1 && rankOf(sq) <= rows && colOf(sq) >= 0 && colOf(sq) < cols
    if (inRect) return   // in-rect extras are drawn by the loop above
    tiles.push({ key: `ex-${sq}`, sq, x, y, dark: isDark(colOf(sq), rankOf(sq)) })
  })
  tiles.sort((a, b) => a.y - b.y)
  // tints (moves, card targets, check, frozen…) colour the whole tile — top
  // and side — inside its own group, so the tile in front still covers it
  const tinted = new Set(tiles.map(t => t.sq))
  const tints = new Map()
  const addTint = (sq, cls) => { if (!tints.has(sq)) tints.set(sq, []); tints.get(sq).push(cls) }
  highlights.forEach(({ square, kind }) => { if (kind !== 'home' && tinted.has(square)) addTint(square, HL_CLASS[kind] ?? 'hl-move') })
  Object.entries(pieces).forEach(([sq, p]) => { if (p.frozen && tinted.has(sq)) addTint(sq, 'hl-frozen') })
  // mouse hover over a square you can act on lights the whole tile
  const hoverKind = interactive && hoverSq && tinted.has(hoverSq)
    ? highlights.find(h => h.square === hoverSq && ['home', 'move', 'capture', 'card', 'premove'].includes(h.kind))?.kind
    : null
  if (hoverKind) addTint(hoverSq, hoverKind === 'capture' ? 'hl-hover cap' : 'hl-hover')
  // assembly wave: back-left to front-right, with a little jitter so it
  // reads as tiles dropping in one by one rather than a sweeping line
  const wave = (x, y) => (x + y) * ASSEMBLE_STEP + ((x * 7 + y * 13) % 5) * 18
  const squares = tiles.map(t => (
    <SquareRect key={t.key} x={t.x * U} y={t.y * U} dark={t.dark} tints={tints.get(t.sq)} look={boardSkin}
      delay={assembling ? wave(t.x, t.y) : null} fresh={late} />
  ))

  // coordinates sit on the edge squares: rank on the left column, file on
  // the bottom row (as seen by this player)
  const tileAt = new Map(tiles.map(t => [`${t.x},${t.y}`, t]))
  const coords = []
  for (let row = 0; row < rows; row++) {
    const rank = rows - row
    const { x, y } = at(flipped ? cols - 1 : 0, rank)
    const t = tileAt.get(`${x},${y}`)
    if (x === 0 && t) coords.push(<text key={`cr-${rank}`} x={x * U + 9} y={y * U + 9} className={`sq-coord rank${t.dark ? ' on-dark' : ''}`}>{rank}</text>)
  }
  for (let col = 0; col < cols; col++) {
    const r0 = at(col, 1), r1 = at(col, rows)
    const { x, y } = r0.y > r1.y ? r0 : r1
    const t = tileAt.get(`${x},${y}`)
    if (t) coords.push(<text key={`cf-${col}`} x={x * U + U - 9} y={y * U + U - 8} className={`sq-coord file${t.dark ? ' on-dark' : ''}`}>{String.fromCharCode(97 + col)}</text>)
  }

  // ── Flat highlights ───────────────────────────────────────────────
  // recruit: a free square must read as "tap me" — a solid gold frame
  // around the square with a light tint inside, gently breathing; frames
  // fade in when they appear and fade out (lingering) when they go
  const homeSquares = highlights.filter(h => h.kind === 'home').map(h => h.square)
  const homeLeaving = useLingering(homeSquares)
  // (HTML in the board plane, not in the SVG: anything that animates forever
  // inside the board SVG makes the browser repaint every tile, every frame —
  // as its own layer the breathing is just an opacity change on the GPU)
  const homeEl = (square, leaving) => {
    const { x, y } = atSq(square)
    return (
      <div key={`hl-home-${square}`} className={`bd-home${leaving ? ' leaving' : ''}`}
        style={{ left: x * cell + cell * 0.05, top: y * cell + cell * 0.05, width: cell * 0.9, height: cell * 0.9 }} />
    )
  }
  const homeEls = [
    ...homeSquares.map(sq => homeEl(sq, false)),
    ...homeLeaving.map(sq => homeEl(sq, true)),
  ]
  // check / card targets pulse the same way: a layer over the tile's top
  // (the tile's own tint stays still)
  const pulseEls = highlights.filter(h => (h.kind === 'check' || h.kind === 'card') && tinted.has(h.square)).map(({ square, kind }) => {
    const { x, y } = atSq(square)
    return <div key={`pulse-${kind}-${square}`} className={`bd-pulse ${kind}`} style={{ left: x * cell, top: y * cell, width: cell, height: cell }} />
  })
  const hl = [
    ...highlights.filter(h => h.kind !== 'home' && !tinted.has(h.square)).map(({ square, kind }, i) => {
      const { x, y } = atSq(square)
      return <rect key={`hl-${kind}-${square}-${i}`} x={x * U} y={y * U} width={U} height={U} rx={TILE_R} className={HL_CLASS[kind] ?? 'hl-move'} />
    }),
  ]
  const ghostTargets = borderTargets
    .filter(sq => !extra.has(sq))
    .map(sq => {
      const { x, y } = atSq(sq)
      return (
        <g key={`gh-${sq}`} className="sq-ghost">
          <rect x={x * U + 6} y={y * U + 6} width={U - 12} height={U - 12} rx={10} />
          <text x={x * U + U / 2} y={y * U + U / 2}>+</text>
        </g>
      )
    })
  const outlineEls = [
    ...(selected ? [{ square: selected, kind: 'select' }] : []),
    ...outlines,
  ].map(({ square, kind }) => {
    const { x, y } = atSq(square)
    return <rect key={`ol-${kind}-${square}`} x={x * U + 3} y={y * U + 3} width={U - 6} height={U - 6} rx={TILE_R - 3} className={`ol-${kind}`} />
  })

  // ── Fog / meteors / mines / frozen / unstable (flat on the table) ──
  const fog = []
  fogZones.forEach((zone, zi) => {
    zone.cells.forEach((sq, ci) => {
      const { x, y } = atSq(sq)
      const jx = ((ci * 37) % 11) - 5
      const jy = ((ci * 53) % 9) - 4
      fog.push(<circle key={`fog-${zi}-${sq}`} className="fog-puff" cx={x * U + U / 2 + jx} cy={y * U + U / 2 + jy} r={U * 0.56} />)
    })
  })
  const fogBadges = fogZones.map((zone, zi) => {
    const mid = zone.cells[Math.floor(zone.cells.length / 2)]
    if (!mid) return null
    const { x, y } = atSq(mid)
    return (
      <g key={`fogb-${zi}`} className="fog-badge" transform={`translate(${x * U + U / 2} ${y * U + U * 0.2})`}>
        <rect x={-24} y={-13} width={48} height={26} rx={7} />
        <path d="M-15 4 H-3 A4 4 0 0 0 -3 -4 A5 5 0 0 0 -12 -6 A4.5 4.5 0 0 0 -15 4 Z" />
        <text x={9} y={1}>{zone.turnsLeft}</text>
      </g>
    )
  })
  // ── Marks lying ON the tiles (HTML in the tilted plane) ─────────
  // freeze mine = the card itself on the tile, softly glowing; meteor = a
  // dashed target turning slowly with the turns-left badge
  const plane = []
  mines.filter(m => m.square).forEach((m, i) => {
    const { x, y } = atSq(m.square)
    plane.push(
      <PlaneMark key={`mine-${m.square}-${i}`} className="pm-mine" x={x} y={y} cell={cell}>
        <CardIcon id="freeze" size={Math.round(cell * 0.6)} radius={Math.round(cell * 0.14)} iconScale={0.66} />
      </PlaneMark>,
    )
  })
  meteors.filter(m => m.square).forEach((m, i) => {
    const { x, y } = atSq(m.square)
    plane.push(
      <PlaneMark key={`met-${m.square}-${i}`} className="pm-meteor" x={x} y={y} cell={cell}>
        <span className="pm-tgt"><span className="pm-target" /></span>
        <b className="pm-count" key={m.turnsLeft}>{m.turnsLeft}</b>
      </PlaneMark>,
    )
  })
  const frozen = []
  Object.entries(pieces).forEach(([sq, p]) => {
    if (!p.frozen || tinted.has(sq)) return
    const { x, y } = atSq(sq)
    frozen.push(<rect key={`fr-${sq}`} x={x * U} y={y * U} width={U} height={U} rx={TILE_R} className="hl-frozen" />)
  })
  // ── Pointer drag (mouse + touch) ──────────────────────────────────
  const dragRef = useRef(null) // { square, x0, y0, started, rect }
  const [dragGhost, setDragGhost] = useState(null) // { x, y, size, piece }
  const squareAt = (x, y) => {
    const el = document.elementFromPoint(x, y)?.closest?.('[data-square]')
    return el && sceneRef.current?.contains(el) ? el.getAttribute('data-square') : null
  }
  // Pointer input lives on the SQUARES only (click / tap / hover / drag
  // start) — a tall piece drawn over the square behind it never steals it.
  const onCellPointerDown = (e, sq) => {
    if (!interactive || e.button > 0 || !pieces[sq] || !canDrag?.(sq)) return
    const rect = sceneRef.current?.querySelector(`.bd-piece[data-square="${sq}"] .bd-art`)?.getBoundingClientRect()
    dragRef.current = { square: sq, x0: e.clientX, y0: e.clientY, started: false, size: rect ? Math.max(rect.width, rect.height) : cell }
  }
  const onPointerMove = useCallback((e) => {
    const d = dragRef.current
    if (!d) return
    if (!d.started) {
      if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < DRAG_THRESHOLD) return
      d.started = true
      onDragStart?.(d.square)
    }
    setDragGhost({ x: e.clientX, y: e.clientY, size: d.size, piece: pieces[d.square] })
    const over = squareAt(e.clientX, e.clientY)
    if (over !== d.over) { d.over = over; onDragOver?.(over) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pieces, onDragStart, onDragOver])
  const onPointerUp = useCallback((e) => {
    const d = dragRef.current
    dragRef.current = null
    if (!d) return
    if (d.started) {
      setDragGhost(null)
      const to = squareAt(e.clientX, e.clientY)
      suppressRef.current = true
      setTimeout(() => { suppressRef.current = false }, 0)
      if (to && to !== d.square) onDrop?.(d.square, to)
      else onDragCancel?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onDrop, onDragCancel])
  const suppressRef = useRef(false)
  useLayoutEffect(() => {
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
    }
  }, [onPointerMove, onPointerUp])

  const click = (sq) => {
    if (suppressRef.current) { suppressRef.current = false; return }
    if (interactive) onSquareClick?.(sq)
  }

  // ── Hit cells ─────────────────────────────────────────────────────
  // Squares you can act on (they answer hover — see interactions.css).
  const actionable = new Map()
  if (interactive) highlights.forEach(({ square, kind }) => { if (['home', 'move', 'capture', 'card', 'premove'].includes(kind)) actionable.set(square, kind) })
  const hitSquares = []
  for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) hitSquares.push(squareName(row, col, rows))
  const outside = [...new Set([...extraCells, ...borderTargets])].filter(sq => !(rankOf(sq) >= 1 && rankOf(sq) <= rows && colOf(sq) >= 0 && colOf(sq) < cols))
  const cells = [...hitSquares, ...outside].map(sq => {
    const { x, y } = atSq(sq)
    const p = pieces[sq]
    return (
      <div
        key={`c-${sq}`}
        className={`bd-cell${actionable.has(sq) ? ' can' : ''}${actionable.get(sq) === 'capture' ? ' cap' : ''}`}
        style={{ left: x * cell, top: y * cell, width: cell, height: cell }}
        data-square={sq}
        data-piece={p ? `${p.color}-${p.type}` : undefined}
        onClick={() => click(sq)}
        onPointerDown={e => onCellPointerDown(e, sq)}
        onPointerEnter={e => { if (e.pointerType === 'mouse') setHoverSq(sq) }}
        onPointerLeave={() => setHoverSq(h => (h === sq ? null : h))}
      />
    )
  })

  // ── Pieces ────────────────────────────────────────────────────────
  // Drawn in a FLAT layer over the tilted board, not inside its 3D scene:
  // an upright sprite inside a tilted plane cuts through it (the front of
  // the base disappeared under the squares). Each piece is pinned by its
  // skin's anchor point (where the piece's base centre is in the picture)
  // to the projected centre of its square, sized from that square's on-
  // screen width, and stacked front-over-back by screen y.
  const anim = lastMoveAnim
  const pos = proj
  const artFor = (sq, type) => {
    const q = pos[sq]
    if (!q) return null
    const size = q.w * pieceSkin.scale * (pieceSkin.typeScale?.[type] ?? 1)
    // a standing piece's footprint is a disc around the centre: its front
    // edge (the art's base line) shows a little below the square's centre
    const foot = q.cy + q.h * BASE_DROP
    return { left: q.cx - size / 2, top: foot - size * (1 - pieceSkin.anchor), width: size, height: size, zIndex: 10 + Math.round(q.cy), '--cell': `${q.w}px` }
  }
  // a piece that appears mid-game drops in; an unstable piece that changed
  // shape pops. Both are noticed against the previous render's pieces and
  // held for the length of their animation (renders in between keep it).
  const prev = prevPiecesRef.current
  const now = Date.now()
  const fxEls = []
  const held = key => { const h = fxHold.current.get(key); return h && h.until > now ? h : null }
  // the square a freeze mine just went off on: its ice pops as the card
  // jumps out, and the frozen piece shivers in it a little later
  const mineHit = mineStrikeAnim?.strike ? mineStrikeAnim : null
  const pieceEls = Object.entries(pieces).map(([sq, p]) => {
    const box = artFor(sq, p.type)
    if (!box) return null
    const q = pos[sq]
    const k = q.w / 80
    let cls = ''
    let style = {}
    let key = `${sq}:${p.type}`
    const isMove = anim && (anim.type === 'move' || anim.type === 'capture') && sq === anim.to
    const was = prev[sq]
    if (late && !assembling && !was && !isMove) fxHold.current.set(`spawn:${sq}`, { until: now + 700, ts: now })
    if (was && was.unstable && was.type !== p.type && was.color === p.color) fxHold.current.set(`morph:${sq}`, { until: now + 650, ts: now })
    if (was?.unstable && p.unstable && was.unstable.turnsLeft !== p.unstable.turnsLeft) fxHold.current.set(`ubump:${sq}`, { until: now + 300, ts: now })
    const spawn = held(`spawn:${sq}`)
    const morph = held(`morph:${sq}`)
    const ubump = held(`ubump:${sq}`)
    if (morph) fxEls.push(<MorphFx key={`morph-${sq}-${morph.ts}`} q={q} ts={morph.ts} />)
    const delta = (from) => (pos[from] ? { '--dx': `${pos[from].cx - pos[sq].cx}px`, '--dy': `${pos[from].cy - pos[sq].cy}px` } : {})
    if (anim && (anim.type === 'move' || anim.type === 'capture') && sq === anim.to && anim.from) {
      cls = anim.type === 'capture' ? ' capturing' : ' moving'
      style = delta(anim.from)
      key = `${sq}-${anim.ts}`
    } else if (anim && anim.type === 'bounce' && sq === anim.from && anim.to) {
      cls = ' bouncing'
      style = delta(anim.to)
      key = `${sq}-${anim.ts}`
    }
    if (sq === liftSquare) cls += ' lifted'
    if (sq === hideSquare) cls += ' dragging'
    if (p.unstable) cls += ' unstable'
    if (spawn && !cls.includes('moving')) cls += ' spawning'
    if (morph) cls += ' morphing'
    if (p.frozen) cls += ' frozen'
    const shiver = p.frozen && mineHit?.strike.square === sq
    if (shiver) { cls += ' shiver'; style = { ...style, '--wig-d': fixedDelay(`wig:${sq}:${mineHit.ts}`, mineHit.ts + MINE_HIT * 1000 - now) } }
    // extra HP (from a Shield) shows as the shield outline instead of HP
    // pips; only the Stone keeps its pips
    if ((p.hp ?? 1) > 1 && p.type !== 'barricade') cls += ' shielded'
    if (interactive && canDrag?.(sq)) cls += ' mine'
    if (sq === hoverSq) cls += ' hovered'
    if (assembling && !cls.includes('moving')) { cls += ' entering'; style = { ...style, '--in-d': `${wave(atSq(sq).x, atSq(sq).y) + 260}ms` } }
    const maxHp = p.type === 'barricade' ? Math.max(p.hp ?? 1, 2) : 1
    // frozen: a block of ice over the whole tile, the piece inside it
    if (p.frozen) {
      const top = box.top + box.height * pieceSkin.top - 6 * k
      const bottom = q.cy + 36 * k * (q.h / q.w)
      fxEls.push(
        <span key={`ice-${sq}`} className={`bd-ice${shiver ? ' shiver' : ''}`} style={{
          left: q.cx - 43 * k, width: 86 * k, top, height: bottom - top, zIndex: box.zIndex, '--k': k,
          '--ice-d': shiver ? fixedDelay(`ice:${sq}:${mineHit.ts}`, mineHit.ts + (MINE_HIT + 0.1) * 1000 - now) : '0ms',
          '--wig-d': shiver ? fixedDelay(`iwig:${sq}:${mineHit.ts}`, mineHit.ts + MINE_HIT * 1000 - now) : '0ms',
        }} />,
      )
    }
    return (
      <div
        key={key}
        className={`bd-piece${cls}`}
        style={{ ...box, '--anchor': pieceSkin.anchor, '--k': k, ...style }}
        data-square={sq}
        data-piece={`${p.color}-${p.type}`}
      >
        <div className="bd-stand">
          <Piece type={p.type} color={p.color} className="bd-art" style={ART_FILL} />
          {(maxHp > 1) && (
            <span className="bd-hp" aria-label={`HP ${p.hp}`} style={{ top: `${pieceSkin.top * 100 - 12}%` }}>
              {Array.from({ length: maxHp }, (_, i) => <i key={i} className={i < (p.hp ?? 1) ? 'on' : ''} />)}
            </span>
          )}
          {p.unstable && (() => {
            // what it turns into next and in how many of its moves
            // (it changes when turnsLeft turns odd; at 0 it reverts)
            const u = p.unstable
            const next = u.turnsLeft <= 1 ? u.originalType : u.nextType
            const turns = u.turnsLeft % 2 === 0 || u.turnsLeft <= 1 ? 1 : 2
            return next && (
              <span className="bd-uns" style={{ top: `${pieceSkin.top * 100}%` }}>
                <span key={u.turnsLeft} className={`bd-uns-ball${ubump ? ' bump' : ''}`}>
                  <Piece type={next} color={p.color} size={Math.round(34 * k)} center thin />
                  <b>{turns}</b>
                </span>
              </span>
            )
          })()}
        </div>
      </div>
    )
  })
  ;(meteorStrikeAnim?.strikes ?? []).forEach((st, i) => {
    const q = pos[st.square]
    if (!q) return
    const box = st.destroyed ? artFor(st.square, st.destroyed.type) : null
    fxEls.push(
      <MeteorFx key={`met-${meteorStrikeAnim.ts}-${i}`} q={q} ts={meteorStrikeAnim.ts} sceneRef={i === 0 ? sceneRef : null}
        victim={box ? { box, piece: st.destroyed, anchor: pieceSkin.anchor } : null} />,
    )
  })
  if (mineHit && pos[mineHit.strike.square]) {
    fxEls.push(<MineFx key={`mine-${mineHit.ts}`} q={pos[mineHit.strike.square]} ts={mineHit.ts} />)
  }
  if (ghost && !pieces[ghost.square]) {
    const box = artFor(ghost.square, ghost.type)
    if (box) pieceEls.push(
      <div key="ghost" className="bd-piece ghost" style={{ ...box, '--anchor': pieceSkin.anchor }}>
        <div className="bd-stand">
          <Piece type={ghost.type} color={ghost.color} className="bd-art" style={ART_FILL} />
        </div>
      </div>,
    )
  }

  const gridW = cols * cell
  const gridH = rows * cell
  const frameW = gridW + fit.fp * 2 + fit.co
  const frameH = gridH + fit.fp * 2 + fit.co

  return (
    <div className="bd-scene" ref={sceneRef} data-board={boardSkin} {...testAttrs}>
      {cell > 0 && (
        <div className="bd-center" style={{ transform: `translate(${fit.dx}px, ${fit.dy}px)` }}>
        <div
          ref={frameRef}
          className={`bd-frame${fit.tilt ? ' tilted' : ''}`}
          style={{ width: frameW, height: frameH, padding: `${fit.fp}px ${fit.fp}px 0`, gridTemplateColumns: `${fit.co}px auto`, gridTemplateRows: `auto ${fit.co}px`, '--cell': `${cell}px`, '--persp': `${Math.round(frameW * (fit.persp ?? 2.4))}px` }}
        >
          <div className="bd-grid" style={{ width: gridW, height: gridH }}>
            <svg className="bd-svg" viewBox={`0 0 ${W} ${H}`} width={gridW} height={gridH} aria-hidden="true">
              <defs>
                <filter id="bd-fog-blur" x="-50%" y="-50%" width="200%" height="200%">
                  <feGaussianBlur stdDeviation="9" />
                </filter>
              </defs>
              {squares}
              <g className={`bd-coords${assembling ? ' in' : ''}`}>{coords}</g>
              {hl}
              {frozen}
              {ghostTargets}
              {outlineEls}
            </svg>
            {fog.length > 0 && (
              <svg className="bd-fog" viewBox={`0 0 ${W} ${H}`} width={gridW} height={gridH} aria-hidden="true">
                <g className="fog-layer" filter="url(#bd-fog-blur)">{fog}</g>
                {fogBadges}
              </svg>
            )}
            {homeEls}
            {pulseEls}
            {plane}
            {cells}
            {children?.({ cell, atSq })}
          </div>
        </div>
        </div>
      )}
      <div className="bd-pieces">{pieceEls}{fxEls}</div>
      {dragGhost && createPortal(
        <div className="bd-drag-ghost" style={{ left: dragGhost.x, top: dragGhost.y, width: dragGhost.size, height: dragGhost.size }}>
          {dragGhost.piece && <Piece type={dragGhost.piece.type} color={dragGhost.piece.color} size={dragGhost.size} />}
        </div>,
        document.body,
      )}
    </div>
  )
}

// `look` = board skin id (SkinContext BOARD_SKINS); only 'classic' for now.
// Memoised: a hover or a highlight changes one or two tiles, and the board
// re-renders on every one of them — the other tiles must not.
const sameTints = (a = [], b = []) => a.length === b.length && a.every((c, i) => c === b[i])
const SquareRect = memo(SquareRectImpl, (a, b) =>
  a.x === b.x && a.y === b.y && a.dark === b.dark && a.look === b.look && a.delay === b.delay && a.fresh === b.fresh && sameTints(a.tints, b.tints))
// eslint-disable-next-line no-unused-vars
function SquareRectImpl({ x, y, dark, tints = [], look, delay = 0, fresh = false }) {
  // how this tile arrived is fixed at mount: part of the assembly wave, or
  // added later (Add Cell) — that one lands with a gold flash
  // (delay null = the board was already built: the tile just IS there — a
  // board that remounts, e.g. recruit → battle, must not replay anything)
  const [arrival] = useState(() => ({ delay: fresh ? CARD_BEAT : delay, fresh, still: !fresh && delay == null }))
  return (
    <g className={`${dark ? 'sq-dark' : 'sq-light'}${arrival.still ? '' : ' sq-tile'}${arrival.fresh ? ' sq-added' : ''}`} style={arrival.still ? undefined : { animationDelay: `${arrival.delay}ms`, '--land': `${arrival.delay}ms` }}>
      <rect x={x} y={y + SLAB_RIM} width={U} height={U} rx={TILE_R} className="sq-rim" />
      <rect x={x} y={y + SLAB} width={U} height={U} rx={TILE_R} className="sq-side" />
      {tints.map((c, i) => <rect key={`s${i}`} x={x} y={y + SLAB} width={U} height={U} rx={TILE_R} className={c} />)}
      <rect x={x} y={y} width={U} height={U} rx={TILE_R} className="sq-top" />
      {tints.map((c, i) => <rect key={`t${i}`} x={x} y={y} width={U} height={U} rx={TILE_R} className={`${c} top`} />)}
      <rect x={x + 1.5} y={y + 1.5} width={U - 3} height={U - 3} rx={TILE_R - 1} className="sq-line" />
      {arrival.fresh && <rect x={x} y={y} width={U} height={U} rx={TILE_R} className="sq-flash" />}
    </g>
  )
}

// A mark lying on a tile (mine card, meteor target); pops in as it appears.
function PlaneMark({ className, x, y, cell, children }) {
  return (
    <div className={`bd-plane ${className}`} style={{ left: x * cell, top: y * cell, width: cell, height: cell }}>
      <div className="pm-in">{children}</div>
    </div>
  )
}
