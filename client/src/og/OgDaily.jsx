// The 1200×630 link preview for /daily (og-daily.png). Story in one glance:
// today's enemy army already stands on the board, you have a lone king and
// empty slots to recruit into — beat it, top the leaderboard.
import { Piece } from '../skins/Piece'
import { IconTrophy } from '../rendering/ui/Icons'
import './og.css'
import './og-daily.css'

const COLS = 6, ROWS = 6
// [col, row] from top-left
const ENEMY = [
  { at: [0, 0], type: 'rook' },
  { at: [1, 0], type: 'knight' },
  { at: [2, 0], type: 'queen' },
  { at: [3, 0], type: 'king', cls: 'shielded' },
  { at: [4, 0], type: 'bishop' },
  { at: [5, 0], type: 'rook' },
  { at: [0, 1], type: 'pawn' },
  { at: [1, 1], type: 'pawn' },
  { at: [2, 1], type: 'knight' },
  { at: [3, 1], type: 'pawn' },
  { at: [4, 1], type: 'pawn' },
  { at: [5, 1], type: 'pawn' },
]
const SLOTS = [[1, 5], [2, 5], [4, 5], [2, 4], [3, 4]]

export default function OgDaily() {
  return (
    <div className="og ogd" data-og-ready="1">
      <div className="og-glow" />
      <div className="og-checks" />

      <div className="og-left">
        <div className="ogd-logo"><b>MIS</b>CHESS</div>
        <div className="ogd-title">DAILY<br /><em>CHALLENGE</em></div>
        <div className="ogd-tag">One army. Everyone faces it.<br />Can you beat it?</div>
        <div className="og-chips">
          <span>New every day</span><span>Leaderboard</span><span>Free</span>
        </div>
        <div className="og-url">mischess.com/daily</div>
      </div>

      <div className="og-scene">
        <div className="ogd-banner">TODAY’S ARMY</div>
        <div className="og-board ogd-board">
          {Array.from({ length: COLS * ROWS }, (_, i) => {
            const c = i % COLS, r = Math.floor(i / COLS)
            return <span key={i} className={`og-sq ${(c + r) % 2 ? 'dk' : 'lt'}${r < 2 ? ' enemy' : ''}`} />
          })}
          {SLOTS.map(([c, r], i) => (
            <span key={i} className="og-pc ogd-slot" style={{ '--c': c, '--r': r }}><span>?</span></span>
          ))}
          {ENEMY.map((p, i) => (
            <span key={i} className={`og-pc ${p.cls ?? ''}`} style={{ '--c': p.at[0], '--r': p.at[1] }}>
              <Piece type={p.type} color="black" size={62} center />
              {p.cls === 'shielded' && <span className="og-bubble" />}
            </span>
          ))}
          <span className="og-pc ogd-me" style={{ '--c': 3, '--r': 5 }}>
            <Piece type="king" color="white" size={62} center />
            <span className="og-sweat">?!</span>
          </span>
        </div>

        <div className="ogd-trophy">
          <IconTrophy size={136} />
          <span className="ogd-rank">#1</span>
        </div>
      </div>
    </div>
  )
}
