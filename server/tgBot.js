// @MischessDailyBot: answers /start (and anything else typed to it) with a
// welcome card — picture, today's challenge number and a button that opens
// the Mini App. Off unless TG_BOT_TOKEN is set (the token stays in the
// host's env, never in the repo). On boot it points Telegram's webhook at
// PUBLIC_URL/tg/hook; Telegram signs each call with a secret derived from
// the token, so nobody else can make the bot talk.
import { createHash } from 'crypto'
import { sendDue, remindKeyboard } from './tgRemind.js'

const SITE = (process.env.PUBLIC_URL || 'https://mischess.com').replace(/\/$/, '')
export const HOOK_PATH = '/tg/hook'
export const APP_URL = `${SITE}/?portal=telegram`
// The Mini App's t.me link (opens it from any chat, group or channel).
export const APP_LINK = 'https://t.me/MischessDailyBot/daily'
const PHOTO_URL = `${SITE}/og-daily.png`
// The day's board card (index.js /og/day/:n.png); og-daily.png without a day.
export const dayPhotoUrl = dayNo => (dayNo ? `${SITE}/og/day/${dayNo}.png` : PHOTO_URL)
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
    photo: dayPhotoUrl(dayNo),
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

// The inline photo result behind a Mini App share (savePreparedInlineMessage).
// With a result (code): its "beat my score" card; without: the day's board.
// ?v= changes with the score, so Telegram never shows a stale cached card.
export function shareResult({ number, code = null, ch = null, text = '', now = Date.now() }) {
  const photo = code
    ? `${SITE}/og/c/${number}/${code}.jpg?v=${ch?.best ?? 'x'}${ch?.log ? `-${ch.log}` : ''}`
    : `${SITE}/og/day/${number}.jpg`
  return {
    type: 'photo',
    id: `s${number}_${code ?? 'day'}_${now.toString(36)}`.slice(0, 64),
    photo_url: photo,
    thumbnail_url: photo,
    photo_width: 1200,
    photo_height: 630,
    caption: text.replace(/\s+$/, '').slice(0, 1000),
    reply_markup: {
      inline_keyboard: [[code
        ? { text: '⚔️ Beat my score', url: `${APP_LINK}?startapp=${number}_${code}` }
        : { text: "▶️ Play today's board", url: APP_LINK }]],
    },
  }
}

const INVITE = dayNo => `Mischess Daily #${dayNo} 🃏\nA new chess board every day, the same for everyone. Buy your army, break the rules with cards, take the king in 5 tries.`

// /stop and /remind: the reminder switch as text commands.
const COMMAND = /^\/(stop|remind)(?:@\w+)?\s*$/

