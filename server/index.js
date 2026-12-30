import express from 'express'
import { compressedStatic } from './staticFiles.js'
import { createServer } from 'http'
import { Server } from 'socket.io'
import cors from 'cors'
import path from 'path'
import { fileURLToPath } from 'url'
import {
  createRoom, joinRoom, rejoinRoom, getRoomByCode,
  broadcastRoom, handleStartMatch,
  handleSummaryContinue, handleDraftPick, handleDraftDone, handleRematch,
  handleMove, handlePlayCard, handleSurrender, handleOfferDraw, handleAnswerDraw,
  leaveRoom, handleDisconnect,
  subscribeLobby, unsubscribeLobby, broadcastLobbyList, broadcastMatchTo,
  setBotHook, setRoundHook, setEventHook, quickMatch, scheduleQuickStart,
  setDailyHook, setDailyHooks, setDailySource, publicDailySpec, findDailyRoom,
} from './rooms.js'
import { createBotRoom, createDailyRoom, onRoomUpdate } from './bot.js'
import { createDailyService } from './daily/service.js'
import { dayKey, dayNumber, msToNextDay, DAILY_EPOCH, dailyPlayer, dailyEnemy } from '../client/src/game/daily.js'
import { dailyMeta, challengeMeta, withMeta } from './ogMeta.js'
import { challengeCard, dayCard } from './ogImage.js'
import { dayPage, daysPage, sitemap } from './dayPages.js'
import { readFileSync } from 'fs'
import { openStatsDb, createRoundRecorder, DEFAULT_DB, BALANCE_VERSION } from './stats.js'
import { createAnalytics, rateLimiter, isVid } from './analytics.js'
import { createFeedback } from './feedback.js'
import { mountAdmin } from './admin.js'
import { notifyEnabled, notifyAdmins, searchMessage } from './notify.js'
import { createTgBot, HOOK_PATH, shareResult } from './tgBot.js'
import { verifyInitData, verifyInitUser, createTgLinks } from './tgAuth.js'
import { createReminders } from './tgRemind.js'
import { createChannels } from './tgChannels.js'
import { langOf } from './tgText.js'

setBotHook(onRoomUpdate)

// One SQLite file holds balance telemetry (stats.js), product analytics
// (analytics.js) and player feedback (feedback.js). STATS=off disables all.
let statsDb = null, analytics = null, feedback = null
if (process.env.STATS !== 'off') {
  const file = process.env.STATS_DB || DEFAULT_DB
  try {
    statsDb = await openStatsDb(file)
    setRoundHook(createRoundRecorder(statsDb))
    analytics = createAnalytics(statsDb)
    feedback = createFeedback(statsDb)
    console.log(`[stats] recording to ${file} (balance ${BALANCE_VERSION})`)
  } catch (e) {
    console.error('[stats] disabled:', e.message)
  }
}

// Daily challenge: today's (and the next days') board is built in the
// background by AI self-play and stored; results go to its leaderboard.
const daily = createDailyService({ db: statsDb, autoBuild: process.env.DAILY !== 'off' })
if (process.env.DAILY !== 'off') {
  daily.ensureAhead()
  setInterval(() => daily.ensureAhead(), 30 * 60_000).unref()
}
setDailySource(() => daily.today())
setDailyHook((room, match) => {
  const color = dailyPlayer(match.daily)
  const seat = room.players[color]
  const army = match.draft ? { placed: match.draft.placed?.[color] ?? {}, cards: match.draft.picks?.[color]?.cards ?? [] } : null
  if (seat && !seat.bot) daily.record(match.daily.id, seat.vid ?? null, seat.name ?? null, match.dailyResult, army)
})
const dailySeat = room => room.players[dailyPlayer(room.daily)]
setDailyHooks({
  start: room => { const s = dailySeat(room); return !s || s.bot ? true : daily.start(room.daily.id, s.vid ?? null, s.name ?? null) },
  canStart: room => { const s = dailySeat(room); const today = daily.today(); return !s?.vid || !today || daily.canStart(today.id, s.vid) },
  abandon: room => { const s = dailySeat(room); if (s?.vid) daily.abandon(room.daily.id, s.vid) },
})

