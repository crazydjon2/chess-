// Portal mode: the game embedded on a game portal (CrazyGames, Newgrounds,
// Game Jolt…) via mischess.com/?portal=<name>. Portals forbid links that lead
// to a playable copy elsewhere, so in this mode nothing points at mischess.com:
// friends are invited by room code, daily shares carry no link, and the
// Discord nudge in the empty room list is hidden (the menu entry stays —
// community links in the menu are allowed).
//
// The flag arrives once in the query string; in-app navigation drops the
// query, so it's kept for the tab's lifetime in sessionStorage.
const KEY = 'mischess.portal'

function detect() {
  try {
    const q = new URLSearchParams(location.search).get('portal')
    if (q && /^[a-z0-9_-]{1,32}$/i.test(q)) {
      const name = q.toLowerCase()
      sessionStorage.setItem(KEY, name)
      return name
    }
    // the portal build carries its portal name (VITE_PORTAL) in itself
    return sessionStorage.getItem(KEY) || import.meta.env.VITE_PORTAL || null
  } catch {
    return null
  }
}

export const PORTAL = detect()
export const IS_PORTAL = PORTAL != null
