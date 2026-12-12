import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { t } from '../../i18n'
import Overlay from '../ui/Overlay'
import { Piece } from '../../skins/Piece'

// Round ends that happen ON the board (a capture, the last piece, no moves)
// — the result waits a beat so the player sees what happened first. The beat
// is never silent: the reason pops over the board at once (ResultBeat), and a
// tap skips straight to the result.
const BOARD_ENDS = new Set(['king_captured', 'elimination', 'checkmate', 'no_moves', 'stalemate'])
export const RESULT_BEAT_MS = 1400
export function resultBeat(result) { return result && BOARD_ENDS.has(result.type) ? RESULT_BEAT_MS : 0 }

// [shown, skip]: shown once `on` has held for `ms` (immediately when ms is 0)
export function useRevealAfter(on, ms) {
  const [shown, setShown] = useState(on && !ms)
  useEffect(() => {
    if (!on) { setShown(false); return }
    if (!ms) { setShown(true); return }
    const id = setTimeout(() => setShown(true), ms)
    return () => clearTimeout(id)
  }, [on, ms])
  return [shown, () => { if (on) setShown(true) }]
}

// The beat before the result: why the round ended. It sits just above the
// board (measured), never over it — the deciding capture stays in view.
export function ResultBeat({ text, outcome = 'win', onSkip }) {
  const tagRef = useRef(null)
  useLayoutEffect(() => {
    const tag = tagRef.current
    // the tiles (not the board box with its headroom), and the tallest piece
    const grid = document.querySelector('[data-testid=board] .bd-grid')
    if (!tag || !grid) return
    const r = grid.getBoundingClientRect()
    let edge = r.top
    for (const p of document.querySelectorAll('[data-testid=board] .bd-piece')) edge = Math.min(edge, p.getBoundingClientRect().top)
    // anchored by its bottom: when the display font lands and the line
    // wraps, it grows up, away from the board
    tag.style.top = 'auto'
    tag.style.bottom = `${Math.min(window.innerHeight - tag.offsetHeight - 8, window.innerHeight - edge + 10)}px`
    tag.style.left = `${r.left + r.width / 2}px`
  }, [text])
  if (!text) return null
  return (
    <div className="rs-beat" onClick={onSkip} data-testid="result-beat">
      <div ref={tagRef} className={`rs-beat-tag ${outcome}`}>{text}</div>
    </div>
  )
}

// Round / match result over the frozen board: crown with rays, title,
// both players with the running score, the next step.
export default function ResultModal({
  title, reason, outcome = 'draw', // 'win' | 'loss' | 'draw'
  me, opp,                          // { color, name, score }
  roundsToWin = 2, showDots = true,
  primary, secondary, note,         // primary/secondary: { label, onClick, disabled, countdownMs, pulse }
  banner,                           // { tone: 'offer' | 'muted', color, text } — e.g. "X предлагает реванш!"
  footer,                           // optional extra row under the actions
}) {
  const side = (p, mine) => (
    <div className="rs-side">
      <span className={`ui-avatar ${p.color}`}><Piece type="king" color={p.color} size={40} center /></span>
      <span className="rs-side-name">{p.name}</span>
      {showDots && (
        <span className="rs-dots" aria-hidden="true">
          {Array.from({ length: roundsToWin }, (_, i) => <i key={i} className={i < p.score ? 'on' : ''} />)}
        </span>
      )}
      <span className="sr-only">{mine ? t('common.you') : t('common.opponent')}</span>
    </div>
  )
  return (
    <Overlay sheet={false}>
      <div className="ui-modal rs-card" role="dialog" aria-label={title}>
        <div className={`rs-crown ${outcome}`}>
          <Piece type="king" color={outcome === 'loss' ? opp.color : me.color} size={44} center />
        </div>
        <h2 className="rs-title">{title}</h2>
        {reason && <p className="rs-reason">{reason}</p>}
        <div className="rs-score">
          {side(me, true)}
          <div className="rs-nums"><span className="me">{me.score}</span><span>:</span><span>{opp.score}</span></div>
          {side(opp, false)}
        </div>
        {banner && (
          <div className={`rs-banner ${banner.tone}`} role="status" data-testid="result-banner">
            <span className={`ui-avatar md ${banner.color}`}><Piece type="king" color={banner.color} size={24} center thin /></span>
            <span className="rs-banner-text">{banner.text}</span>
          </div>
        )}
        <div className="ui-modal-actions" style={{ marginTop: 0 }}>
          {secondary && <button className="ui-btn" onClick={secondary.onClick} disabled={secondary.disabled}>{secondary.label}</button>}
          {primary && (
            <button className={`ui-btn primary rs-next${primary.pulse ? ' pulse' : ''}`} onClick={primary.onClick} disabled={primary.disabled} data-testid="result-primary">
              {primary.label}
              {primary.countdownMs > 0 && <span className="rs-next-track"><span className="rs-next-bar" style={{ animationDuration: `${primary.countdownMs}ms` }} /></span>}
            </button>
          )}
        </div>
        {note && <p className="rs-note">{note}</p>}
        {footer && <div className="rs-footer">{footer}</div>}
      </div>
    </Overlay>
  )
}