// Game events → the analytics counters of every human seated in the room.
setEventHook((room, name) => {
  if (!analytics) return
  const event = room.daily ? `daily_${name}` : room.bot ? `bot_${name}` : name
  for (const seat of [room.players.white, room.players.black]) {
    if (seat?.vid && !seat.bot) analytics.track(seat.vid, event)
  }
})

// Waiting-for-an-opponent timers (→ analytics `waits`). In memory only: a
// restart just drops the waits in flight.
//   socket.data.browse — this socket is looking at the public room list
//   hostWaits          — room code → its creator, alone in it since startedAt
const hostWaits = new Map()
function endBrowse(socket, outcome) {
  const b = socket.data.browse
  if (!b) return
  socket.data.browse = null
  analytics?.wait(b, outcome)
}
function endHostWait(code, outcome) {
  const w = code && hostWaits.get(code)
  if (!w) return
  hostWaits.delete(code)
  analytics?.wait(w, outcome)
}
// The creator walking out of their own still-empty room.
function hostLeaving(socket, outcome) {
  const code = socket.data.roomCode
  if (code && hostWaits.get(code)?.socketId === socket.id) endHostWait(code, outcome)
}

const PORT = process.env.PORT || 3001
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const CLIENT_DIST = path.join(__dirname, '../client/dist')

const app = express()
app.use(cors())
// Behind the host's proxy (Railway): req.ip = the real client IP, for rate limits.
app.set('trust proxy', true)

// Must come before the SPA catch-all below.
app.get('/healthz', (_req, res) => res.send('ok'))
mountAdmin(app, () => statsDb)

// Short typed-by-hand links for bios that aren't clickable (TikTok below
// 1000 followers): mischess.com/tt → tagged as source 'tiktok' in analytics.
const SHORT_SOURCES = { tt: 'tiktok' }
// Short share link: /d/<day number> → today's daily, tagged as a share.
// Crawlable day pages (server/dayPages.js): /day/<n>, /days, /sitemap.xml.
function dayInfo(key, today) {
  const spec = key === today ? daily.today() : daily.getSpec(key)
  if (!spec) return null
  // the best human (Rooky's runs sit in the table too: at most 3 rows)
  const b = daily.board(key, null, { today, top: 4 })
  return { key, number: dayNumber(key), spec, players: b.players, finishers: b.finishers, best: b.top.find(r => !r.bot)?.score ?? null, today }
}
function pastDays(today) {
  const out = []
  for (let n = dayNumber(today); n >= 1; n--) { const key = keyOfNumber(n); if (key) out.push({ key, number: n }) }
  return out
}
app.get('/day/:n', (req, res) => {
  const today = dayKey()
  const key = keyOfNumber(req.params.n)
  const info = key && key <= today ? dayInfo(key, today) : null
  if (!info) return res.redirect(302, '/days') // future or unknown day
  res.type('html').set('Cache-Control', 'public, max-age=600').send(dayPage(info))
})
app.get('/days', (_req, res) => {
  const today = dayKey()
  const days = pastDays(today).map(d => dayInfo(d.key, today)).filter(Boolean)
  res.type('html').set('Cache-Control', 'public, max-age=600').send(daysPage(days))
})
app.get('/sitemap.xml', (_req, res) => {
  res.type('application/xml').send(sitemap(pastDays(dayKey()).map(d => d.number).reverse()))
})

// /d/<n>/<code>: the same, plus whose result the link shows ("beat my score").
app.get('/d/:n/:code', (req, res) => {
  const n = /^\d{1,5}$/.test(req.params.n) ? req.params.n : ''
  const c = /^[\w-]{8}$/.test(req.params.code) ? req.params.code : ''
  res.redirect(302, `/daily?${n ? `d=${n}&` : ''}${c ? `c=${c}&` : ''}utm_source=daily_share`)
})
app.get('/d/:n', (req, res) => {
  const n = /^\d{1,5}$/.test(req.params.n) ? req.params.n : ''
  res.redirect(302, `/daily?${n ? `d=${n}&` : ''}utm_source=daily_share`)
})
app.get('/:short', (req, res, next) => {
  const src = SHORT_SOURCES[req.params.short.toLowerCase()]
  if (!src) return next()
  res.redirect(302, `/?utm_source=${src}`)
})

