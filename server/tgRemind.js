// Daily reminders from @MischessDailyBot: "today's board is live". On by
// default for everyone the bot may write to (opened the Mini App with
// "allow messages" ticked, or pressed /start), with the off switch in plain
// sight in the bot itself: a 🔕 button under every reminder, and /stop.
// One message a day at about the hour the player usually opens the game;
// none if they already played or opened it today; silently off after 7 idle
// days (back on when they return) or when the bot is blocked.
import { dayKey } from '../client/src/game/daily.js'
import { tx } from './tgText.js'

const DAY_MS = 86400_000
export const IDLE_MS = 7 * DAY_MS
const LAST_MINUTE = 23 * 60 + 45 // later than this could slip past midnight between ticks

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tg_reminders (
  tg_id      TEXT PRIMARY KEY,
  vid        TEXT,
  enabled    INTEGER NOT NULL,
  off_reason TEXT,               -- user | idle | blocked | nowrite
  minute     INTEGER NOT NULL,   -- UTC minute of the day to send at
  last_sent  TEXT,               -- day key of the last reminder (or skip)
  last_seen  INTEGER NOT NULL,   -- last app launch or /start
  intro_sent INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
)`

export const minuteOf = ms => Math.min(LAST_MINUTE, Math.floor((ms % DAY_MS) / 60_000))

// Move the send time 30% of the way toward a new launch time, the short way round the clock.
export function blendMinute(old, now) {
  let d = now - old
  if (d > 720) d -= 1440
  if (d < -720) d += 1440
  const m = (Math.round(old + d * 0.3) + 1440) % 1440
  return m <= LAST_MINUTE ? m : now < 720 ? 0 : LAST_MINUTE // drifting past midnight → wrap
}

export function createReminders(db, { now = () => Date.now() } = {}) {
  db.exec(SCHEMA)
  try { db.exec('ALTER TABLE tg_reminders ADD COLUMN lang TEXT') } catch { /* already there */ }
  const q = {
    get: db.prepare('SELECT * FROM tg_reminders WHERE tg_id = ?'),
    add: db.prepare(`INSERT INTO tg_reminders (tg_id, vid, enabled, off_reason, minute, last_seen, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`),
    seen: db.prepare('UPDATE tg_reminders SET vid = COALESCE(?, vid), minute = ?, last_seen = ? WHERE tg_id = ?'),
    set: db.prepare('UPDATE tg_reminders SET enabled = ?, off_reason = ? WHERE tg_id = ?'),
    lang: db.prepare('UPDATE tg_reminders SET lang = ? WHERE tg_id = ?'),
    sent: db.prepare('UPDATE tg_reminders SET last_sent = ?, intro_sent = 1 WHERE tg_id = ?'),
    skip: db.prepare('UPDATE tg_reminders SET last_sent = ? WHERE tg_id = ?'),
    due: db.prepare(`SELECT * FROM tg_reminders WHERE enabled = 1 AND (last_sent IS NULL OR last_sent < ?) AND minute <= ?
      ORDER BY minute LIMIT 500`),
  }
  const row = id => q.get.get(id) ?? null
  const set = (id, on, reason) => q.set.run(on ? 1 : 0, on ? null : reason, id)

  function touch(id, vid, t, wakeFrom) {
    const r = row(id)
    if (!r) return null
    const firstToday = dayKey(r.last_seen) !== dayKey(t)
    q.seen.run(vid ?? null, firstToday ? blendMinute(r.minute, minuteOf(t)) : r.minute, t, id)
    if (!r.enabled && wakeFrom.includes(r.off_reason)) set(id, true)
    return row(id)
  }

  return {
    row,
    // The Mini App opened. canWrite: Telegram says the bot may message them.
    seen(id, { vid = null, canWrite = false, lang = null } = {}) {
      const t = now()
      if (!row(id)) q.add.run(id, vid, canWrite ? 1 : 0, canWrite ? null : 'nowrite', minuteOf(t), t, t)
      else touch(id, vid, t, canWrite ? ['idle', 'nowrite'] : ['idle'])
      if (lang) q.lang.run(lang, id)
      return !!row(id).enabled
    },
    // /start in the bot: they talk to us, so we may write back.
    started(id, lang = null) {
      const t = now()
      if (!row(id)) q.add.run(id, null, 1, null, minuteOf(t), t, t)
      else touch(id, null, t, ['idle', 'blocked', 'nowrite'])
      if (lang) q.lang.run(lang, id)
      return !!row(id).enabled
    },
    // The player's own switch (🔕 button, /stop, /remind).
    set(id, on) {
      if (!row(id)) { const t = now(); q.add.run(id, null, on ? 1 : 0, on ? null : 'user', minuteOf(t), t, t) }
      else set(id, on, 'user')
      return on
    },
    off: (id, reason) => set(id, false, reason),
    due: t => q.due.all(dayKey(t), minuteOf(t)),
    sent: (id, day) => q.sent.run(day, id),
    skip: (id, day) => q.skip.run(day, id),
  }
}

// The reminder message (Bot API sendPhoto body: the day's board card).
export function reminderFor({ chatId, dayNo, streak = 0, intro = false, appUrl, photo, lang = 'en' }) {
  const t = tx(lang)
  const lines = [t.remindHead(dayNo), t.remindBody]
  if (streak > 0) lines.push(t.streak(streak))
  if (intro) lines.push('', t.remindIntro)
  return {
    chat_id: chatId,
    photo,
    caption: lines.join('\n'),
    parse_mode: 'HTML',
    reply_markup: remindKeyboard(true, appUrl, lang),
  }
}

export function remindKeyboard(on, appUrl, lang = 'en') {
  const t = tx(lang)
  return {
    inline_keyboard: [
      [{ text: t.play, web_app: { url: appUrl } }],
      [on ? { text: t.remindOffBtn, callback_data: 'rm:off' } : { text: t.remindOnBtn, callback_data: 'rm:on' }],
    ],
  }
}

// One pass of the sender: everyone whose time has come today.
// send(body) → Promise<HTTP status | undefined>.
export async function sendDue({ reminders, send, dayNo, streakOf = () => 0, playedToday = () => false, appUrl, photo, t = Date.now(), gapMs = 40, sleep }) {
  const today = dayKey(t)
  const startOfDay = t - (t % DAY_MS)
  const wait = sleep ?? (ms => new Promise(r => setTimeout(r, ms)))
  let n = 0
  for (const r of reminders.due(t)) {
    if (t - r.last_seen > IDLE_MS) { reminders.off(r.tg_id, 'idle'); continue }
    if (r.last_seen >= startOfDay || (r.vid && playedToday(r.vid, today))) { reminders.skip(r.tg_id, today); continue }
    reminders.sent(r.tg_id, today) // before sending: a crash mid-send never doubles a message
    const status = await send(reminderFor({ chatId: Number(r.tg_id), dayNo, streak: r.vid ? streakOf(r.vid, today) : 0, intro: !r.intro_sent, appUrl, photo: typeof photo === 'function' ? photo() : photo, lang: r.lang ?? 'en' }))
    if (status === 403 || status === 400) reminders.off(r.tg_id, 'blocked')
    else n++
    if (gapMs) await wait(gapMs) // Telegram allows ~30 messages a second
  }
  return n
}
