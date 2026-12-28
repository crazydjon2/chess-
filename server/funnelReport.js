// /admin/funnel and /admin/feedback — read from the tables analytics.js and
// feedback.js write.
import { esc, num, pct, date, table, bar, page } from './reportKit.js'
import { today } from './analytics.js'

const DAY = 864e5
const shift = (day, n) => today(Date.parse(day) + n * DAY)

// Visitors that are not people: our own test runs (utm devtest/portaltest)
// and headless browsers, crawlers and link scanners (by User-Agent). They are
// left out of every number on the page. SQL over the `visitors` table.
export const NOT_HUMAN = `(COALESCE(source, '') IN ('devtest', 'portaltest')
  OR lower(COALESCE(ua, '')) GLOB '*headless*' OR lower(COALESCE(ua, '')) GLOB '*bot*'
  OR lower(COALESCE(ua, '')) GLOB '*spider*' OR lower(COALESCE(ua, '')) GLOB '*crawl*'
  OR lower(COALESCE(ua, '')) GLOB '*indexer*' OR lower(COALESCE(ua, '')) GLOB '*dataprovider*'
  OR lower(COALESCE(ua, '')) GLOB '*preview*' OR lower(COALESCE(ua, '')) GLOB '*lighthouse*')`
const HUMAN_VID = `vid NOT IN (SELECT vid FROM visitors WHERE ${NOT_HUMAN})`

// Main funnel: the daily challenge, the game's front door.
const DAILY_STEPS = [
  ['Зашли на сайт', ['visit']],
  ['Открыли испытание дня', ['daily_open']],
  ['Начали попытку', ['daily_match_start']],
  ['Доиграли попытку', ['daily_round_done', 'daily_match_done']],
]
// Funnel steps, in order. `any` = a visitor counts if they did any of these.
const HUMAN_STEPS = [
  ['Зашли на сайт', ['visit']],
  ['Открыли онлайн (любым путём)', ['online_open']],
  ['Создали или вошли в комнату', ['room_create', 'room_join']],
  ['Начали матч с человеком', ['match_start']],
  ['Доиграли раунд', ['round_done']],
  ['Доиграли матч', ['match_done']],
  ['Сыграли реванш', ['rematch']],
]
// Which door people take from the main menu, and how they bring friends.
const DOOR_STEPS = [
  ['Нажали «Найти соперника»', ['quick_search']],
  ['Открыли «С другом»', ['friend_open']],
  ['Открыли «Против ИИ»', ['bot_open']],
]
const INVITE_STEPS = [
  ['Нажали «Позвать друга» (в поиске)', ['share_quick']],
  ['Нажали «Отправить ссылку» (комната с другом)', ['share_friend']],
  ['Пришли по чужой ссылке', ['invite_open']],
]
const BOT_STEPS = [
  ['Начали матч с ИИ', ['bot_match_start']],
  ['Доиграли раунд с ИИ', ['bot_round_done']],
  ['Доиграли матч с ИИ', ['bot_match_done']],
]

