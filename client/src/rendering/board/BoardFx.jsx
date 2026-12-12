// One-shot board effects (meteor strike, freeze mine going off, unstable
// piece changing shape), played frame by frame from the same timelines as
// the approved FX concept. Sizes in the concept are for an 80px square:
// k = (on-screen square width) / 80 scales them to this board. Things that
// lie on the table (rings, scorch, target) are squashed vertically by the
// board's tilt: ry = square's on-screen height / width.
import { useEffect, useState } from 'react'
import { Piece, CardIcon } from '../../skins/Piece'

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v))
const prog = (t, a, b) => clamp((t - a) / (b - a))
const easeOut = p => 1 - (1 - p) ** 3
const easeIn = p => p ** 3
const backOut = (p, s = 1.7) => { p = clamp(p); const q = p - 1; return 1 + (s + 1) * q ** 3 + s * q ** 2 }
const lerp = (a, b, p) => a + (b - a) * p

// seconds since `ts`, ticking every frame until `dur`
function useClock(ts, dur) {
  const [t, setT] = useState(() => (Date.now() - ts) / 1000)
  useEffect(() => {
    let raf
    const f = () => {
      const v = (Date.now() - ts) / 1000
      setT(v)
      if (v < dur) raf = requestAnimationFrame(f)
    }
    raf = requestAnimationFrame(f)
    return () => cancelAnimationFrame(raf)
  }, [ts, dur])
  return t
}

// an element centred on (x, y)
const at = (key, cls, x, y, tf = '', css = {}, children = null) => (
  <div key={key} className={`fx2 ${cls}`} style={{ left: x, top: y, transform: `translate(-50%, -50%) ${tf}`, ...css }}>{children}</div>
)

// a ring spreading over the table
const ring = (key, cx, cy, lt, color, max, ry) => {
  if (lt < 0 || lt >= 0.6) return null
  return at(key, 'fx2-ring', cx, cy, `scale(${lerp(0.3, max, easeOut(lt / 0.6))}) scaleY(${ry})`, { '--c': color, opacity: 1 - lt / 0.6, zIndex: 9000 })
}

const CHUNKS = [[-1.1, -1.6], [1.2, -1.9], [-0.5, -2.3], [0.6, -2.6], [-1.7, -0.9], [1.8, -1.1], [-0.2, -2], [1, -1.4]]
const METEOR_HIT = 0.5

