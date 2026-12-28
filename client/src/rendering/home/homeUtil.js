import { useEffect, useState } from 'react'
import { MAX_ATTEMPTS } from '../daily/DailyBits'

export function useViewport() {
  const read = () => ({ w: window.innerWidth, h: window.innerHeight })
  const [s, setS] = useState(read)
  useEffect(() => {
    const f = () => setS(read())
    window.addEventListener('resize', f)
    return () => window.removeEventListener('resize', f)
  }, [])
  return s
}

// desk: header with every button, two columns. tab: compact header, stacked
// day card. phone: bottom nav, everything compact.
export const layoutOf = ({ w }) => (w >= 1100 ? 'desk' : w >= 700 ? 'tab' : 'phone')
// A short landscape window (a game portal's iframe, 800×450 and up, or a
// phone held sideways): the daily goes side by side so the Play button is on
// screen without scrolling.
export const isShort = ({ w, h }) => w >= 700 && w < 1100 && h < 620

// Where I am today: a fresh day, an attempt waiting in its room, won (and
// can still improve), only lost so far, or all attempts used.
export function dayState(data) {
  const me = data?.board?.me
  const log = me?.log ?? ''
  const left = Math.max(0, MAX_ATTEMPTS - log.length)
  const base = { log, left, best: me?.best ?? null, rank: me?.rank ?? null, me }
  if (!data) return { kind: 'loading', ...base }
  if (data.resume) return { kind: 'resume', ...base, now: log.length }
  if (left <= 0) return { kind: 'done', ...base }
  if (!log) return { kind: 'new', ...base }
  return { kind: me?.best != null ? 'won' : 'lost', ...base }
}

// The day's leaderboard around my place: one above, me, one below.
export function nearMe(board) {
  const me = board?.me
  if (!me?.rank) return null
  const top = board.top ?? []
  if (me.rank > top.length) return [{ ...me, me: true }]
  const i = me.rank - 1
  return top.slice(Math.max(0, i - 1), i + 2)
}

// "+3 очка — и ты 29-й": what beating the next one up takes.
export function nextUp(board) {
  const me = board?.me
  if (!me?.rank || me.rank <= 1) return null
  const above = (board.top ?? [])[me.rank - 2]
  if (!above || above.score == null || me.best == null) return null
  return { need: Math.max(1, above.score - me.best + 1), rank: me.rank - 1 }
}