export function createTgBot({ env = process.env, fetchFn = globalThis.fetch, dayNumber = () => null, now = () => Date.now(), reminders = null, streakOf, playedToday } = {}) {
  const token = env.TG_BOT_TOKEN
  if (!token) return null
  const secret = hookSecret(token)
  const api = (method, body) => fetchFn(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).then(async r => {
    if (r?.ok === false && r.status !== 403) console.error(`[tg] ${method}: HTTP ${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`)
    return r
  }).catch(e => console.error(`[tg] ${method}:`, e?.message ?? e))

  // Telegram fetches the day's card from our URL once; after that every
  // message reuses its file_id, so the server draws/serves it once a day.
  let photoId = null // { dayNo, id }
  const photoFor = dayNo => (photoId?.dayNo === dayNo ? photoId.id : dayPhotoUrl(dayNo))
  async function sendPhoto(body, dayNo) {
    const r = await api('sendPhoto', { ...body, photo: photoFor(dayNo) })
    if (r?.ok && photoId?.dayNo !== dayNo && typeof r.json === 'function') {
      try {
        const id = (await r.clone().json())?.result?.photo?.at(-1)?.file_id
        if (id) photoId = { dayNo, id }
      } catch { /* keep using the URL */ }
    }
    return r
  }

  // Reminder switch pressed under a reminder: flip it and swap the button.
  function onCallback(cb) {
    const m = /^rm:(on|off)$/.exec(cb?.data ?? '')
    if (!m || !reminders || !cb.from?.id) return
    const on = reminders.set(String(cb.from.id), m[1] === 'on')
    api('answerCallbackQuery', { callback_query_id: cb.id, text: on ? '🔔 Reminders on' : '🔕 Reminders off. No more messages.' })
    if (cb.message?.chat?.id) api('editMessageReplyMarkup', { chat_id: cb.message.chat.id, message_id: cb.message.message_id, reply_markup: remindKeyboard(on, APP_URL) })
  }
  // "@MischessDailyBot" typed in any chat (inline mode, /setinline in
  // BotFather): one result, today's board with a play button.
  function onInline(q) {
    const dayNo = dayNumber()
    if (!q?.id || !dayNo) return
    api('answerInlineQuery', {
      inline_query_id: q.id,
      cache_time: 600,
      results: [shareResult({ number: dayNo, text: INVITE(dayNo), now: Math.floor(now() / 600_000) })],
    })
  }
  function onCommand(message, cmd) {
    if (!reminders) return false
    const on = reminders.set(String(message.from.id), cmd === 'remind')
    api('sendMessage', {
      chat_id: message.chat.id,
      text: on ? '🔔 Reminders on: one message a day when a new board drops. /stop turns them off.' : '🔕 Reminders off. Send /remind to turn them back on.',
    })
    return true
  }

  // One card per chat per 5 s: someone mashing keys gets one answer.
  const lastSent = new Map()
  return {
    secret,
    // Point Telegram at us and set the command menu. Safe to repeat on every boot.
    setup() {
      return Promise.all([
        api('setWebhook', { url: `${SITE}${HOOK_PATH}`, secret_token: secret, allowed_updates: ['message', 'callback_query', 'inline_query'] }),
        api('setMyCommands', { commands: [
          { command: 'play', description: "Play today's board" },
          { command: 'stop', description: 'Turn off daily reminders' },
          { command: 'remind', description: 'Turn daily reminders back on' },
        ] }),
      ])
    },
    // Express handler body: (header secret, parsed update) → whether it was accepted.
    handle(headerSecret, update) {
      if (headerSecret !== secret) return false
      if (update?.callback_query) { onCallback(update.callback_query); return true }
      if (update?.inline_query) { onInline(update.inline_query); return true }
      const msg = update?.message
      if (msg?.chat?.type === 'private' && msg.from?.id && !msg.from.is_bot && typeof msg.text === 'string') {
        const cmd = COMMAND.exec(msg.text.trim())?.[1]
        if (cmd && onCommand(msg, cmd)) return true
        if (/^\/start\b/.test(msg.text.trim())) reminders?.started(String(msg.from.id))
      }
      const card = welcomeFor(msg, dayNumber())
      if (!card) return true
      const t = now()
      if (t - (lastSent.get(card.chat_id) ?? -Infinity) < 5000) return true
      lastSent.set(card.chat_id, t)
      if (lastSent.size > 10000) lastSent.clear()
      sendPhoto(card, dayNumber())
      return true
    },
    // A share card the player sends with Telegram's own share sheet
    // (WebApp.shareMessage): the result as a photo + a button back into the
    // app. → prepared message id, or null.
    async prepareShare(userId, result) {
      const r = await api('savePreparedInlineMessage', {
        user_id: Number(userId), result,
        allow_user_chats: true, allow_group_chats: true, allow_channel_chats: true, allow_bot_chats: false,
      })
      if (!r?.ok || typeof r.json !== 'function') return null
      try { return (await r.json())?.result?.id ?? null } catch { return null }
    },
    // Send today's due reminders (called every few minutes).
    remindTick() {
      if (!reminders) return Promise.resolve(0)
      const dayNo = dayNumber()
      if (!dayNo) return Promise.resolve(0)
      return sendDue({
        reminders, dayNo, streakOf, playedToday, appUrl: APP_URL, t: now(),
        send: body => sendPhoto(body, dayNo).then(r => r?.status),
      })
    },
  }
}
