// Telegram Mini App: t.me/MischessDailyBot/daily opens mischess.com/?portal=telegram
// inside Telegram. Portal mode (portal.js) already drops links to the site;
// here the app goes full height, stops the swipe-down-to-close gesture (it
// fights board drags), takes the game's colors, and shares results into a
// Telegram chat with a link that opens the app again on the same day
// (?startapp=<day>_<code> → "beat my score", see dailyApi.js).
import { PORTAL } from './portal'
import { tgInitData, tgUserId, tgLinkKey } from './tgIdentity'

export const TG_APP_URL = 'https://t.me/MischessDailyBot/daily'
export const IN_TELEGRAM = PORTAL === 'telegram'

const SDK_URL = 'https://telegram.org/js/telegram-web-app.js'

export const webApp = () => (typeof window !== 'undefined' ? window.Telegram?.WebApp : undefined)

// The launch parameter of a t.me/...?startapp=<value> link. Telegram puts it
// in the page's query string, so it is there before the SDK loads.
export function startParam() {
  try {
    return new URLSearchParams(location.search).get('tgWebAppStartParam') || webApp()?.initDataUnsafe?.start_param || null
  } catch {
    return null
  }
}

// A link back into the app; with a result, it carries "<day>_<code>".
export function appLink(number, code) {
  return code ? `${TG_APP_URL}?startapp=${number}_${code}` : TG_APP_URL
}

// Opens Telegram's "share to chat" sheet. False when not inside Telegram.
export function shareToChat(text, url) {
  const wa = webApp()
  if (!IN_TELEGRAM || !wa?.openTelegramLink) return false
  wa.openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`)
  return true
}

function setup(wa) {
  try {
    wa.ready()
    wa.expand()
    wa.disableVerticalSwipes?.()
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--c-bg').trim()
    if (/^#[0-9a-f]{6}$/i.test(bg)) {
      wa.setHeaderColor?.(bg)
      wa.setBackgroundColor?.(bg)
    }
  } catch { /* an old Telegram client: the game still runs */ }
}

// analytics/serverUrl touch window at import: loaded lazily (node tests import this file)
const deps = () => Promise.all([import('./analytics'), import('./net/serverUrl')])
const post = async (path, body) => {
  const [, { API_BASE }] = await deps()
  return fetch(`${API_BASE}${path}`, { method: 'POST', body: JSON.stringify(body) })
}

// First launch on this device: ask the server which visitor id this
// Telegram account plays under (server/tgAuth.js); another device's → switch.
// True when the page is reloading into the other id.
async function linkIdentity() {
  const init = tgInitData(), id = tgUserId(init)
  if (!id || localStorage.getItem(tgLinkKey(id))) return false
  try {
    const [{ visitorId }] = await deps()
    const r = await post('/api/tg/vid', { init, vid: visitorId })
    if (!r.ok) return false
    const { vid } = await r.json()
    if (typeof vid !== 'string' || !/^[a-z0-9]{8,32}$/.test(vid)) return false
    localStorage.setItem(tgLinkKey(id), vid)
    if (vid !== visitorId) { location.reload(); return true }
  } catch { /* offline or storage blocked: try again next launch */ }
  return false
}

// Daily reminders from the bot (server/tgRemind.js): null until the server
// answers, then on/off. On by default when Telegram lets the bot write.
let remind = null
const remindSubs = new Set()
const setRemind = v => { remind = v; remindSubs.forEach(f => f()) }
export const getRemind = () => remind
export const subscribeRemind = f => { remindSubs.add(f); return () => remindSubs.delete(f) }

async function hello() {
  const init = tgInitData()
  if (!tgUserId(init)) return
  try {
    const [{ visitorId }] = await deps()
    const r = await post('/api/tg/hello', { init, vid: visitorId })
    if (r.ok) setRemind((await r.json()).remind === true)
  } catch { /* no bell this time */ }
}

// Turning on first asks Telegram for permission to write (no popup if already given).
const askWrite = () => new Promise(res => {
  const wa = webApp()
  if (!wa?.requestWriteAccess) return res(true)
  try { wa.requestWriteAccess(ok => res(!!ok)) } catch { res(true) }
})

export async function toggleRemind() {
  if (remind == null) return
  const on = !remind
  if (on && !(await askWrite())) return
  setRemind(on)
  try {
    const r = await post('/api/tg/remind', { init: tgInitData(), on })
    if (r.ok) setRemind((await r.json()).remind === true)
    else setRemind(!on)
  } catch { setRemind(!on) }
}

export function initTelegram() {
  if (!IN_TELEGRAM) return
  linkIdentity().then(reloading => { if (!reloading) hello() })
  if (webApp()) { setup(webApp()); return }
  const s = document.createElement('script')
  s.src = SDK_URL
  s.async = true
  s.onload = () => { if (webApp()) setup(webApp()) }
  document.head.appendChild(s)
}
