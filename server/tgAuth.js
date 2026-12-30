// One player per Telegram account inside the Mini App: phone and desktop
// Telegram share attempts, best and streak. The client sends Telegram's
// signed initData plus its current visitor id; the first device to link
// keeps its id (so its history stays), every later device adopts it.
// initData is checked against the bot token (Telegram's HMAC scheme), so a
// client can't claim someone else's Telegram id.
import { createHmac, timingSafeEqual } from 'crypto'

const MAX_AGE_S = 30 * 86400

// initData query string → Telegram user id (string), or null if forged/stale.
export function verifyInitData(init, token, nowMs = Date.now()) {
  return verifyInitUser(init, token, nowMs)?.id ?? null
}

// Same check → { id, canWrite } (canWrite: the bot may message them).
export function verifyInitUser(init, token, nowMs = Date.now()) {
  if (typeof init !== 'string' || !init || init.length > 4096 || !token) return null
  let params
  try { params = new URLSearchParams(init) } catch { return null }
  const hash = params.get('hash')
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) return null
  params.delete('hash')
  const check = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n')
  const secret = createHmac('sha256', 'WebAppData').update(token).digest()
  const want = createHmac('sha256', secret).update(check).digest()
  if (!timingSafeEqual(want, Buffer.from(hash, 'hex'))) return null
  const authDate = Number(params.get('auth_date'))
  if (!Number.isFinite(authDate) || nowMs / 1000 - authDate > MAX_AGE_S) return null
  try {
    const user = JSON.parse(params.get('user') ?? 'null')
    const id = user?.id
    return Number.isSafeInteger(id) && id > 0 ? { id: String(id), canWrite: user.allows_write_to_pm === true, lang: typeof user.language_code === 'string' ? user.language_code : null } : null
  } catch { return null }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tg_links (
  tg_id      TEXT PRIMARY KEY,
  vid        TEXT NOT NULL,
  created_at INTEGER NOT NULL
)`

export function createTgLinks(db, { now = () => Date.now() } = {}) {
  db.exec(SCHEMA)
  const get = db.prepare('SELECT vid FROM tg_links WHERE tg_id = ?')
  const add = db.prepare('INSERT OR IGNORE INTO tg_links (tg_id, vid, created_at) VALUES (?, ?, ?)')
  return {
    // The vid this Telegram account plays under (first come keeps theirs).
    link(tgId, vid) {
      add.run(tgId, vid, now())
      return get.get(tgId).vid
    },
  }
}
