import { describe, it, expect } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { createReminders, sendDue, blendMinute, minuteOf, reminderFor, IDLE_MS } from './tgRemind.js'
import { createTgBot, hookSecret } from './tgBot.js'

const DAY = 86400_000
const T0 = Date.parse('2027-01-05T18:00:00Z') // 18:00 UTC
const at = (day, hh, mm = 0) => T0 + day * DAY + ((hh - 18) * 60 + mm) * 60_000

function setup() {
  let t = T0
  const r = createReminders(new DatabaseSync(':memory:'), { now: () => t })
  return { r, setNow: v => { t = v } }
}
async function run(r, t, extra = {}) {
  const sent = []
  const n = await sendDue({ reminders: r, dayNo: 37, appUrl: 'APP', t, gapMs: 0, send: async b => { sent.push(b); return extra.status ?? 200 }, ...extra })
  return { n, sent }
}

describe('telegram reminders', () => {
  it('is on by default only when Telegram lets the bot write', () => {
    const { r } = setup()
    expect(r.seen('1', { vid: 'aaaaaaaa', canWrite: true })).toBe(true)
    expect(r.seen('2', { vid: 'bbbbbbbb', canWrite: false })).toBe(false)
    expect(r.started('3')).toBe(true)
    // a later launch with write access turns the "no access" one on
    expect(r.seen('2', { canWrite: true })).toBe(true)
  })

  it('sends once a day at the usual hour, with the off switch and a one-time intro', async () => {
    const { r } = setup()
    r.seen('1', { vid: 'aaaaaaaa', canWrite: true }) // opens at 18:00 → reminded around 18:00
    expect((await run(r, at(0, 20))).n).toBe(0) // seen today: nothing
    expect((await run(r, at(1, 17, 50))).n).toBe(0) // not yet
    const a = await run(r, at(1, 18, 5), { streakOf: () => 3 })
    expect(a.n).toBe(1)
    expect(a.sent[0].chat_id).toBe(1)
    expect(a.sent[0].caption).toContain('Daily #37')
    expect(a.sent[0].caption).toContain('Streak: 3')
    expect(a.sent[0].caption).toContain('Tap 🔕')
    expect(a.sent[0].reply_markup.inline_keyboard[1][0].callback_data).toBe('rm:off')
    expect((await run(r, at(1, 18, 10))).n).toBe(0) // once a day
    const b = await run(r, at(2, 18, 5))
    expect(b.n).toBe(1)
    expect(b.sent[0].caption).not.toContain('Tap 🔕') // the intro only once
    expect(b.sent[0].caption).not.toContain('Streak')
  })

  it('skips a day the player already played', async () => {
    const { r } = setup()
    r.seen('1', { vid: 'aaaaaaaa', canWrite: true })
    expect((await run(r, at(1, 18, 5), { playedToday: () => true })).n).toBe(0)
    expect((await run(r, at(1, 19), { playedToday: () => false })).n).toBe(0) // the day is done
  })

  it('goes quiet after 7 idle days and wakes when they come back', async () => {
    const { r, setNow } = setup()
    r.seen('1', { vid: 'aaaaaaaa', canWrite: true })
    await run(r, T0 + IDLE_MS + DAY)
    expect(r.row('1').enabled).toBe(0)
    expect(r.row('1').off_reason).toBe('idle')
    setNow(T0 + IDLE_MS + 2 * DAY)
    expect(r.seen('1', {})).toBe(true)
  })

  it('stops for good when the player turns it off or blocks the bot', async () => {
    const { r } = setup()
    r.seen('1', { canWrite: true })
    r.set('1', false)
    expect(r.seen('1', { canWrite: true })).toBe(false) // their choice sticks
    r.seen('2', { canWrite: true })
    await run(r, at(1, 18, 5), { status: 403 })
    expect(r.row('2').off_reason).toBe('blocked')
    expect(r.started('2')).toBe(true) // /start again → back on
  })

  it('blends the send time toward new launch times, the short way round', () => {
    expect(blendMinute(600, 700)).toBe(630)
    expect(blendMinute(1380, 10)).toBe(1401) // 23:00 → 00:10 drifts the short way
    expect(blendMinute(1420, 10)).toBe(0) // and wraps past midnight
    expect(minuteOf(Date.parse('2027-01-05T23:59:00Z'))).toBe(23 * 60 + 45)
  })

  it('builds the message: the day card with the play button', () => {
    const m = reminderFor({ chatId: 5, dayNo: 9, appUrl: 'APP', photo: 'PIC' })
    expect(m.photo).toBe('PIC')
    expect(m.reply_markup.inline_keyboard[0][0].web_app.url).toBe('APP')
  })
})

describe('telegram bot day photo', () => {
  it('fetches the day card by URL once, then reuses its file_id', async () => {
    const photos = []
    const r = createReminders(new DatabaseSync(':memory:'), { now: () => T0 })
    r.started('1'); r.started('2'); r.started('3')
    const b = createTgBot({
      env: { TG_BOT_TOKEN: 'x' }, reminders: r, dayNumber: () => 37, now: () => at(1, 18, 5),
      fetchFn: async (url, o) => {
        photos.push(JSON.parse(o.body).photo)
        const body = { ok: true, result: { photo: [{ file_id: 'small' }, { file_id: 'FILE37' }] } }
        return { ok: true, status: 200, json: async () => body, clone() { return this } }
      },
    })
    await b.remindTick()
    expect(photos).toEqual(['https://mischess.com/og/day/37.png', 'FILE37', 'FILE37'])
  })
})

describe('telegram bot reminder switch', () => {
  function bot() {
    const calls = []
    const r = createReminders(new DatabaseSync(':memory:'))
    const b = createTgBot({
      env: { TG_BOT_TOKEN: 'x' }, reminders: r, dayNumber: () => 37,
      fetchFn: async (url, o) => { calls.push([url.split('/').pop(), JSON.parse(o.body)]); return { ok: true, status: 200 } },
    })
    return { b, r, calls }
  }
  const msg = text => ({ message: { chat: { id: 7, type: 'private' }, from: { id: 7 }, text } })

  it('/start turns reminders on, /stop and /remind flip them', () => {
    const { b, r, calls } = bot()
    b.handle(hookSecret('x'), msg('/start'))
    expect(r.row('7').enabled).toBe(1)
    b.handle(hookSecret('x'), msg('/stop'))
    expect(r.row('7').enabled).toBe(0)
    expect(calls.at(-1)[1].text).toContain('Reminders off')
    b.handle(hookSecret('x'), msg('/remind'))
    expect(r.row('7').enabled).toBe(1)
  })

  it('the 🔕 button under a reminder turns them off and swaps itself', () => {
    const { b, r, calls } = bot()
    r.started('7')
    b.handle(hookSecret('x'), { callback_query: { id: 'q', data: 'rm:off', from: { id: 7 }, message: { chat: { id: 7 }, message_id: 3 } } })
    expect(r.row('7').enabled).toBe(0)
    expect(calls.map(c => c[0])).toEqual(['answerCallbackQuery', 'editMessageReplyMarkup'])
    expect(calls[1][1].reply_markup.inline_keyboard[1][0].callback_data).toBe('rm:on')
  })
})
