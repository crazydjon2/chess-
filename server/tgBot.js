// @MischessDailyBot: answers /start (and anything else typed to it) with a
// welcome card — picture, today's challenge number and a button that opens
// the Mini App — plus daily reminders (tgRemind.js), daily posts in channels
// and groups that add it (tgChannels.js), inline mode and share cards.
// English or Russian by the user's Telegram language (tgText.js).
// Off unless TG_BOT_TOKEN is set (the token stays in the host's env, never in
// the repo). On boot it points Telegram's webhook at PUBLIC_URL/tg/hook;
// Telegram signs each call with a secret derived from the token, so nobody
// else can make the bot talk.
import { createHash } from 'crypto'
import { sendDue, remindKeyboard } from './tgRemind.js'
import { channelPost, channelSettings, channelPitch } from './tgChannels.js'
import { tx, langOf } from './tgText.js'
import { dayKey } from '../client/src/game/daily.js'

const SITE = (process.env.PUBLIC_URL || 'https://mischess.com').replace(/\/$/, '')
export const HOOK_PATH = '/tg/hook'
export const BOT_NAME = 'MischessDailyBot'
export const APP_URL = `${SITE}/?portal=telegram`
// The Mini App's t.me link (opens it from any chat, group or channel).
export const APP_LINK = `https://t.me/${BOT_NAME}/daily`
const PHOTO_URL = `${SITE}/og-daily.png`
// The day's board card (index.js /og/day/:n.png); og-daily.png without a day.
export const dayPhotoUrl = dayNo => (dayNo ? `${SITE}/og/day/${dayNo}.png` : PHOTO_URL)
// Second and third rows under the welcome card.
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
  const t = tx(langOf(message.from?.language_code))
  const text = typeof message.text === 'string' ? message.text.trim() : ''
  const payload = /^\/start(?:@\w+)?\s+(\S+)/.exec(text)?.[1] ?? ''
  const challenge = CHALLENGE.test(payload) ? payload : null
  const url = challenge ? `${APP_URL}&tgWebAppStartParam=${challenge}` : APP_URL
  const head = dayNo ? `<b>Mischess Daily #${dayNo}</b>` : '<b>Mischess Daily</b>'
  return {
    chat_id: message.chat.id,
    photo: dayPhotoUrl(dayNo),
    caption: t.welcome(head, !!challenge).join('\n'),
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: challenge ? t.beatTheirs : t.play, web_app: { url } }],
        SOCIAL.slice(0, 2).map(([text, url]) => ({ text, url })),
        SOCIAL.slice(2).map(([text, url]) => ({ text, url })),
      ],
    },
  }
}

// The inline photo result behind a Mini App share (savePreparedInlineMessage)
// or an inline query. With a result (code): its "beat my score" card;
// without: the day's board. ?v= changes with the score, so Telegram never
// shows a stale cached card. tag: startapp for the play button (analytics).
export function shareResult({ number, code = null, ch = null, text = '', lang = 'en', tag = 'sh', now = Date.now() }) {
  const t = tx(lang)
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
        ? { text: t.beatMine, url: `${APP_LINK}?startapp=${number}_${code}` }
        : { text: t.play, url: `${APP_LINK}?startapp=${tag}` }]],
    },
  }
}

// Text commands in the private chat.
const COMMAND = /^\/(stop|remind|channel)(?:@\w+)?\s*$/
const START_CHANNEL = /^\/start(?:@\w+)?\s+channel\s*$/

