import { describe, it, expect } from 'vitest'
import { welcomeFor, createTgBot, hookSecret } from './tgBot.js'

const msg = (text, extra = {}) => ({ chat: { id: 7, type: 'private' }, from: { id: 7 }, text, ...extra })

describe('telegram bot welcome', () => {
  it('answers /start with the day number and a Mini App button', () => {
    const c = welcomeFor(msg('/start'), 30)
    expect(c.chat_id).toBe(7)
    expect(c.caption).toContain('Mischess Daily #30')
    expect(c.reply_markup.inline_keyboard[0][0].web_app.url).toBe('https://mischess.com/?portal=telegram')
  })

  it('passes a friend challenge from /start payload into the app', () => {
    const c = welcomeFor(msg('/start 30_abcdefgh'), 30)
    expect(c.reply_markup.inline_keyboard[0][0].web_app.url).toContain('tgWebAppStartParam=30_abcdefgh')
    expect(c.caption).toContain('beat it')
    // junk payload → the normal card
    expect(welcomeFor(msg('/start <script>'), 30).reply_markup.inline_keyboard[0][0].web_app.url).not.toContain('tgWebApp')
  })

  it('ignores groups and other bots', () => {
    expect(welcomeFor(msg('/start', { chat: { id: 1, type: 'group' } }), 30)).toBeNull()
    expect(welcomeFor(msg('/start', { from: { id: 2, is_bot: true } }), 30)).toBeNull()
  })

  it('needs the right secret and sends at most one card per chat per 5 s', () => {
    const calls = []
    let t = 0
    const bot = createTgBot({
      env: { TG_BOT_TOKEN: 'x' },
      fetchFn: async (url, o) => { calls.push([url.split('/').pop(), JSON.parse(o.body)]); return { ok: true } },
      dayNumber: () => 30,
      now: () => t,
    })
    expect(bot.handle('wrong', { message: msg('/start') })).toBe(false)
    expect(bot.handle(hookSecret('x'), { message: msg('/start') })).toBe(true)
    bot.handle(hookSecret('x'), { message: msg('hi') })
    t = 6000
    bot.handle(hookSecret('x'), { message: msg('/play') })
    expect(calls.map(c => c[0])).toEqual(['sendPhoto', 'sendPhoto'])
  })

  it('is off without a token', () => {
    expect(createTgBot({ env: {} })).toBeNull()
  })
})

describe('telegram share card', () => {
  it('a result shares its score card (JPEG, busted by score) with a beat-my-score button', async () => {
    const { shareResult } = await import('./tgBot.js')
    const r = shareResult({ number: 31, code: 'abcdefgh', ch: { best: 118, log: 'xxw' }, text: 'Mischess #31 3/5\n🟥🟥🟩', now: 1 })
    expect(r.type).toBe('photo')
    expect(r.photo_url).toBe('https://mischess.com/og/c/31/abcdefgh.jpg?v=118-xxw')
    expect(r.caption).toContain('🟥🟥🟩')
    expect(r.reply_markup.inline_keyboard[0][0].url).toBe('https://t.me/MischessDailyBot/daily?startapp=31_abcdefgh')
  })
  it('without a result: the day board and a plain play button', async () => {
    const { shareResult } = await import('./tgBot.js')
    const r = shareResult({ number: 31, text: 'x' })
    expect(r.photo_url).toBe('https://mischess.com/og/day/31.jpg')
    expect(r.reply_markup.inline_keyboard[0][0].url).toBe('https://t.me/MischessDailyBot/daily?startapp=sh')
  })
})

describe('telegram inline mode', () => {
  it('answers an inline query with today\'s board', async () => {
    const calls = []
    const bot = createTgBot({
      env: { TG_BOT_TOKEN: 'x' }, dayNumber: () => 31,
      fetchFn: async (url, o) => { calls.push([url.split('/').pop(), JSON.parse(o.body)]); return { ok: true } },
    })
    bot.handle(hookSecret('x'), { inline_query: { id: 'q1', query: '', from: { id: 5 } } })
    expect(calls[0][0]).toBe('answerInlineQuery')
    expect(calls[0][1].results[0].photo_url).toBe('https://mischess.com/og/day/31.jpg')
    expect(calls[0][1].results[0].caption).toContain('Mischess Daily #31')
  })
})
