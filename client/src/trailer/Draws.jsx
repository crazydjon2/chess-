// 9:16 "World championship so far:" — v2 (v1 was "too chaotic, can't tell
// what happens on the board"): ONE card, ONE story, camera on the target.
// Grey Petrov + three DRAW stamps (frame 0 already has the first one) →
// "my game:" → Meteor icon drops on their queen (zoomed in) → big turn
// counter 2 → 1 + the rule in one line → BOOM → "result: not a draw." →
// "back to the world championship:" (grey again, zoomed out = loops into
// frame 0). No end card. Footage: tools/trailer/shots.mjs `petrov2`.
import { CardIcon } from '../skins/Piece'
import { QUIZ_W, QUIZ_H, S, Words, Stamp } from './Quiz'

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))
const prog = (t, a, b) => clamp((t - a) / (b - a))
const lerp = (a, b, p) => a + (b - a) * p
const easeOut = p => 1 - (1 - p) ** 3
const easeInOut = p => (p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2)
const backOut = (p, s = 2.2) => 1 + (s + 1) * (p - 1) ** 3 + s * (p - 1) ** 2
function shake(t, t0, dur, amp) {
  const p = (t - t0) / dur
  if (p < 0 || p > 1) return [0, 0]
  const k = amp * (1 - p) ** 2
  return [Math.sin(t * 91) * k, Math.cos(t * 77) * k]
}
const rnd = n => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x) }

export const DRAWS = {
  wch: {
    src: 'petrov2', board: [190, 562], cy: 376,
    target: [197, 220], // d8 in footage px (the black queen)
    zoom: 1.8,
    // footage segments [from, to, clip seconds]; from === to is a freeze
    seq: [
      [1.0, 1.0, 2.4],     // 0 grey: three DRAW stamps
      [4.4, 5.3, 1.4],     // 1 colour, zoom on the queen, meteor icon drops in (card animation cut)
      [5.3, 6.4, 1.3],     // 2 white h3, black h6 → counter 2 → 1
      [6.4, 8.6, 1.1],     // 3 fast: white a3, black a6
      [8.6, 9.2, 1.7],     // 4 impact, slow-mo
      [9.2, 11.0, 2.0],    // 5 result: not a draw.
      [11.0, 4.4, 1.0],    // 6 REWIND: footage runs backwards (stops before the card popup), grey, zoom out
      [1.0, 1.0, 0.3],     // 7 = frame 0 exactly (title + first DRAW) → seamless loop
    ],
    draws: [0, 0.7, 1.4],
    countdownTo1: { seg: 2, ft: 6.15 }, // black's 1st move lands → "1"
    boomAt: { seg: 4, ft: 8.95 },
    music: { f: 'music/trailer-loop.wav', v: 0.9 },
  },
}

const DY = 440 // canvas y of the footage board centre
const segStart = (c, i) => c.seq.slice(0, i).reduce((s, x) => s + x[2], 0)
export const drawsDuration = c => segStart(c, c.seq.length)
function at(c, { seg, ft }) {
  const [a, b, d] = c.seq[seg]
  const t0 = segStart(c, seg)
  return a === b ? t0 + Math.min(ft - a, d) : t0 + d * clamp((ft - a) / (b - a))
}
function footTime(c, t) {
  let tt = t
  for (const [a, b, d] of c.seq) {
    if (tt <= d) return a === b ? a : a + (b - a) * (tt / d)
    tt -= d
  }
  return c.seq.at(-1)[1]
}

