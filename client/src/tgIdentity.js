// Telegram Mini App identity (server/tgAuth.js): inside Telegram the player
// is the Telegram account, so phone and desktop share attempts. Telegram
// hands the signed launch data in the URL hash (#tgWebAppData=…); in-app
// navigation drops the hash, so it's kept for the tab in sessionStorage.
import { PORTAL } from './portal'

const INIT_KEY = 'mischess.tgInit'

export function tgInitData() {
  if (PORTAL !== 'telegram') return null
  try {
    const h = new URLSearchParams(location.hash.slice(1)).get('tgWebAppData')
    if (h) { sessionStorage.setItem(INIT_KEY, h); return h }
    return sessionStorage.getItem(INIT_KEY) || window.Telegram?.WebApp?.initData || null
  } catch {
    return null
  }
}

// Unverified (only picks which stored link to use; the server checks the signature).
export function tgUserId(init = tgInitData()) {
  try {
    const id = JSON.parse(new URLSearchParams(init ?? '').get('user') ?? 'null')?.id
    return Number.isSafeInteger(id) && id > 0 ? String(id) : null
  } catch {
    return null
  }
}

// localStorage key holding the visitor id linked to this Telegram account.
export const tgLinkKey = id => `chessplus_tg_vid_${id}`
