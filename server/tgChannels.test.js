import { describe, it, expect } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { createChannels, slugOf, channelPost } from './tgChannels.js'
import { createTgBot, hookSecret, welcomeFor } from './tgBot.js'
import { createReminders, reminderFor } from './tgRemind.js'

const T0 = Date.parse('2027-01-05T05:00:00Z')

function setup() {
  let t = T0
  const calls = []
  const channels = createChannels(new DatabaseSync(':memory:'), { now: () => t })
  const bot = createTgBot({
    env: { TG_BOT_TOKEN: 'x' }, channels, dayNumber: () => 37, now: () => t,
    fetchFn: async (url, o) => { calls.push([url.split('/').pop(), JSON.parse(o.body)]); return { ok: true, status: 200 } },
  })
  const hook = u => bot.handle(hookSecret('x'), u)
  const flush = () => new Promise(r => setTimeout(r, 0))
  return { channels, bot, calls, hook, flush, setNow: v => { t = v } }
}
const member = (status, extra = {}, from = { id: 9, language_code: 'ru' }) => ({
  my_chat_member: { chat: { id: -1001234, type: 'channel', title: 'Шахматы', username: 'chess_ru' }, from, new_chat_member: { status, can_post_messages: true, ...extra } },
})

describe('telegram channel posts', () => {
  it('added as admin: posts today right away, in the admin\'s language, and DMs the settings', async () => {
    const { channels, calls, hook, flush } = setup()
    hook(member('administrator'))
    await flush(); await flush()
    const post = calls.find(c => c[0] === 'sendPhoto')[1]
    expect(post.chat_id).toBe(-1001234)
    expect(post.caption).toContain('Новая доска')
    expect(post.reply_markup.inline_keyboard[0][0].url).toBe('https://t.me/MischessDailyBot/daily?startapp=ch_chess_ru')
    const dm = calls.find(c => c[0] === 'sendMessage')[1]
    expect(dm.chat_id).toBe(9)
    expect(dm.text).toContain('09:00 МСК')
    expect(channels.get('-1001234').lang).toBe('ru')
  })

  it('posts once a day at its hour; stops when removed', async () => {
    const { channels, bot, calls, hook, flush, setNow } = setup()
    hook(member('administrator'))
    await flush(); await flush()
    calls.length = 0
    expect(await bot.tick()).toBe(0) // already posted today
    setNow(T0 + 86400_000 - 3600_000) // next day 04:00 UTC: before 06:00
    expect(await bot.tick()).toBe(0)
    setNow(T0 + 86400_000 + 3600_000) // 06:00 UTC
    expect(await bot.tick()).toBe(1)
    hook(member('left'))
    expect(channels.get('-1001234').active).toBe(0)
  })

  it('only the admin who added it can change the settings', async () => {
    const { channels, calls, hook, flush } = setup()
    hook(member('administrator'))
    await flush(); await flush()
    const cb = from => ({ callback_query: { id: 'q', data: 'cs:-1001234:h:15', from, message: { chat: { id: 9 }, message_id: 1 } } })
    hook(cb({ id: 77 }))
    expect(channels.get('-1001234').hour).toBe(6)
    expect(calls.at(-1)[1].show_alert).toBe(true)
    hook(cb({ id: 9, language_code: 'ru' }))
    expect(channels.get('-1001234').hour).toBe(15)
    hook({ callback_query: { id: 'q', data: 'cs:-1001234:off', from: { id: 9 }, message: { chat: { id: 9 }, message_id: 1 } } })
    expect(channels.get('-1001234').active).toBe(0)
  })

  it('a channel without posting rights is not used', () => {
    const { channels, hook } = setup()
    hook(member('administrator', { can_post_messages: false }))
    expect(channels.get('-1001234')).toBeNull()
  })

  it('/channel explains it with the add-to-channel links', () => {
    const { calls, hook } = setup()
    hook({ message: { chat: { id: 5, type: 'private' }, from: { id: 5, language_code: 'en' }, text: '/channel' } })
    const m = calls[0][1]
    expect(m.text).toContain('for your channel')
    expect(m.reply_markup.inline_keyboard[0][0].url).toBe('https://t.me/MischessDailyBot?startchannel&admin=post_messages')
  })

  it('slugs: the public handle, else the id', () => {
    expect(slugOf('-100123', 'Chess_RU')).toBe('chess_ru')
    expect(slugOf('-100123', null)).toBe('c' + (100123).toString(36))
    expect(channelPost({ row: { chat_id: '-5', lang: 'en', handle: null }, dayNo: 3, appLink: 'L' }).caption).toContain('New board')
  })
})

describe('telegram bot speaks Russian', () => {
  it('welcome card and reminders follow the user\'s Telegram language', () => {
    const w = welcomeFor({ chat: { id: 1, type: 'private' }, from: { id: 1, language_code: 'ru' }, text: '/start' }, 37)
    expect(w.caption).toContain('Шахматы, где карты ломают правила')
    expect(w.reply_markup.inline_keyboard[0][0].text).toBe('▶️ Играть доску дня')
    const r = reminderFor({ chatId: 1, dayNo: 37, streak: 2, intro: true, appUrl: 'A', lang: 'ru' })
    expect(r.caption).toContain('Серия: 2')
    expect(r.reply_markup.inline_keyboard[1][0].text).toBe('🔕 Выключить напоминания')
    const en = welcomeFor({ chat: { id: 1, type: 'private' }, from: { id: 1, language_code: 'de' }, text: '/start' }, 37)
    expect(en.caption).toContain('Chess, but the cards')
  })

  it('remembers the language for reminders', () => {
    const r = createReminders(new DatabaseSync(':memory:'))
    r.started('1', 'ru')
    expect(r.row('1').lang).toBe('ru')
  })
})
