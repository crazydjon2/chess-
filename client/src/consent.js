// Stats notice for the portal build (Newgrounds asks games that may track
// players to say so at start and let them opt out). The choice is kept in
// localStorage; "no" stops client events (analytics.js) and tells the server
// to skip this visitor (socket auth `nt` / `no_track`). The site build never
// asks, so it reads as "yes".
const KEY = 'mischess.stats'

export const NEEDS_NOTICE = import.meta.env.MODE === 'portal'

export function statsChoice() {
  if (!NEEDS_NOTICE) return 'yes'
  try { return localStorage.getItem(KEY) } catch { return null }
}

export const statsOff = () => statsChoice() === 'no'

export function setStatsChoice(value) {
  try { localStorage.setItem(KEY, value) } catch { /* no storage: asked again next visit */ }
}
