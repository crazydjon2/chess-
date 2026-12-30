// Channels and groups that get the daily board from @MischessDailyBot: an
// admin adds the bot (the /channel links pick the chat and grant "post
// messages"), the bot posts today's board right away, then once a day at the
// chosen hour, with a Play button tagged with the channel (startapp=ch_<slug>)
// so analytics can tell which channel brought whom. Removing the bot, taking
// its posting right, or "Stop" in the settings ends it.
import { dayKey } from '../client/src/game/daily.js'
import { tx, POST_HOURS } from './tgText.js'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tg_channels (
  chat_id     TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,       -- channel | group | supergroup
  title       TEXT,
  handle      TEXT,                -- public @username, if any
  lang        TEXT NOT NULL,       -- en | ru: language of the posts
  hour        INTEGER NOT NULL,    -- UTC hour of the daily post
  last_posted TEXT,                -- day key
  added_by    TEXT,                -- Telegram id of the admin who added the bot
  active      INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
)`

export const defaultHour = lang => (lang === 'ru' ? 6 : 12) // 09:00 МСК / midday Europe, morning US East

export function slugOf(chatId, handle) {
  const h = (handle ?? '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 40)
  return h || `c${Math.abs(Number(chatId)).toString(36)}`
}

export function createChannels(db, { now = () => Date.now() } = {}) {
  db.exec(SCHEMA)
  const q = {
    get: db.prepare('SELECT * FROM tg_channels WHERE chat_id = ?'),
    add: db.prepare(`INSERT INTO tg_channels (chat_id, kind, title, handle, lang, hour, added_by, active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`),
    rejoin: db.prepare('UPDATE tg_channels SET kind = ?, title = ?, handle = ?, added_by = COALESCE(?, added_by), active = 1 WHERE chat_id = ?'),
    active: db.prepare('UPDATE tg_channels SET active = ? WHERE chat_id = ?'),
    hour: db.prepare('UPDATE tg_channels SET hour = ? WHERE chat_id = ?'),
    lang: db.prepare('UPDATE tg_channels SET lang = ? WHERE chat_id = ?'),
    posted: db.prepare('UPDATE tg_channels SET last_posted = ? WHERE chat_id = ?'),
    due: db.prepare(`SELECT * FROM tg_channels WHERE active = 1 AND (last_posted IS NULL OR last_posted < ?) AND hour <= ?
      ORDER BY hour LIMIT 500`),
  }
  const get = id => q.get.get(String(id)) ?? null
  return {
    get,
    // The bot may post here now. → { row, fresh } (fresh: it wasn't active before)
    join({ chatId, kind, title = null, handle = null, lang = 'en', addedBy = null }) {
      const id = String(chatId), before = get(id)
      if (!before) q.add.run(id, kind, title, handle, lang, defaultHour(lang), addedBy, now())
      else q.rejoin.run(kind, title, handle, addedBy, id)
      return { row: get(id), fresh: !before?.active }
    },
    leave: id => q.active.run(0, String(id)),
    setActive: (id, on) => q.active.run(on ? 1 : 0, String(id)),
    setHour: (id, h) => { if (POST_HOURS.includes(h)) q.hour.run(h, String(id)) },
    setLang: (id, l) => { if (l === 'en' || l === 'ru') q.lang.run(l, String(id)) },
    posted: (id, day) => q.posted.run(day, String(id)),
    due: t => q.due.all(dayKey(t), new Date(t).getUTCHours()),
  }
}

// The daily post (sendPhoto body; the sender fills in the photo).
export function channelPost({ row, dayNo, appLink }) {
  const t = tx(row.lang)
  return {
    chat_id: Number(row.chat_id),
    caption: t.post(dayNo),
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: [[{ text: t.playShort, url: `${appLink}?startapp=ch_${slugOf(row.chat_id, row.handle)}` }]] },
  }
}

// The admin's settings message (private chat): status, hours, language, stop.
export function channelSettings(row, uiLang, { first = false } = {}) {
  const t = tx(uiLang), id = row.chat_id
  const title = row.title || row.handle || id
  const lines = [row.active ? t.channelOn(title, t.hour(row.hour)) : t.channelOff(title)]
  if (first) lines.push(t.channelFirst)
  lines.push('', t.channelPick)
  return {
    text: lines.join('\n'),
    reply_markup: {
      inline_keyboard: [
        POST_HOURS.map(h => ({ text: (h === row.hour ? '• ' : '') + t.hour(h), callback_data: `cs:${id}:h:${h}` })),
        [['en', 'English'], ['ru', 'Русский']].map(([l, name]) => ({ text: (l === row.lang ? '• ' : '') + name, callback_data: `cs:${id}:l:${l}` })),
        [row.active ? { text: t.stopBtn, callback_data: `cs:${id}:off` } : { text: t.resumeBtn, callback_data: `cs:${id}:on` }],
      ],
    },
  }
}

// The /channel answer: what it does + the two "add me" links.
export function channelPitch(uiLang, botName) {
  const t = tx(uiLang)
  return {
    text: t.channelPitch,
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [{ text: t.addChannel, url: `https://t.me/${botName}?startchannel&admin=post_messages` }],
        [{ text: t.addGroup, url: `https://t.me/${botName}?startgroup&admin=post_messages` }],
      ],
    },
  }
}