// Bodies arrive as text/plain JSON (navigator.sendBeacon and a "simple"
// fetch — no CORS preflight from the dev client), parsed here.
const textBody = (limit) => express.text({ limit, type: () => true })
function parseJson(s) { try { return JSON.parse(s) } catch { return null } }

const eventsLimit = rateLimiter(60, 60_000)
app.post('/api/e', textBody('4kb'), (req, res) => {
  if (analytics && eventsLimit(req.ip)) analytics.ingest(parseJson(req.body), req.get('user-agent'))
  res.status(204).end()
})

const dailyLimit = rateLimiter(120, 60_000)
// Day number (#1 = DAILY_EPOCH) → its date key, or null for nonsense.
function keyOfNumber(n) {
  const num = Number(n)
  if (!Number.isInteger(num) || num < 1 || num > 100000) return null
  return new Date(Date.parse(DAILY_EPOCH) + (num - 1) * 86400000).toISOString().slice(0, 10)
}
// A share link's player: { number, name, best, log } or null.
function challengeOf(n, code) {
  const key = keyOfNumber(n)
  return key && key <= dayKey() ? daily.challenge(key, code) : null
}

app.get('/api/daily/challenge', (req, res) => {
  if (!dailyLimit(req.ip)) return res.status(429).json({ error: 'err.tooMany' })
  const ch = challengeOf(req.query.d, req.query.c)
  res.status(ch ? 200 : 404).json(ch ?? { error: 'err.notFound' })
})

// Today's challenge for the main menu and the result screen: the day
// (null while it's still being built), the leaderboard, your best and streak.
app.get('/api/daily', (req, res) => {
  if (!dailyLimit(req.ip)) return res.status(429).json({ error: 'err.tooMany' })
  const vid = isVid(req.query.vid) ? req.query.vid : null
  const today = dayKey()
  // a past day's results may be browsed; never a future day
  // — and only a real calendar date from the first day on (2026-02-31 → today)
  const q = typeof req.query.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.day) ? req.query.day : null
  const ms = q ? Date.parse(q + 'T00:00:00Z') : NaN
  const asked = !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === q && q >= DAILY_EPOCH ? q : today
  const key = asked < today ? asked : today
  const spec = key === today ? daily.today() : daily.getSpec(key)
  const top = Math.min(200, Math.max(3, Number(req.query.top) || 10))
  const live = key === today && spec ? findDailyRoom(vid, spec.id) : null
  res.json({
    spec: spec ? publicDailySpec(spec) : null,
    nextInMs: msToNextDay(),
    board: daily.board(key, vid, { today, top }),
    // an attempt still waiting in a live room (left mid-battle): "Continue"
    resume: live?.phase === 'battle',
    stats: req.query.stats ? daily.stats(vid, today) : undefined,
    history: req.query.history ? daily.history(vid, today) : undefined,
  })
})

