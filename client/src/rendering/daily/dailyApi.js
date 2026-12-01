import { API_BASE } from '../../net/serverUrl'
import { visitorId } from '../../analytics'

// Today's challenge + leaderboard + my best/streak (server/index.js /api/daily).
export async function fetchDaily(day) {
  const q = new URLSearchParams({ vid: visitorId })
  if (day) q.set('day', day)
  const res = await fetch(`${API_BASE}/api/daily?${q}`)
  if (!res.ok) throw new Error('err.server')
  return res.json()
}

// { h, m } until the next day, for t('daily.hm').
export function countdownParts(ms) {
  const total = Math.max(1, Math.ceil(ms / 60000))
  return { h: Math.floor(total / 60), m: total % 60 }
}
