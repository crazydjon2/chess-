// @MischessDailyBot: answers /start (and anything else typed to it) with a
// welcome card — picture, today's challenge number and a button that opens
// the Mini App. Off unless TG_BOT_TOKEN is set (the token stays in the
// host's env, never in the repo). On boot it points Telegram's webhook at
// PUBLIC_URL/tg/hook; Telegram signs each call with a secret derived from
// the token, so nobody else can make the bot talk.
import { createHash } from 'crypto'

const SITE = (process.env.PUBLIC_URL || 'https://mischess.com').replace(/\/$/, '')
export const HOOK_PATH = '/tg/hook'
const APP_URL = `${SITE}/?portal=telegram`
const PHOTO_URL = `${SITE}/og-daily.png`
// Second row under the welcome card.
const SOCIAL = [
  ['YouTube', 'https://www.youtube.com/@playmischess'],
  ['TikTok', 'https://www.tiktok.com/@playmischess'],
  ['Instagram', 'https://www.instagram.com/playmischess'],
  ['Discord', 'https://discord.gg/95Pfz2uJFk'],
]
// "<day>_<8-char code>": a friend's result to beat (same as startapp links).
const CHALLENGE = /^(\d{1,5})_([\w-]{8})$/

export function tgEnabled(env = process.env) { return !!env.TG_BOT_TOKEN }
export function hookSecret(token) { return createHash('sha256').update(`mischess-hook:${token}`).digest('hex').slice(0, 48) }

// The card for one incoming message, or null when nothing should be sent.
export function welcomeFor(message, dayNo) {
  if (!message?.chat || message.chat.type !== 'private' || message.from?.is_bot) return null
  const text = typeof message.text === 'string' ? message.text.trim() : ''
  const payload = /^\/start(?:@\w+)?\s+(\S+)/.exec(text)?.[1] ?? ''
  const challenge = CHALLENGE.test(payload) ? payload : null
  const url = challenge ? `${APP_URL}&tgWebAppStartParam=${challenge}` : APP_URL
  const head = dayNo ? `<b>Mischess Daily #${dayNo}</b>` : '<b>Mischess Daily</b>'
  const caption = [
    head,
    '',
    'Chess, but the cards break the rules 🃏',
    'A new board drops every day, the same one for the whole world 🌍',
    '',
    '💰 Buy your army',
    '☄️ Drop a meteor, lay a freeze trap, shield your rook',
    '👑 Take the enemy king in 5 tries',
    '',
    challenge ? 'A friend sent you their score. Can you beat it? 👇' : "Today's board is waiting. Top the leaderboard 🏆👇",
  ].join('\n')
  return {
    chat_id: message.chat.id,
    photo: PHOTO_URL,
    caption,
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: challenge ? '⚔️ Beat their score' : "▶️ Play today's board", web_app: { url } }],
        SOCIAL.slice(0, 2).map(([text, url]) => ({ text, url })),
        SOCIAL.slice(2).map(([text, url]) => ({ text, url })),
      ],
    },
  }
}

export function createTgBot({ env = process.env, fetchFn = globalThis.fetch, dayNumber = () => null, now = () => Date.now() } = {}) {
  const token = env.TG_BOT_TOKEN
  if (!token) return null
  const secret = hookSecret(token)
  const api = (method, body) => fetchFn(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).then(async r => {
    if (r?.ok === false) console.error(`[tg] ${method}: HTTP ${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`)
    return r
  }).catch(e => console.error(`[tg] ${method}:`, e?.message ?? e))

  // One card per chat per 5 s: someone mashing keys gets one answer.
  const lastSent = new Map()
  return {
    secret,
    // Point Telegram at us and set the command menu. Safe to repeat on every boot.
    setup() {
      return Promise.all([
        api('setWebhook', { url: `${SITE}${HOOK_PATH}`, secret_token: secret, allowed_updates: ['message'] }),
        api('setMyCommands', { commands: [{ command: 'play', description: "Play today's board" }] }),
      ])
    },
    // Express handler body: (header secret, parsed update) → whether it was accepted.
    handle(headerSecret, update) {
      if (headerSecret !== secret) return false
      const card = welcomeFor(update?.message, dayNumber())
      if (!card) return true
      const t = now()
      if (t - (lastSent.get(card.chat_id) ?? -Infinity) < 5000) return true
      lastSent.set(card.chat_id, t)
      if (lastSent.size > 10000) lastSent.clear()
      api('sendPhoto', card)
      return true
    },
  }
}