export function buildFunnelReport(db, { days = 14, now = Date.now() } = {}) {
  const to = today(now)
  const from = shift(to, -(days - 1))

  const uniq = (events, dayFrom = from, dayTo = to) => db.prepare(
    `SELECT COUNT(DISTINCT vid) n FROM daily WHERE day BETWEEN ? AND ? AND ${HUMAN_VID} AND event IN (${events.map(() => '?').join(',')})`,
  ).get(dayFrom, dayTo, ...events).n

  const visitors = uniq(['visit'])
  const funnel = (steps) => steps.map(([label, events]) => {
    const n = uniq(events)
    return [esc(label), n, visitors ? bar(n / visitors) : '—']
  })

  // From the challenge's own results table (same DB, written by daily/service.js).
  const hasResults = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'daily_results'").get()
  const res = (where, dayFrom = from, dayTo = to) => hasResults ? db.prepare(
    `SELECT COUNT(DISTINCT vid) n FROM daily_results WHERE day BETWEEN ? AND ? AND ${HUMAN_VID} AND (${where})`,
  ).get(dayFrom, dayTo).n : 0
  const resultSteps = [
    ['Выиграли хоть раз', 'wins > 0'],
    ['Потратили все 5 попыток', 'attempts >= 5'],
  ].map(([label, where]) => { const n = res(where); return [esc(label), n, visitors ? bar(n / visitors) : '—'] })
  // Came back to the challenge on another day: played (started an attempt) on 2+ days.
  const multiDay = hasResults ? db.prepare(`SELECT COUNT(*) n FROM (SELECT vid FROM daily_results WHERE day BETWEEN ? AND ? AND attempts > 0 AND ${HUMAN_VID} GROUP BY vid HAVING COUNT(DISTINCT day) >= 2)`).get(from, to).n : 0
  const dailySteps = [
    ...funnel(DAILY_STEPS),
    ...resultSteps,
    [esc('Поделились результатом'), uniq(['daily_share']), visitors ? bar(uniq(['daily_share']) / visitors) : '—'],
    [esc('Играли испытание в 2+ разных дня'), multiDay, visitors ? bar(multiDay / visitors) : '—'],
  ]
  const bots = db.prepare(`SELECT COUNT(*) n FROM visitors WHERE first_day BETWEEN ? AND ? AND ${NOT_HUMAN}`).get(from, to).n

  // Per-day table.
  const perDay = new Map()
  for (const r of db.prepare(`SELECT day, event, COUNT(DISTINCT vid) u FROM daily WHERE day BETWEEN ? AND ? AND ${HUMAN_VID} GROUP BY day, event`).all(from, to)) {
    if (!perDay.has(r.day)) perDay.set(r.day, {})
    perDay.get(r.day)[r.event] = r.u
  }
  const newByDay = Object.fromEntries(db.prepare(`SELECT first_day d, COUNT(*) n FROM visitors WHERE first_day BETWEEN ? AND ? AND NOT ${NOT_HUMAN} GROUP BY first_day`).all(from, to).map(r => [r.d, r.n]))
  const dayRows = []
  for (let d = to; d >= from; d = shift(d, -1)) {
    const e = perDay.get(d) ?? {}
    const rooms = uniq(['room_create', 'room_join'], d, d)
    dayRows.push([d, e.visit ?? 0, newByDay[d] ?? 0, e.daily_open ?? 0, e.daily_match_start ?? 0, res('wins > 0', d, d), e.online_open ?? 0, rooms, e.match_start ?? 0, e.bot_match_start ?? 0])
  }

  // Retention: of the visitors first seen on day X, how many came back on X+1 / X+7.
  const cohorts = db.prepare(`
    SELECT v.first_day day, COUNT(*) size,
      SUM(EXISTS(SELECT 1 FROM daily d WHERE d.vid = v.vid AND d.day = date(v.first_day, '+1 day'))) d1,
      SUM(EXISTS(SELECT 1 FROM daily d WHERE d.vid = v.vid AND d.day = date(v.first_day, '+7 day'))) d7,
      SUM(EXISTS(SELECT 1 FROM daily d WHERE d.vid = v.vid AND d.day > v.first_day AND d.day <= date(v.first_day, '+7 day'))) w1,
      SUM(EXISTS(SELECT 1 FROM daily d WHERE d.vid = v.vid AND d.day = v.first_day AND d.event = 'daily_match_start')) dp,
      SUM(EXISTS(SELECT 1 FROM daily d WHERE d.vid = v.vid AND d.day = v.first_day AND d.event = 'daily_match_start')
        AND EXISTS(SELECT 1 FROM daily d WHERE d.vid = v.vid AND d.day > v.first_day AND d.day <= date(v.first_day, '+7 day') AND d.event = 'daily_match_start')) dw
    FROM visitors v WHERE v.first_day BETWEEN ? AND ? AND NOT ${NOT_HUMAN.replace(/\b(source|ua)\b/g, 'v.$1')} GROUP BY v.first_day ORDER BY v.first_day DESC`).all(from, to)
  const mature = (day, n) => shift(day, n) <= to
  const cohortRows = cohorts.map(c => [c.day, c.size,
    mature(c.day, 1) ? pct(c.d1 / c.size) : '—',
    mature(c.day, 7) ? pct(c.d7 / c.size) : '—',
    mature(c.day, 1) ? pct(c.w1 / c.size) : '—',
    c.dp, mature(c.day, 1) && c.dp ? pct(c.dw / c.dp) : '—'])
  const tot = (k, n) => cohorts.filter(c => mature(c.day, n)).reduce((a, c) => a + c[k], 0)
  const totSize = n => cohorts.filter(c => mature(c.day, n)).reduce((a, c) => a + c.size, 0)

  // Where new visitors come from, and whether they actually play.
  // `col` is a visitors column, or a SQL expression over `v` (trusted constants only).
  const breakdown = (col, empty = '(прямой заход)') => db.prepare(`
    SELECT COALESCE(NULLIF(${/^\w+$/.test(col) ? `v.${col}` : col}, ''), '${empty}') k, COUNT(*) n,
      SUM(EXISTS(SELECT 1 FROM daily d WHERE d.vid = v.vid AND d.event = 'daily_match_start')) daily,
      SUM(EXISTS(SELECT 1 FROM daily d WHERE d.vid = v.vid AND d.event IN ('daily_match_start', 'match_start', 'bot_match_start'))) played,
      SUM(EXISTS(SELECT 1 FROM daily d WHERE d.vid = v.vid AND d.day > v.first_day)) back
    FROM visitors v WHERE v.first_day BETWEEN ? AND ? AND NOT ${NOT_HUMAN.replace(/\b(source|ua)\b/g, 'v.$1')} GROUP BY k ORDER BY n DESC LIMIT 30`).all(from, to)
    .map(r => [esc(r.k), r.n, bar(r.daily / r.n), pct(r.played / r.n), pct(r.back / r.n)])

  // Waiting for an opponent (waits table): per kind × outcome, with median/p90 wait.
  const WAIT_OUTCOMES = {
    browse: { created: 'создал комнату', joined: 'вошёл в чужую', bot: 'пошёл к ИИ', back: 'вернулся в меню', closed: 'закрыл вкладку' },
    host: { joined: 'дождался соперника', left: 'вышел, не дождавшись', closed: 'закрыл вкладку, не дождавшись' },
  }
  const secs = ms => (ms < 60e3 ? `${Math.round(ms / 1e3)} с` : `${(ms / 60e3).toFixed(1)} мин`)
  const quant = (xs, q) => xs[Math.min(xs.length - 1, Math.floor(q * xs.length))]
  const waitRows = (kind, vis) => {
    const rows = db.prepare(`SELECT outcome, wait_ms, rooms_seen FROM waits WHERE kind = ? ${vis ? 'AND visibility IN (' + vis.map(() => '?').join(',') + ')' : ''} AND day BETWEEN ? AND ? ORDER BY wait_ms`).all(kind, ...(vis ?? []), from, to)
    const total = rows.length
    return Object.entries(WAIT_OUTCOMES[kind]).map(([o, label]) => {
      const xs = rows.filter(r => r.outcome === o).map(r => r.wait_ms)
      const extra = kind === 'browse' ? [num(rows.filter(r => r.outcome === o && !r.rooms_seen).length)] : []
      return [esc(label), xs.length, total ? bar(xs.length / total) : '—', xs.length ? secs(quant(xs, 0.5)) : '—', xs.length ? secs(quant(xs, 0.9)) : '—', ...extra]
    })
  }

  const s = []
  s.push(`<header><h1>Mischess — воронка</h1><p class="meta">${esc(date(now))} UTC · последние ${days} дн. (${from} — ${to}) · <a href="?days=7">7</a> · <a href="?days=30">30</a> · <a href="?days=90">90</a> дн.</p></header>`)
  s.push(`<section><h2>Испытание дня</h2><p class="hint">Главная воронка. Уникальные люди за период, доля — от зашедших. Боты, краулеры и наши тестовые заходы не считаются (отсеяно новых: ${num(bots)}). Человек = браузер: на двух устройствах — два человека.</p>${table(['Шаг', 'Людей', 'Доля'], dailySteps)}</section>`)
  s.push(`<section><h2>Другие режимы</h2><h3>Онлайн 1 на 1</h3>${table(['Шаг', 'Людей', 'Доля'], funnel(HUMAN_STEPS))}<h3>Куда нажимают в меню</h3>${table(['Кнопка', 'Людей', 'Доля'], funnel(DOOR_STEPS))}<h3>Игра с ИИ</h3>${table(['Шаг', 'Людей', 'Доля'], funnel(BOT_STEPS))}<h3>Приглашения</h3>${table(['Шаг', 'Людей', 'Доля'], funnel(INVITE_STEPS))}<h3>Сообщество</h3>${table(['Шаг', 'Людей', 'Доля'], funnel([['Нажали Discord', ['discord_click']]]))}</section>`)
  s.push(`<section><h2>Ожидание соперника</h2><p class="hint">Записывается с 23.11.2026. «Список комнат» — сколько человек смотрел на список и чем кончилось; «пустой список» — сколько из них увидели 0 комнат. «Своя комната» — сколько сидел один в созданной комнате.</p>
    <h3>Список комнат</h3>${table(['Чем кончилось', 'Раз', 'Доля', 'Медиана', '90%', 'Пустой список'], waitRows('browse'))}
    <h3>«Найти соперника»</h3>${table(['Чем кончилось', 'Раз', 'Доля', 'Медиана', '90%'], waitRows('host', ['quick', 'public']))}
    <h3>Комната «С другом»</h3>${table(['Чем кончилось', 'Раз', 'Доля', 'Медиана', '90%'], waitRows('host', ['private']))}</section>`)
  s.push(`<section><h2>Возвращаются ли</h2><p class="hint">Из тех, кто впервые зашёл в этот день: какая доля вернулась на следующий день (D1), ровно через неделю (D7), хоть раз за неделю. Для браузерной игры D1 ≥ 20% — хорошо. «Играли испытание» — сколько новых в первый же день начали попытку; «вернулись к испытанию» — доля из них, кто начал попытку снова в другой день за неделю.</p>
    <div class="kpis"><div><span>D1</span><b>${pct(tot('d1', 1) / totSize(1))}</b></div><div><span>D7</span><b>${pct(tot('d7', 7) / totSize(7))}</b></div><div><span>Вернулись за неделю</span><b>${pct(tot('w1', 1) / totSize(1))}</b></div><div><span>Вернулись к испытанию</span><b>${pct(tot('dw', 1) / cohorts.filter(c => mature(c.day, 1)).reduce((a, c) => a + c.dp, 0))}</b></div></div>
    ${table(['Первый визит', 'Новых', 'D1', 'D7', 'За неделю', 'Играли испытание', 'Вернулись к испытанию'], cohortRows)}</section>`)
  s.push(`<section><h2>По дням</h2>${table(['День', 'Людей', 'Новых', 'Открыли испытание', 'Начали попытку', 'Выиграли', 'Онлайн', 'Комната', 'Матч с человеком', 'Матч с ИИ'], dayRows)}</section>`)
  s.push(`<section><h2>Откуда приходят</h2><p class="hint">Новые посетители за период. Чтобы различать свои посты, давай ссылки с меткой: <code>mischess.com/?utm_source=reddit</code>, <code>?utm_source=tiktok</code>…</p>${table(['Источник', 'Новых', 'Играли испытание', 'Играли хоть что-то', 'Вернулись'], breakdown('source'))}
    <h3>Устройства</h3>${table(['Устройство', 'Новых', 'Играли испытание', 'Играли хоть что-то', 'Вернулись'], breakdown('device'))}
    <h3>Языки</h3>${table(['Язык', 'Новых', 'Играли испытание', 'Играли хоть что-то', 'Вернулись'], breakdown('lang'))}
    <h3>Регионы</h3><p class="hint">По часовому поясу браузера (первая часть: America, Europe, Asia…). Записывается с 19.11.2026 — у ранних посетителей пусто.</p>${table(['Регион', 'Новых', 'Играли испытание', 'Играли хоть что-то', 'Вернулись'], breakdown("CASE WHEN instr(v.tz, '/') > 0 THEN substr(v.tz, 1, instr(v.tz, '/') - 1) ELSE v.tz END", '(не записан)'))}
    <h3>Часовые пояса</h3><p class="hint">Где живут игроки и когда постить: America/New_York, Europe/Berlin, Asia/Kolkata…</p>${table(['Часовой пояс', 'Новых', 'Играли испытание', 'Играли хоть что-то', 'Вернулись'], breakdown('tz', '(не записан)'))}
    <h3>Браузеры (User-Agent)</h3><p class="hint">Чтобы отличать людей от ботов и сканеров ссылок.</p>${table(['User-Agent', 'Новых', 'Играли испытание', 'Играли хоть что-то', 'Вернулись'], breakdown('ua', '(не записан)'))}</section>`)
  return page('Воронка Mischess', s.join('\n'), '/admin/funnel')
}

export function buildFeedbackPage(db, { limit = 300 } = {}) {
  const rows = db.prepare('SELECT * FROM feedback ORDER BY id DESC LIMIT ?').all(limit)
  const total = db.prepare('SELECT COUNT(*) n FROM feedback').get().n
  const body = rows.length
    ? rows.map(r => `<div class="fb"><p>${esc(r.text)}</p><small>${esc(date(r.ts))} UTC · ${r.contact ? `контакт: <b>${esc(r.contact)}</b> · ` : ''}${esc(r.lang)} · ${esc(r.page)}${r.mailed ? ' · ✉ отправлено' : ''}</small></div>`).join('')
    : '<p>Отзывов пока нет.</p>'
  return page('Отзывы Mischess', `<header><h1>Mischess — отзывы</h1><p class="meta">Всего: ${num(total)}</p></header><section>${body}</section>`, '/admin/feedback')
}
