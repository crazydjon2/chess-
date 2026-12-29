import { useEffect, useState } from 'react'
import { API_BASE } from '../../net/serverUrl'
import { visitorId } from '../../analytics'
import { SPEED_PAR } from '../../game/daily'
import { startParam } from '../../telegram'


// Today's challenge + leaderboard + my best/streak (server/index.js /api/daily).
// opts: top (rows of the leaderboard, 3–200), stats, history.
export async function fetchDaily(day, opts = {}) {
  const q = new URLSearchParams({ vid: visitorId })
  if (day) q.set('day', day)
  if (opts.top) q.set('top', String(opts.top))
  if (opts.stats) q.set('stats', '1')
  if (opts.history) q.set('history', '1')
  const res = await fetch(`${API_BASE}/api/daily?${q}`)
  if (!res.ok) throw new Error('err.server')
  return res.json()
}

// { h, m } until the next day, for t('daily.hm').
export function countdownParts(ms) {
  const total = Math.max(1, Math.ceil(ms / 60000))
  return { h: Math.floor(total / 60), m: total % 60 }
}

// "9:37:12" until the next day.
export function clockParts(ms) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60
  return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
}

// /api/daily for one day, refetched on `reload` changes, when the day rolls
// over and when the tab comes back into view. `day` null = today.
export function useDailyData(day = null, opts = {}, reload = 0) {
  const [data, setData] = useState(null)
  const [tick, setTick] = useState(0)
  const key = JSON.stringify(opts)
  useEffect(() => {
    let alive = true, retry = null
    // today's spec is still being built (day rollover, server restart) or the
    // request failed: ask again shortly instead of showing "loading" forever
    const again = () => { if (alive) retry = setTimeout(() => setTick(n => n + 1), 4000) }
    fetchDaily(day ?? undefined, opts)
      .then(d => { if (!alive) return; setData(d); if (!day && !d.spec) again() })
      .catch(again)
    return () => { alive = false; clearTimeout(retry) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day, key, reload, tick])
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === 'visible') setTick(n => n + 1) }
    document.addEventListener('visibilitychange', onShow)
    return () => document.removeEventListener('visibilitychange', onShow)
  }, [])
  // a new day: fetch it (the timer is set once per answer)
  useEffect(() => {
    if (day || data?.nextInMs == null) return
    const id = setTimeout(() => setTick(n => n + 1), data.nextInMs + 1500)
    return () => clearTimeout(id)
  }, [day, data])
  return data
}

// A win's points by source: coins left, enemy pieces taken, speed.
export function scoreParts(spec, { spent, moves, taken }) {
  if (spent == null || moves == null) return null
  return {
    left: spec.budget - spent,
    taken: taken ?? 0,
    speed: Math.max(0, SPEED_PAR - moves) * (spec.speedMult ?? 1),
  }
}

// Wordle-style attempt row for the share text.
export function attemptEmoji(log, max = 5) {
  return [...(log ?? '').padEnd(max, '.')].slice(0, max).map(c => (c === 'w' ? '🟩' : c === 'x' ? '🟥' : '⬛')).join('')
}

// "Beat my score" links land on /daily?d=<n>&c=<code>: remember whose result
// it was for this tab (the address changes once the game starts).
const CHALLENGE_KEY = 'dailyChallenge'
try {
  const q = new URLSearchParams(location.search)
  if (q.get('c') && q.get('d')) sessionStorage.setItem(CHALLENGE_KEY, JSON.stringify({ d: Number(q.get('d')), c: q.get('c') }))
  // the same from a Telegram link: t.me/...?startapp=<day>_<code> (telegram.js)
  const tg = /^(\d{1,5})_([\w-]{8})$/.exec(startParam() || '')
  if (tg) sessionStorage.setItem(CHALLENGE_KEY, JSON.stringify({ d: Number(tg[1]), c: tg[2] }))
} catch { /* no storage: no challenge line */ }

// The challenger for day #number ({ name, best, log }), unless it's me.
export function useChallenge(number, myCode) {
  const [ch, setCh] = useState(null)
  useEffect(() => {
    let saved = null
    try { saved = JSON.parse(sessionStorage.getItem(CHALLENGE_KEY) || 'null') } catch { /* ignore */ }
    if (!number || !saved || saved.d !== number) return
    let alive = true
    fetch(`${API_BASE}/api/daily/challenge?d=${number}&c=${encodeURIComponent(saved.c)}`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (alive && d) setCh({ ...d, code: saved.c }) })
      .catch(() => {})
    return () => { alive = false }
  }, [number])
  return ch && ch.code !== myCode ? ch : null
}