// Meteor: the target, the fireball falling from the upper right with its
// flame trail, then flash + two rings + debris + board shake, a scorch
// that cools down, and the piece it destroyed knocked away.
export function MeteorFx({ q, ts, victim, sceneRef }) {
  const t = useClock(ts, METEOR_HIT + 2.4)
  const k = q.w / 80
  const ry = q.h / q.w
  const { cx, cy } = q
  const lt = t - METEOR_HIT
  // board shake
  useEffect(() => {
    const el = sceneRef?.current
    if (!el) return
    const sh = lt >= 0 && lt < 0.45 ? (1 - lt / 0.45) * 7 * k : 0
    el.style.translate = sh ? `${sh * Math.sin(lt * 90)}px ${sh * Math.cos(lt * 70)}px` : ''
  })
  useEffect(() => () => { if (sceneRef?.current) sceneRef.current.style.translate = '' }, [sceneRef])
  if (t > METEOR_HIT + 2.4) return null
  const out = []
  if (lt < 0) {
    out.push(at('tgt', 'fx2-target', cx, cy, `scaleY(${ry}) rotate(${t * 60}deg)`, { zIndex: 5 }))
    const fall = prog(t, 0, METEOR_HIT)
    const P = f => [cx + 170 * k * (1 - f), cy - 460 * k * (1 - easeIn(f))]
    for (let n = 6; n >= 1; n--) {
      const [x, y] = P(clamp(fall - n * 0.05))
      const c = n < 3 ? '#FFE2A0' : n < 5 ? '#FFB46A' : '#FF7A3D'
      out.push(at(`fl${n}`, 'fx2-flame', x, y, `scale(${1.5 - n * 0.17})`, { background: c, opacity: 1 - n * 0.12, zIndex: 9500 }))
    }
    const [rx, ry2] = P(fall)
    out.push(at('rock', 'fx2-rock', rx, ry2, '', { zIndex: 9600 }))
  } else {
    out.push(at('scorch', 'fx2-scorch', cx, cy, `scaleY(${ry})`, { opacity: 1 - prog(lt, 1.4, 2.3), zIndex: 5 }))
    if (lt < 0.3) out.push(at('flash', 'fx2-flash', cx, cy, `scale(${lerp(0.4, 1.3, easeOut(lt / 0.3))})`, { opacity: 1 - lt / 0.3, zIndex: 9700 }))
    out.push(ring('r1', cx, cy, lt, '#FF7A3D', 3.6, ry))
    out.push(ring('r2', cx, cy, lt - 0.12, '#FFE2A0', 2.6, ry))
    if (lt < 0.9) CHUNKS.forEach(([vx, vy], n) => {
      const T = lt
      const x = cx + vx * 70 * k * T * 1.6
      const y = cy + (vy * 150 * T + 330 * T * T) * k
      out.push(at(`ch${n}`, 'fx2-chunk', x, y, `rotate(${(n % 2 ? 1 : -1) * T * 720}deg) scale(${1 - T / 1.1})`, { background: n % 3 ? '#B48E78' : '#5A3A2A', zIndex: 9650 }))
    })
  }
  // the destroyed piece: stands until the hit, then is knocked up, spins, fades
  if (victim && lt < 0.7) {
    const T = clamp(lt / 0.7)
    const dy = (-160 * T + 200 * T * T) * k
    const s = 1 - T * 0.3
    out.push(
      <div key="victim" className="bd-piece fx2-victim" style={{ ...victim.box, '--anchor': victim.anchor, opacity: 1 - T }}>
        <div className="bd-stand" style={{ translate: `0 ${dy}px`, rotate: `${T * 200}deg`, scale: `${s}` }}>
          <Piece type={victim.piece.type} color={victim.piece.color} className="bd-art" style={{ width: '100%', height: '100%' }} />
        </div>
      </div>,
    )
  }
  return <div className="fx2-set" style={{ '--k': k }}>{out}</div>
}

// the mine goes off as the piece lands on it (its move takes ~0.26s)
export const MINE_HIT = 0.26

// Freeze mine: the card jumps out of the tile, an ice ring spreads. (The
// ice block and the piece's shiver are drawn with the frozen piece.)
export function MineFx({ q, ts }) {
  const t = useClock(ts, MINE_HIT + 1.3)
  const k = q.w / 80
  const ry = q.h / q.w
  const hit = t - MINE_HIT
  if (hit < 0 || hit > 1.25) return null
  const out = []
  if (hit < 1.2) {
    const p = backOut(prog(hit, 0, 0.22), 2.6) * 1.1
    out.push(at('card', 'fx2-card', q.cx, q.cy - 50 * k * easeOut(clamp(hit / 0.4)), `scale(${p})`, { opacity: 1 - prog(hit, 0.9, 1.2), zIndex: 9600 },
      <CardIcon id="freeze" size={Math.round(62 * k)} radius={Math.round(14 * k)} iconScale={0.64} />))
  }
  out.push(ring('ring', q.cx, q.cy, hit, '#7CC6E0', 2.6, ry))
  return <div className="fx2-set" style={{ '--k': k }}>{out}</div>
}

// Unstable piece changed shape: purple ring + puffs (the piece itself pops
// with .bd-piece.morphing).
export function MorphFx({ q, ts }) {
  const t = useClock(ts, 0.65)
  const k = q.w / 80
  const ry = q.h / q.w
  if (t > 0.6) return null
  const out = [ring('ring', q.cx, q.cy, t, '#B98BE0', 2.6, ry)]
  if (t < 0.5) {
    const p = prog(t, 0, 0.5)
    const d = lerp(10, 50, easeOut(p)) * k
    for (let n = 0; n < 8; n++) {
      const a = (n / 8) * Math.PI * 2
      out.push(at(`p${n}`, 'fx2-puff', q.cx + Math.cos(a) * d, q.cy - 10 * k * ry + Math.sin(a) * d * 0.6, `scale(${1 - p})`, { zIndex: 9500 }))
    }
  }
  return <div className="fx2-set" style={{ '--k': k }}>{out}</div>
}