export function drawsSfx(c) {
  const tw = segStart(c, 1), end = drawsDuration(c), back = segStart(c, 6)
  const boom = at(c, c.boomAt), m = c.music
  const muffled = 'highpass=f=350,lowpass=f=1600'
  return [
    { t: 0, f: m.f, ss: 0, dur: tw, v: m.v, fadeOut: 0.05, fx: muffled },
    { t: tw, f: m.f, ss: tw, dur: back - tw, v: m.v * 0.6, fadeOut: 0.1 },
    { t: back, f: m.f, ss: back, dur: end - back, v: m.v, fx: muffled },
    ...c.draws.map((d, i) => ({ t: d + 0.02, f: S.plate, v: 0.9 + i * 0.1 })),
    { t: tw - 0.05, f: S.whoosh, v: 0.8 },
    { t: tw + 0.35, f: S.card, v: 0.9 },
    { t: tw + 0.6, f: S.drop, v: 0.8 },
    { t: segStart(c, 2) + 0.05, f: S.tick, v: 1.2 },
    { t: at(c, c.countdownTo1), f: S.tick, v: 1.6 },
    { t: boom - 0.3, f: S.whoosh, v: 0.7 },
    { t: boom, f: S.boulder, v: 1 },
    { t: boom, f: S.metal, v: 0.6 },
    { t: segStart(c, 5) + 0.1, f: S.pop, v: 0.8 },
    { t: back - 0.05, f: S.whoosh, v: 0.5 },
  ]
}