export function createTgBot({ env = process.env, fetchFn = globalThis.fetch, dayNumber = () => null, now = () => Date.now(), reminders = null, channels = null, streakOf, playedToday } = {}) {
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

  // Today's board into one channel/group; off for good if we may not post there.
  async function postTo(row) {
    const dayNo = dayNumber()
    if (!dayNo || !row?.active) return false
    const today = dayKey(now())
    if (row.last_posted === today) return false
    channels.posted(row.chat_id, today) // before sending: never twice
    const r = await sendPhoto(channelPost({ row, dayNo, appLink: APP_LINK }), dayNo)
    if (r?.status === 403 || r?.status === 400) { channels.leave(row.chat_id); return false }
    return !!r?.ok
  }

  // The bot was added to / removed from a channel or group (my_chat_member).
  async function onMember(u) {
    const chat = u?.chat, m = u?.new_chat_member
    if (!channels || !chat || chat.type === 'private' || !m) return
    const id = String(chat.id)
    const canPost = chat.type === 'channel'
      ? m.status === 'administrator' && m.can_post_messages !== false
      : ['member', 'administrator'].includes(m.status)
    if (!canPost) { channels.leave(id); return }
    const adminLang = langOf(u.from?.language_code)
    const { row, fresh } = channels.join({
      chatId: id, kind: chat.type, title: chat.title ?? null, handle: chat.username ?? null,
      lang: channels.get(id)?.lang ?? adminLang, addedBy: u.from?.id ? String(u.from.id) : null,
    })
    if (!fresh) return // a rights change while already on: nothing to announce
    await postTo(row)
    if (u.from?.id && !u.from.is_bot) api('sendMessage', { chat_id: u.from.id, ...channelSettings(channels.get(id), adminLang, { first: true }) })
  }

  // Buttons: 🔕/🔔 under a reminder, a channel's settings.
  function onCallback(cb) {
    const data = cb?.data ?? '', from = cb?.from
    if (!from?.id) return
    const lang = langOf(from.language_code), t = tx(lang)
    const rm = /^rm:(on|off)$/.exec(data)
    if (rm && reminders) {
      const on = reminders.set(String(from.id), rm[1] === 'on')
      api('answerCallbackQuery', { callback_query_id: cb.id, text: on ? t.remindOnToast : t.remindOffToast })
      if (cb.message?.chat?.id) api('editMessageReplyMarkup', { chat_id: cb.message.chat.id, message_id: cb.message.message_id, reply_markup: remindKeyboard(on, APP_URL, lang) })
      return
    }
    const cs = /^cs:(-?\d+):(h|l|on|off)(?::(\w+))?$/.exec(data)
    if (cs && channels) {
      const row = channels.get(cs[1])
      if (!row || row.added_by !== String(from.id)) { api('answerCallbackQuery', { callback_query_id: cb.id, text: t.notYours, show_alert: true }); return }
      if (cs[2] === 'h') channels.setHour(row.chat_id, Number(cs[3]))
      else if (cs[2] === 'l') channels.setLang(row.chat_id, cs[3])
      else channels.setActive(row.chat_id, cs[2] === 'on')
      api('answerCallbackQuery', { callback_query_id: cb.id, text: t.saved })
      if (cb.message?.chat?.id) api('editMessageText', { chat_id: cb.message.chat.id, message_id: cb.message.message_id, ...channelSettings(channels.get(row.chat_id), lang) })
    }
  }

  // "@MischessDailyBot" typed in any chat (inline mode): today's board.
  function onInline(q) {
    const dayNo = dayNumber()
    if (!q?.id || !dayNo) return
    const lang = langOf(q.from?.language_code)
    api('answerInlineQuery', {
      inline_query_id: q.id,
      cache_time: 600,
      is_personal: true, // the caption follows the sender's language
      results: [shareResult({ number: dayNo, text: tx(lang).invite(dayNo), lang, tag: 'in', now: Math.floor(now() / 600_000) })],
    })
  }

  function onCommand(message, cmd) {
    const lang = langOf(message.from?.language_code), t = tx(lang)
    if (cmd === 'channel') {
      api('sendMessage', { chat_id: message.chat.id, ...channelPitch(lang, BOT_NAME) })
      return true
    }
    if (!reminders) return false
    const on = reminders.set(String(message.from.id), cmd === 'remind')
    api('sendMessage', { chat_id: message.chat.id, text: on ? t.remindOnCmd : t.remindOffCmd })
    return true
  }

  // One card per chat per 5 s: someone mashing keys gets one answer.
  const lastSent = new Map()
  const commands = lang => tx(lang).commands.map(([command, description]) => ({ command, description }))
  return {
    secret,
    // Point Telegram at us and set the command menu. Safe to repeat on every boot.
    setup() {
      return Promise.all([
        api('setWebhook', { url: `${SITE}${HOOK_PATH}`, secret_token: secret, allowed_updates: ['message', 'callback_query', 'inline_query', 'my_chat_member'] }),
        api('setMyCommands', { commands: commands('en') }),
        api('setMyCommands', { commands: commands('ru'), language_code: 'ru' }),
      ])
    },
    // Express handler body: (header secret, parsed update) → whether it was accepted.
    handle(headerSecret, update) {
      if (headerSecret !== secret) return false
      if (update?.callback_query) { onCallback(update.callback_query); return true }
      if (update?.inline_query) { onInline(update.inline_query); return true }
      if (update?.my_chat_member) { onMember(update.my_chat_member); return true }
      const msg = update?.message
      if (msg?.chat?.type === 'private' && msg.from?.id && !msg.from.is_bot && typeof msg.text === 'string') {
        const text = msg.text.trim()
        const cmd = START_CHANNEL.test(text) ? 'channel' : COMMAND.exec(text)?.[1]
        if (cmd && onCommand(msg, cmd)) return true
        if (/^\/start\b/.test(text)) reminders?.started(String(msg.from.id), langOf(msg.from.language_code))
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
    // Every few minutes: today's due reminders, then due channel posts.
    async tick() {
      const dayNo = dayNumber()
      if (!dayNo) return 0
      let n = 0
      if (reminders) {
        n += await sendDue({
          reminders, dayNo, streakOf, playedToday, appUrl: APP_URL, t: now(),
          send: body => sendPhoto(body, dayNo).then(r => r?.status),
        })
      }
      if (channels) {
        for (const row of channels.due(now())) {
          if (await postTo(row)) n++
          await new Promise(r => setTimeout(r, 40))
        }
      }
      return n
    },
  }
}