// Telegram bot welcome card (tgBot.js) and daily reminders (tgRemind.js); off without TG_BOT_TOKEN.
const tgReminders = statsDb && process.env.TG_BOT_TOKEN ? createReminders(statsDb) : null
const tgChannels = statsDb && process.env.TG_BOT_TOKEN ? createChannels(statsDb) : null
const tgBot = createTgBot({
  dayNumber: () => dayNumber(dayKey()),
  reminders: tgReminders,
  channels: tgChannels,
  streakOf: (vid, today) => daily.streak(vid, today),
  playedToday: (vid, today) => daily.attemptsUsed(today, vid) > 0,
})
if (tgBot) {
  app.post(HOOK_PATH, express.json({ limit: '64kb' }), (req, res) => {
    res.status(tgBot.handle(req.get('x-telegram-bot-api-secret-token'), req.body) ? 200 : 401).end()
  })
  tgBot.setup()
  // reminders + channel posts, every 5 minutes
  let busy = false
  setInterval(() => {
    if (busy) return
    busy = true
    tgBot.tick().catch(e => console.error('[tg] tick:', e?.message ?? e)).finally(() => { busy = false })
  }, 5 * 60_000).unref()
}
// Mini App: one player per Telegram account across devices (tgAuth.js).
const tgLinks = statsDb && process.env.TG_BOT_TOKEN ? createTgLinks(statsDb) : null
const tgLimit = rateLimiter(20, 60_000)
app.post('/api/tg/vid', textBody('8kb'), (req, res) => {
  if (!tgLinks) return res.status(503).json({ error: 'err.server' })
  if (!tgLimit(req.ip)) return res.status(429).json({ error: 'err.tooMany' })
  const b = parseJson(req.body)
  const tgId = verifyInitData(b?.init, process.env.TG_BOT_TOKEN)
  if (!tgId || !isVid(b?.vid)) return res.status(400).json({ error: 'err.badRequest' })
  res.json({ vid: tgLinks.link(tgId, b.vid) })
})
// Every Mini App launch: remember the player for the bot's reminders.
app.post('/api/tg/hello', textBody('8kb'), (req, res) => {
  if (!tgReminders) return res.status(503).json({ error: 'err.server' })
  if (!tgLimit(req.ip)) return res.status(429).json({ error: 'err.tooMany' })
  const b = parseJson(req.body)
  const u = verifyInitUser(b?.init, process.env.TG_BOT_TOKEN)
  if (!u) return res.status(400).json({ error: 'err.badRequest' })
  res.json({ remind: tgReminders.seen(u.id, { vid: isVid(b?.vid) ? b.vid : null, canWrite: u.canWrite, lang: langOf(u.lang) }) })
})

// "Share" in the Mini App: a prepared photo message (the score card, or the
// day's board before any result) for Telegram's share sheet.
const shareLimit = rateLimiter(10, 60_000)
app.post('/api/tg/share', textBody('8kb'), async (req, res) => {
  if (!tgBot) return res.status(503).json({ error: 'err.server' })
  if (!shareLimit(req.ip)) return res.status(429).json({ error: 'err.tooMany' })
  const b = parseJson(req.body)
  const u = verifyInitUser(b?.init, process.env.TG_BOT_TOKEN)
  const key = keyOfNumber(b?.d)
  if (!u || !key || key > dayKey() || typeof b?.text !== 'string') return res.status(400).json({ error: 'err.badRequest' })
  const ch = b.c ? challengeOf(b.d, b.c) : null
  if (b.c && !ch) return res.status(404).json({ error: 'err.notFound' })
  const id = await tgBot.prepareShare(u.id, shareResult({ number: dayNumber(key), code: ch ? b.c : null, ch, text: b.text, lang: langOf(u.lang) }))
  res.status(id ? 200 : 502).json(id ? { id } : { error: 'err.server' })
})

const feedbackLimit = rateLimiter(5, 10 * 60_000)
app.post('/api/feedback', textBody('16kb'), (req, res) => {
  if (!feedback) return res.status(503).json({ error: 'err.server' })
  if (!feedbackLimit(req.ip)) return res.status(429).json({ error: 'err.tooMany' })
  const ok = feedback.submit(parseJson(req.body))
  res.status(ok ? 200 : 400).json(ok ? { ok: true } : { error: 'err.badRequest' })
})