export function DrawsClip({ c, t, footage }) {
  const ft = footTime(c, t)
  const tw = segStart(c, 1), back = segStart(c, 6), hold = segStart(c, 7)
  const first = t < tw || t >= hold // the draw part: the start, and the loop-back frame (identical to frame 0)
  const boomT = at(c, c.boomAt), oneT = at(c, c.countdownTo1)
  const grey = Math.max(1 - prog(t, tw, tw + 0.2), prog(t, back, back + 0.3))
  const filter = `grayscale(${0.9 * grey}) brightness(${1 - 0.22 * grey}) contrast(${1 - 0.08 * grey})`

  // camera: zoom onto the queen after the cut, back out for the loop-back
  const zIn = easeInOut(prog(t, tw + 0.05, tw + 0.5)) * (1 - easeInOut(prog(t, back, back + 0.45)))
  let zoom = lerp(1, c.zoom, zIn) * (1 + 0.06 * backOut(prog(t, boomT, boomT + 0.2)) * (1 - prog(t, boomT + 0.5, boomT + 1.1)))
  if (t < tw) zoom = lerp(1, 1.04, prog(t, 0, tw))
  let [sx, sy] = shake(t, boomT, 0.5, 14)
  const gl = t >= tw - 0.05 && t < tw + 0.28
  if (gl) sx += (rnd(Math.floor(t * 30)) - 0.5) * 26
  const [b0, b1] = c.board
  const [qx, qyF] = c.target
  const qy0 = qyF - c.cy + DY // queen in canvas px (also the zoom origin)
  const camY = lerp(0, 430 - qy0, zIn) // while zoomed, slide the queen down to mid-screen (room for the text above)
  const qy = qy0 + camY
  const cam = { transformOrigin: `${qx}px ${qy0}px`, transform: `translate(${sx}px, ${sy + camY}px) scale(${zoom})` }

  // meteor icon drops onto the queen right after the cut
  const dropP = easeOut(prog(t, tw + 0.25, tw + 0.6))
  const iconOn = t >= tw + 0.25 && t < boomT
  const counter = t < oneT ? 2 : 1
  const cPop = backOut(prog(t, counter === 2 ? tw + 0.6 : oneT, (counter === 2 ? tw + 0.6 : oneT) + 0.2), 3)
  const showCount = t >= tw + 0.6 && t < boomT

  return (
    <div className="tr qz" style={{ width: QUIZ_W, height: QUIZ_H }}>
      <div className="th-stage" style={{ filter }}>
        <div className="qz-bg" />
        {t >= boomT && t < back && (
          <div className="tr-burst" style={{ '--c': '#FF7A3D', top: qy, opacity: 1 - prog(t, boomT + 0.6, boomT + 1.4), transform: `rotate(${(t - boomT) * 30}deg)` }} />
        )}
        <div style={{ position: 'absolute', inset: 0, ...cam }}>
          <video data-src={c.src} data-time={ft.toFixed(4)} src={`${footage}${c.src}.mp4`} muted playsInline preload="auto" className="cl-video"
            style={{ top: DY - c.cy, clipPath: `inset(${b0}px 0 ${768 - b1}px 0 round 14px)` }} />
        </div>
        {/* target ring on the queen (screen space, so it doesn't get fat with the zoom) */}
        {t >= tw + 0.55 && t < boomT && (
          <svg className="qz-arrow" width={QUIZ_W} height={QUIZ_H}>
            <circle cx={qx + sx} cy={qy + sy} r={46 * (1 + 0.07 * Math.sin(t * 8))} fill="none" stroke="#FF4A3D" strokeWidth="6"
              style={{ filter: 'drop-shadow(0 0 9px #FF4A3D)' }} opacity={prog(t, tw + 0.55, tw + 0.7)} />
          </svg>
        )}
      </div>

      {/* the draw part */}
      {first && c.draws.map((d, i) => {
        if (t >= hold && i > 0) return null
        const lt = t - d
        if (lt < 0) return null
        const p = d === 0 ? 1 : backOut(prog(lt, 0, 0.16), 2.6)
        return (
          <div key={i} className="dr-draw" style={{ top: DY - 110 + i * 95, transform: `translateX(-50%) rotate(${[-6, 4, -3][i]}deg) scale(${lerp(3, 1, p)})`, opacity: d === 0 ? 1 : prog(lt, 0, 0.05) }}>
            <small>game {i + 1}</small>DRAW
          </div>
        )
      })}
      {first && <Words t={t} t0={-1} lines={['world championship', 'so far:']} y={96} size={34} hl={[1]} />}

      {/* mischess */}
      {iconOn && (
        <div className="dr-meteor" style={{ left: qx + sx, top: lerp(qy - 260, qy - 118, dropP) + sy, opacity: prog(t, tw + 0.25, tw + 0.35), transform: `translate(-50%, -50%) rotate(${lerp(-25, 0, dropP)}deg) scale(${lerp(1.5, 1, dropP)})` }}>
          <CardIcon id="meteor" size={58} radius={12} iconScale={0.62} />
        </div>
      )}
      {showCount && (
        <div className="dr-count" style={{ left: qx + sx + 104, top: qy + sy - 112, transform: `translate(-50%, -50%) scale(${lerp(1.6, 1, cPop)})` }}>
          <b>{counter}</b><span>{counter === 2 ? 'turns' : 'turn'}</span>
        </div>
      )}
      {t >= tw && t < segStart(c, 2) && <Words t={t} t0={tw + 0.1} lines={['my game:', 'meteor on the queen']} y={92} size={36} hl={[0]} />}
      {t >= segStart(c, 2) && t < boomT && <Words t={t} t0={segStart(c, 2)} lines={['they know it is coming.', 'not where.']} y={92} size={28} hl={[1]} />}
      {t >= boomT && t < back && <Stamp t={t} t0={boomT} text="BOOM" color="#FF7A3D" y={qy + 140} size={88} life={1.6} />}
      {t >= segStart(c, 5) && t < back && <Words t={t} t0={segStart(c, 5) + 0.05} lines={['result:', 'not a draw.']} y={96} size={46} hl={[1]} />}
      {t >= back && t < hold && <Words t={t} t0={back} lines={["back to the world", "championship:"]} y={96} size={34} hl={[1]} />}
      {t >= back && t < hold && <div className="dr-rewind" style={{ opacity: 1 - prog(t, hold - 0.15, hold) }}><b>◀◀</b><i style={{ top: `${rnd(Math.floor(t * 24)) * 100}%` }} /><i style={{ top: `${rnd(Math.floor(t * 24) + 7) * 100}%` }} /></div>}

      <div className="tr-flash" style={{ opacity: 0.9 * Math.max(0, 1 - Math.abs(t - tw) / 0.16) + 0.6 * Math.max(0, 1 - Math.abs(t - boomT) / 0.1) }} />
      {gl && <div className="th-glitch" style={{ top: rnd(Math.floor(t * 30)) * 600, height: 30 + rnd(Math.floor(t * 30) + 5) * 90 }} />}
      <div className="cl-mark">mischess.com</div>
      <div className="tr-vignette" />
    </div>
  )
}