// Serves the built client (client/dist) from this same process/port, so the
// whole app — game server AND static site — is one deployable service with
// no separate hosting/CORS to configure. Socket.IO's own requests never
// reach this catch-all: engine.io intercepts anything under its own path
// before Express's routes ever see it (see socket.io's httpServer.attach),
// so this is safe to register unconditionally.
app.use(compressedStatic(CLIENT_DIST))
app.use(express.static(CLIENT_DIST, { cacheControl: false }))
// /daily gets its own link preview (the challenge card + today's number).
let indexHtml = null
app.get('/daily', (req, res, next) => {
  try { indexHtml ??= readFileSync(path.join(CLIENT_DIST, 'index.html'), 'utf8') } catch { return next() }
  // a "beat my score" link: that player's card instead of the day's
  const ch = req.query.c ? challengeOf(req.query.d, req.query.c) : null
  res.type('html').send(withMeta(indexHtml, ch ? challengeMeta(ch, req.query.c) : dailyMeta(dayNumber(dayKey()))))
})
// The "beat my score" card image (server/ogImage.js), cached per result.
const cardCache = new Map()
app.get('/og/c/:n/:file', (req, res) => {
  const m = /^([\w-]{8})\.(png|jpg)$/.exec(req.params.file)
  const ch = m ? challengeOf(req.params.n, m[1]) : null
  if (!ch) return res.redirect(302, '/og-daily.png')
  const ext = m[2]
  const key = `${ch.number}:${m[1]}:${ch.best}:${ch.log}:${ext}`
  let img = cardCache.get(key)
  if (!img) {
    try { img = challengeCard(ch, { format: ext === 'jpg' ? 'jpeg' : 'png' }) } catch (e) { console.error('[og] card failed', e); return res.redirect(302, '/og-daily.png') }
    cardCache.set(key, img)
    if (cardCache.size > 300) cardCache.delete(cardCache.keys().next().value)
  }
  res.type(ext === 'jpg' ? 'jpeg' : 'png').set('Cache-Control', 'public, max-age=600').send(img)
})
// The day's starting board as a card (link previews, bot messages). Only
// today's is kept, in memory; an old day is drawn on request and forgotten.
// Never a future day: that would spoil tomorrow's board.
// .jpg: the same card for Telegram inline photos (JPEG only).
const dayImg = { png: null, jpg: null }
app.get('/og/day/:file', (req, res) => {
  const m = /^(\d{1,5})\.(png|jpg)$/.exec(req.params.file)
  const today = dayKey()
  const key = m && keyOfNumber(m[1])
  if (!key || key > today) return res.redirect(302, '/og-daily.png')
  const ext = m[2]
  let img = dayImg[ext]?.key === key ? dayImg[ext].img : null
  if (!img) {
    const spec = key === today ? daily.today() : daily.getSpec(key)
    if (!spec?.board) return res.redirect(302, '/og-daily.png')
    try {
      img = dayCard({ ...spec, number: dayNumber(key) }, { player: dailyPlayer(spec), enemy: dailyEnemy(spec), format: ext === 'jpg' ? 'jpeg' : 'png' })
    } catch (e) { console.error('[og] day card failed', e); return res.redirect(302, '/og-daily.png') }
    if (key === today) dayImg[ext] = { key, img }
  }
  res.type(ext === 'jpg' ? 'jpeg' : 'png').set('Cache-Control', 'public, max-age=3600').send(img)
})
// a missing hashed asset (an old tab after a deploy) is a plain 404, never
// the SPA page cached for a year under that name
app.get('/assets/*', (_req, res) => res.status(404).set('Cache-Control', 'no-store').end())
app.get('*', (_req, res) => res.sendFile(path.join(CLIENT_DIST, 'index.html'), { cacheControl: false }))

const httpServer = createServer(app)
const io = new Server(httpServer, {
  cors: { origin: '*' },
})

// Every client event goes through here. Payloads come straight off the
// wire, so they can be anything — null, a string, an array — and the ack
// callback may be missing or not a function. Destructuring a null payload
// used to throw inside the listener, and an exception there takes the
// whole Node process down: one bad (or malicious) client could kill every
// game on the server. Normalizing here, and catching anything a handler
// throws, protects every current and future event in one place.
function on(socket, event, handler) {
  socket.on(event, (payload, cb) => {
    if (typeof payload === 'function' && cb === undefined) { cb = payload; payload = undefined }
    const data = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}
    const reply = typeof cb === 'function' ? cb : () => {}
    try {
      handler(data, reply)
    } catch (e) {
      console.error(`[${event}] handler failed:`, e)
      reply({ error: 'err.server' })
      socket.emit('game_error', { message: 'err.server' })
    }
  })
}

io.on('connection', (socket) => {
  // Anonymous analytics id from client/src/analytics.js (io auth payload);
  // rooms.js copies it onto the seat this socket takes.
  socket.data.vid = isVid(socket.handshake.auth?.vid) ? socket.handshake.auth.vid : null
  // Declined the stats notice (portal build): no analytics for this visitor.
  if (socket.handshake.auth?.nt) analytics?.optOut(socket.data.vid)
  socket.on('no_track', () => analytics?.optOut(socket.data.vid))

  // ── Lobby browser ────────────────────────────────────────────────────
  // Subscribing returns the current list immediately AND registers for
  // pushes; the client unsubscribes when it leaves the browse screen so
  // idle games in progress aren't fanning out list updates to everyone.
  on(socket, 'list_rooms', (_data, reply) => {
    const list = subscribeLobby(socket)
    if (!socket.data.browse) socket.data.browse = { vid: socket.data.vid, kind: 'browse', roomsSeen: list.length, startedAt: Date.now() }
    reply({ rooms: list })
  })

  on(socket, 'unlist_rooms', () => {
    unsubscribeLobby(socket)
    endBrowse(socket, 'back')
  })

  on(socket, 'create_room', ({ color, name, visibility }, reply) => {
    let res
    try {
      res = createRoom(socket, color, name, { visibility })
    } catch (e) {
      reply({ error: e.message })
      return
    }
    reply(res)
    analytics?.track(socket.data.vid, 'room_create')
    endBrowse(socket, 'created')
    hostWaits.set(res.code, { vid: socket.data.vid, kind: 'host', visibility: res.visibility, startedAt: Date.now(), socketId: socket.id })
    // The creator is now sitting in a room, not browsing — and a new
    // public room just became joinable for everyone who still is.
    unsubscribeLobby(socket)
    broadcastLobbyList(io)
  })

  // A private room against the AI: the bot takes the other seat and the
  // match starts right away (see bot.js).
  on(socket, 'create_bot_room', ({ level, color, name }, reply) => {
    let res
    try {
      res = createBotRoom(io, socket, { level, color, name })
    } catch (e) {
      reply({ error: e.message })
      return
    }
    reply(res)
    unsubscribeLobby(socket)
    endBrowse(socket, 'bot')
  })

  on(socket, 'join_room', ({ code, name }, reply) => {
    // A daily-challenge room is one person's attempt — whoever follows its
    // link gets today's challenge of their own instead (client → /daily).
    if (typeof code === 'string' && getRoomByCode(code.trim().toUpperCase())?.daily) { reply({ error: 'err.dailyRoom' }); return }
    let res
    try {
      res = joinRoom(socket, code, name)
    } catch (e) {
      reply({ error: e.message })
      return
    }
    reply(res)
    analytics?.track(socket.data.vid, 'room_join')
    endBrowse(socket, 'joined')
    endHostWait(res.code, 'joined')
    unsubscribeLobby(socket)

    // Just let both seats know the room is now full — the HOST decides when
    // to actually start (see handleStartMatch / 'start_match' below), so the
    // second player no longer gets snapped straight into the draft. A quick
    // room (a friend followed the invite link of someone searching) starts
    // by itself after a short countdown instead.
    const room = getRoomByCode(socket.data.roomCode)
    if (room) broadcastRoom(io, room)
    if (room?.quick) scheduleQuickStart(io, room)
    // That room just filled up, so it drops out of the browser list.
    broadcastLobbyList(io)
  })

  // "Найти соперника" — see rooms.js's quickMatch.
  on(socket, 'quick_match', ({ name }, reply) => {
    let res
    try {
      res = quickMatch(socket, name)
    } catch (e) {
      reply({ error: e.message })
      return
    }
    const { created, ...publicRes } = res
    reply(publicRes)
    analytics?.track(socket.data.vid, 'quick_search')
    analytics?.track(socket.data.vid, created ? 'room_create' : 'room_join')
    endBrowse(socket, created ? 'created' : 'joined')
    unsubscribeLobby(socket)
    if (created) {
      hostWaits.set(res.code, { vid: socket.data.vid, kind: 'host', visibility: 'quick', startedAt: Date.now(), socketId: socket.id })
      // Nobody was waiting → ping the owners right away (notify.js). Real
      // players leave a lonely search in ~3–5 s, so any delay meant no ping.
      if (notifyEnabled()) {
        notifyAdmins(searchMessage({ name, code: res.code }), { key: socket.data.vid ?? socket.id }).catch(() => {})
      }
    } else {
      endHostWait(res.code, 'joined')
      const room = getRoomByCode(res.code)
      if (room) { broadcastRoom(io, room); scheduleQuickStart(io, room) }
    }
    broadcastLobbyList(io)
  })

  // Reclaim a seat in a match in progress (reload / dropped connection) —
  // see rooms.js's rejoinRoom. Pushes the current match state straight
  // back so the client lands on whatever phase is live right now.
  // Rejoins and replies; throws (via rejoinRoom) when the seat is gone.
  function rejoinAndReply(code, token, reply) {
    const res = rejoinRoom(socket, code, token)
    // The seat's previous socket may still be alive — a duplicated tab
    // carrying the same token, or a dropped connection the server hasn't
    // noticed yet. Only one socket can own a seat: tell the old one it's
    // been replaced instead of leaving two clients both thinking it's theirs.
    const { replacedSocketId, ...publicRes } = res
    const replaced = replacedSocketId && io.sockets.sockets.get(replacedSocketId)
    if (replaced) {
      replaced.leave(publicRes.code)
      replaced.data.roomCode = null
      replaced.emit('seat_taken')
    }
    const room = getRoomByCode(socket.data.roomCode)
    reply({ ...publicRes, daily: !!room?.daily })
    unsubscribeLobby(socket)
    if (!room) return
    broadcastRoom(io, room)
    if (room.match) broadcastMatchTo(io, room)
  }

  on(socket, 'rejoin_room', ({ code, token }, reply) => {
    try {
      rejoinAndReply(code, token, reply)
    } catch (e) {
      reply({ error: e.message })
    }
  })

  // /daily — back into this tab's own room of TODAY's challenge if it still
  // exists (reload, dropped connection), otherwise a fresh attempt. The
  // address stays /daily, so it's also the link people share.
  on(socket, 'daily_enter', ({ name, code, token }, reply) => {
    const spec = daily.today()
    if (!spec) { reply({ error: 'err.dailyNotReady' }); return }
    const mine = typeof code === 'string' && getRoomByCode(code)
    if (mine?.daily?.id === spec.id && typeof token === 'string') {
      try { rejoinAndReply(code, token, reply); return } catch { /* seat gone — start fresh */ }
    }
    // their attempt still running in a room this tab doesn't know (another
    // tab, or they left mid-battle) — back into it
    const live = findDailyRoom(socket.data.vid, spec.id)
    if (live) {
      try { rejoinAndReply(live.code, live.token, reply); return } catch { /* gone — start fresh */ }
    }
    if (!daily.canStart(spec.id, socket.data.vid)) { reply({ error: 'err.dailyDone' }); return }
    let res
    try {
      res = createDailyRoom(io, socket, { name, spec })
    } catch (e) {
      reply({ error: e.message })
      return
    }
    reply({ ...res, daily: true })
    unsubscribeLobby(socket)
    endBrowse(socket, 'bot')
  })

  on(socket, 'start_match', () => handleStartMatch(io, socket))

  on(socket, 'summary_continue', () => handleSummaryContinue(io, socket))
  on(socket, 'draft_pick', (item) => handleDraftPick(io, socket, item))
  on(socket, 'draft_done', () => handleDraftDone(io, socket))

  on(socket, 'move', (move) => handleMove(io, socket, move))
  on(socket, 'play_card', (play) => handlePlayCard(io, socket, play))
  on(socket, 'surrender', () => handleSurrender(io, socket))
  on(socket, 'offer_draw', () => handleOfferDraw(io, socket))
  on(socket, 'answer_draw', (answer) => handleAnswerDraw(io, socket, answer))
  on(socket, 'rematch', () => handleRematch(io, socket))
  on(socket, 'leave_room', () => {
    hostLeaving(socket, 'left')
    leaveRoom(io, socket)
  })

  socket.on('disconnect', () => {
    try { hostLeaving(socket, 'closed'); endBrowse(socket, 'closed') } catch (e) { console.error('[waits]', e) }
    try { handleDisconnect(io, socket) } catch (e) { console.error('[disconnect] handler failed:', e) }
  })
})

httpServer.listen(PORT, () => {
  console.log(`Mischess server listening on http://localhost:${PORT}`)
})

// Hosts stop the container with SIGTERM on every deploy — close the stats DB
// cleanly so the WAL is checkpointed into the main file.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    try { statsDb?.close() } catch {}
    process.exit(0)
  })
}
