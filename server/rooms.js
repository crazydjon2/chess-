import { randomUUID } from 'crypto'
import { createMatch, createDailyMatch, tryOfferDraw, tryAnswerDraw, tryDraftPick, tryDraftDone, draftTimeout, trySummaryContinue, summaryTimeout, applyRoundResult } from './matchEngine.js'
import { tryMove, tryPlayCard } from './gameEngine.js'
import { withRandom, seededRandom } from '../client/src/game/random.js'
import { clockRemaining, isDraftComplete } from '../client/src/game/draftEngine.js'
import { dailyPlayer } from '../client/src/game/daily.js'

// In-memory room registry. No persistence, no reconnection-by-identity —
// good enough for local/LAN play; swap for a real store before a public
// deploy with many concurrent rooms.
const rooms = new Map()

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // no ambiguous 0/O/1/I

// How long a room with a match in progress survives with BOTH players
// disconnected before it's thrown away — long enough to ride out a reload
// or a phone switching apps, short enough that abandoned rooms don't pile
// up in memory forever.
export const ABANDONED_ROOM_MS = 5 * 60 * 1000

// Each seat gets a secret token on create/join (returned only to that
// player, never in publicPlayers) — presenting it again via rejoinRoom
// reclaims the seat from a fresh socket after a reload or a dropped
// connection. Later, a logged-in account can take this token's place.
function newSeat(socket, name) {
  // vid: the anonymous analytics visitor id the socket connected with (see
  // server/analytics.js) — lets game events be credited to that visitor.
  return { socketId: socket.id, connected: true, name: sanitizeName(name), token: randomUUID(), vid: socket.data?.vid ?? null }
}

function generateCode() {
  let code
  do {
    code = Array.from({ length: 5 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('')
  } while (rooms.has(code))
  return code
}

function publicPlayers(room) {
  const pub = (p) => p ? { connected: p.connected, name: p.name, ...(p.botLevel && { botLevel: p.botLevel }) } : null
  return { white: pub(room.players.white), black: pub(room.players.black) }
}

function sanitizeName(name) {
  const trimmed = typeof name === 'string' ? name.trim().slice(0, 20) : ''
  return trimmed || null
}

// Lobby browsing. Sockets sitting on the "play online" screen subscribe to
// this channel and get a fresh list pushed every time the set of joinable
// rooms changes — no polling, and no need for the client to re-request after
// its own create/join.
const LOBBY_CHANNEL = 'lobby-browsers'

export function subscribeLobby(socket) {
  socket.join(LOBBY_CHANNEL)
  return listOpenRooms()
}

export function unsubscribeLobby(socket) {
  socket.leave(LOBBY_CHANNEL)
}

// Only rooms someone can actually walk into: public ones, still in the
// lobby (no match started), with a free seat. Private rooms are reachable
// by code/link only and deliberately never appear here.
export function listOpenRooms() {
  const open = []
  rooms.forEach(room => {
    if (room.visibility !== 'public') return
    if (room.match) return
    const seated = ['white', 'black'].filter(c => room.players[c]?.connected)
    if (seated.length !== 1) return
    const host = room.players[room.host]
    open.push({
      code: room.code,
      hostName: host?.name ?? null,
      hostColor: room.host,
      createdAt: room.createdAt,
    })
  })
  // Newest first — a room that just opened is the one most likely still
  // being watched by someone waiting to play.
  return open.sort((a, b) => b.createdAt - a.createdAt)
}

export function broadcastLobbyList(io) {
  io.to(LOBBY_CHANNEL).emit('lobby_list', { rooms: listOpenRooms() })
}

export function createRoom(socket, wantedColor, name, opts) {
  const { visibility } = opts ?? {}
  // 'random' is resolved right here, once — from then on the room behaves
  // exactly as if the host had picked that color themselves.
  const resolved = wantedColor === 'random' ? (Math.random() < 0.5 ? 'white' : 'black') : wantedColor
  const color = resolved === 'black' ? 'black' : 'white'
  const other = color === 'white' ? 'black' : 'white'
  const code  = generateCode()
  const room = {
    code,
    host: color, // the creator — only they can start the match (see handleStartMatch)
    // 'public' rooms are listed in the lobby browser (see listOpenRooms);
    // 'private' ones are joinable only by their code or invite link.
    visibility: visibility === 'private' ? 'private' : 'public',
    createdAt: Date.now(),
    players: {
      [color]: newSeat(socket, name),
      [other]: null,
    },
    match: null,
    turnTimerHandle: null, // see syncTurnTimer — the active battle-clock AFK timeout, if any
    abandonHandle: null,   // see scheduleAbandonCheck — deletes the room if nobody comes back
  }
  rooms.set(code, room)
  socket.join(code)
  socket.data.roomCode = code
  socket.data.color = color
  return { code, color, host: room.host, visibility: room.visibility, quick: !!room.quick, players: publicPlayers(room), token: room.players[color].token }
}

export function joinRoom(socket, code, name) {
  // Codes travel through invite links and hand-typed fields, so normalize
  // rather than 404 on "  kx92f " — the generated alphabet is uppercase.
  const key = typeof code === 'string' ? code.trim().toUpperCase() : ''
  const room = rooms.get(key)
  if (!room) throw new Error('err.roomNotFound')
  if (room.match) throw new Error('err.roomStarted')
  const openColor = !room.players.white ? 'white' : !room.players.black ? 'black' : null
  if (!openColor) throw new Error('err.roomFull')
  room.players[openColor] = newSeat(socket, name)
  socket.join(key)
  socket.data.roomCode = key
  socket.data.color = openColor
  return { code: key, color: openColor, host: room.host, visibility: room.visibility, quick: !!room.quick, players: publicPlayers(room), token: room.players[openColor].token }
}

// Reclaims a seat in a match in progress from a new socket (page reload,
// dropped connection, phone app switch) — see newSeat. The seat is looked
// up by token rather than color, since colors swap every round.
export function rejoinRoom(socket, code, token) {
  const key = typeof code === 'string' ? code.trim().toUpperCase() : ''
  const room = rooms.get(key)
  if (!room || typeof token !== 'string') throw new Error('err.roomNotFound')
  const color = ['white', 'black'].find(c => room.players[c]?.token === token)
  if (!color) throw new Error('err.notInRoom')
  const previousSocketId = room.players[color].socketId
  room.players[color] = { ...room.players[color], socketId: socket.id, connected: true }
  clearAbandonCheck(room)
  socket.join(key)
  socket.data.roomCode = key
  socket.data.color = color
  return {
    code: key, color, host: room.host, visibility: room.visibility, quick: !!room.quick, players: publicPlayers(room), token,
    // For index.js to evict (see rejoin_room) — never sent to the client.
    replacedSocketId: previousSocketId !== socket.id ? previousSocketId : null,
  }
}

function clearAbandonCheck(room) {
  if (room.abandonHandle) {
    clearTimeout(room.abandonHandle)
    room.abandonHandle = null
  }
}

// Is any PERSON still at the table? (A bot seat is always "connected" — it
// must never keep a room alive on its own.)
function anyHumanConnected(room) {
  return ['white', 'black'].some(c => room.players[c]?.connected && !room.players[c]?.bot)
}
function anyHumanSeated(room) {
  return ['white', 'black'].some(c => room.players[c] && !room.players[c].bot)
}

function deleteRoom(room) {
  // A round still being fought when everyone's gone never reaches
  // applyRoundResult — log it as abandoned so rage-quits show up in stats.
  if (room.match?.phase === 'battle' && room.match.gameState) {
    roundHook?.(room, room.match, { type: 'abandoned' })
    // a daily attempt walked away from for good is a lost attempt
    if (room.daily) try { dailyHooks?.abandon?.(room) } catch (e) { console.error('[daily]', e) }
  }
  clearTurnTimer(room)
  clearAbandonCheck(room)
  if (room.bot?.timer) clearTimeout(room.bot.timer)
  rooms.delete(room.code)
}

// All players gone from a match in progress — give them ABANDONED_ROOM_MS
// to come back (see rejoinRoom, which cancels this), then free the room.
function scheduleAbandonCheck(room) {
  clearAbandonCheck(room)
  room.abandonHandle = setTimeout(() => {
    if (anyHumanConnected(room)) return
    deleteRoom(room)
  }, ABANDONED_ROOM_MS)
}

// AI opponent hook (see bot.js) — told about every broadcast of a bot room
// so it can take its turn. Registered from outside to keep rooms.js free of
// any AI dependency.
let botHook = null
export function setBotHook(fn) { botHook = fn }

// Balance telemetry hook (see stats.js) — told about every round that ends,
// with the match as it stood right before the result was applied.
let roundHook = null
export function setRoundHook(fn) { roundHook = fn }

// Product analytics hook (see analytics.js): (room, eventName) for
// match_start / rematch / round_done / match_done.
let eventHook = null
export function setEventHook(fn) { eventHook = fn }

// Daily challenge results (see server/daily/service.js): (room, match) once
// a daily match is over — match.dailyResult holds the score.
let dailyHook = null
export function setDailyHook(fn) { dailyHook = fn }
// Today's daily spec (server/daily/service.js today()), so "Again" after
// midnight plays the new day instead of replaying yesterday's.
let dailyToday = null
export function setDailySource(fn) { dailyToday = fn }
// Daily attempts (see server/daily/service.js): start(room) when a battle
// begins — false if the day's attempts are used up; canStart(room) before a
// new recruit; abandon(room) when an unfinished battle's room goes away.
let dailyHooks = null
export function setDailyHooks(hooks) { dailyHooks = hooks }

// The live room of this visitor's attempt at the given day, if any — so
// /daily can bring them back to it from any tab.
export function findDailyRoom(vid, dayId) {
  if (!vid) return null
  for (const room of rooms.values()) {
    if (room.daily?.id !== dayId || !room.match || room.match.phase === 'match_over') continue
    const color = ['white', 'black'].find(c => room.players[c] && !room.players[c].bot && room.players[c].vid === vid)
    if (color) return { code: room.code, token: room.players[color].token, phase: room.match.phase }
  }
  return null
}

// What a player may see of the day's spec: the enemy's mines stay hidden
// (only how many), and the validation internals stay on the server.
export function publicDailySpec(spec) {
  if (!spec) return spec
  const { mines, aiScores, attempt, swap, unvalidated, ...rest } = spec
  return { ...rest, mineCount: mines?.length ?? 0 }
}
function emitEvent(room, name) {
  try { eventHook?.(room, name) } catch (e) { console.error('[events]', e) }
}

// `match` is the state right before the result, `next` right after.
function noteRound(room, match, result, next) {
  roundHook?.(room, match, result)
  if (next.dailyResult) {
    try { dailyHook?.(room, next) } catch (e) { console.error('[daily]', e) }
  }
  emitEvent(room, 'round_done')
  if (next.phase === 'match_over') emitEvent(room, 'match_done')
}

// Every round ending goes through here (plus handleAnswerDraw's agreed
// draw), so telemetry sees all of them.
function endRound(room, match, result) {
  const next = applyRoundResult(match, result)
  noteRound(room, match, result, next)
  return next
}

// Tells everyone in the room the current seat state (who's connected, who
// the host is) WITHOUT starting anything — the lobby uses this to show the
// "start" button to the host once both seats are filled, instead of the
// match auto-starting the instant the second player joins (which flashed
// the waiting screen for a frame before yanking everyone into the draft).
export function broadcastRoom(io, room) {
  io.to(room.code).emit('room_update', {
    code: room.code,
    host: room.host,
    visibility: room.visibility,
    quick: !!room.quick,
    startsAt: room.startsAt ?? null,
    players: publicPlayers(room),
  })
}

// "Найти соперника": sit down with whoever has waited longest in an open
// public room, or open a new one and wait. Rooms made this way are `quick`
// — the match starts by itself once both seats are filled (scheduleQuickStart).
export function quickMatch(socket, name) {
  const waiting = listOpenRooms()
    .filter(r => rooms.get(r.code)?.players[rooms.get(r.code).host]?.socketId !== socket.id)
    .sort((a, b) => a.createdAt - b.createdAt)[0]
  if (waiting) {
    const room = rooms.get(waiting.code)
    room.quick = true
    return { ...joinRoom(socket, waiting.code, name), created: false }
  }
  const res = createRoom(socket, 'random', name, { visibility: 'public' })
  rooms.get(res.code).quick = true
  return { ...res, quick: true, created: true }
}

export const QUICK_START_MS = 3000

// Quick rooms skip the host's "Начать": both seats filled → a short
// countdown (startsAt, shown by the client) → the match. Re-checked at the
// end, since either player may have walked out meanwhile.
export function scheduleQuickStart(io, room) {
  if (!room.quick || room.match || !bothConnected(room)) return
  clearTimeout(room.quickStartHandle)
  room.startsAt = Date.now() + QUICK_START_MS
  room.quickStartHandle = setTimeout(() => {
    room.quickStartHandle = null
    room.startsAt = null
    if (rooms.get(room.code) === room && !room.match && bothConnected(room)) startMatch(io, room)
    else if (rooms.get(room.code) === room) broadcastRoom(io, room)
  }, QUICK_START_MS)
  broadcastRoom(io, room)
}

// Only the host, only once both are actually here, only if not already
// going — the client gates the button the same way, this is the
// authoritative backstop.
export function handleStartMatch(io, socket) {
  const room = getRoom(socket)
  if (!room || room.match) return
  if (socket.data.color !== room.host) return
  if (!bothConnected(room)) return
  startMatch(io, room)
}

function getRoom(socket) {
  const code = socket.data.roomCode
  return code ? (rooms.get(code) ?? null) : null
}

export function getRoomByCode(code) {
  return rooms.get(code) ?? null
}

export function bothConnected(room) {
  return !!(room.players.white?.connected && room.players.black?.connected)
}

// smoke_screen hides the caster's own pieces from the opponent within its
// 3x3 zone. The zone itself (location, owner, turns left) stays visible to
// both sides — only the pieces inside are stripped from this viewer's copy
// of the board, and only pieces owned by the zone's owner (a viewer's own
// piece can never end up hidden from themselves).
function redactFog(gameState, viewerColor) {
  const zones = (gameState.fogZones ?? []).filter(z => z.owner !== viewerColor)
  if (zones.length === 0) return gameState.pieces
  const pieces = { ...gameState.pieces }
  zones.forEach(zone => {
    zone.cells.forEach(sq => {
      if (pieces[sq]?.color === zone.owner) delete pieces[sq]
    })
  })
  return pieces
}

// meteor's target square is secret — the caster sees exactly where/when it
// lands (so the client can blink that cell for them), but the opponent only
// ever learns THAT one is inbound and how many turns are left, never the
// square, so they can't simply dodge with certainty.
function redactMeteors(gameState, viewerColor) {
  return (gameState.meteors ?? []).map(m =>
    m.owner === viewerColor ? m : { owner: m.owner, turnsLeft: m.turnsLeft, hidden: true }
  )
}

// freeze mine's square is secret the same way — the owner sees exactly
// where they laid it, the opponent only learns THAT one exists (a
// location-less warning), never where, so stepping on it is a genuine risk
// rather than something to simply route around.
function redactMines(gameState, viewerColor) {
  return (gameState.mines ?? []).map(m =>
    m.owner === viewerColor ? m : { owner: m.owner, hidden: true }
  )
}

// Each battle-log entry (see chess.js's appendLogEntry) carries its own
// snapshot of pieces/meteors/mines at that point in time, redacted through
// the exact same per-viewer rules as the live board — otherwise scrubbing
// history would let a viewer see, after the fact, exactly what a still-live
// fog zone/meteor/mine was hiding from them at the time, defeating the
// whole point of those cards. A card entry's OWN target square gets the
// same treatment `redactLastAction` (below) already gives the live toast:
// meteor/freeze targets are unconditionally secret from the non-caster,
// and any other card's target is secret if it falls inside the caster's
// own fog zone AT THAT TIME (the entry's own snapshot.fogZones, not the
// current live ones). A MOVE entry needs the identical treatment for its
// own from/to squares — redacting the snapshot's pieces alone still left
// the move's plain "e2 → e4" text pointing straight at a square smoke_screen
// was supposed to be hiding, which just told the opponent exactly where the
// mover's piece was anyway.
function redactActionLogEntry(entry, viewerColor) {
  const snapshot = {
    ...entry.snapshot,
    pieces: redactFog(entry.snapshot, viewerColor),
    meteors: redactMeteors(entry.snapshot, viewerColor),
    mines: redactMines(entry.snapshot, viewerColor),
  }
  if (entry.color === viewerColor) {
    return { ...entry, snapshot }
  }
  if (entry.kind === 'move') {
    const inOwnFog = sq => entry.snapshot.fogZones.some(z => z.owner === entry.color && z.cells.includes(sq))
    if (!inOwnFog(entry.to) && !inOwnFog(entry.from)) return { ...entry, snapshot }
    const { from, to, ...rest } = entry
    return { ...rest, hidden: true, snapshot }
  }
  if (entry.kind !== 'card') {
    return { ...entry, snapshot }
  }
  if (entry.cardId === 'meteor' || entry.cardId === 'freeze') {
    const { target, ...rest } = entry
    return { ...rest, hidden: true, snapshot }
  }
  const hiddenByFog = entry.snapshot.fogZones.some(z => z.owner === entry.color && z.cells.includes(entry.target))
  if (!hiddenByFog) return { ...entry, snapshot }
  const { target, ...rest } = entry
  return { ...rest, hidden: true, snapshot }
}

function redactActionLog(gameState, viewerColor) {
  return (gameState.actionLog ?? []).map(entry => redactActionLogEntry(entry, viewerColor))
}

// Same three redactions (pieces/meteors/mines/actionLog) apply to the live
// `match.gameState`. `match.previousGameState` (the just-finished round the
// round-summary screen shows — see matchEngine.js's applyRoundResult) gets
// `revealAll` instead: once a round is over there's no more strategic edge
// left to protect, and the whole point of the summary is showing "here's
// what actually happened" — fog-hidden pieces, meteor/mine squares, and
// battle-log moves/targets all become visible in hindsight.
export function redactGameState(gameState, viewerColor, { revealAll = false } = {}) {
  if (!gameState) return gameState
  if (revealAll) return gameState
  return {
    ...gameState,
    pieces: redactFog(gameState, viewerColor),
    meteors: redactMeteors(gameState, viewerColor),
    mines: redactMines(gameState, viewerColor),
    actionLog: redactActionLog(gameState, viewerColor),
  }
}

// Per-recipient view: never leak the opponent's smoke_screen-covered
// pieces, or their meteors' target squares. Recruit is open — both sides
// see each other's arrangement live, so it goes out as-is. Also tells
// the recipient which color they currently are — this can change between
// rounds (see swapPlayerColors), so the client can't just remember it from
// create_room/join_room and must pick it up fresh from every update.
function viewFor(room, color) {
  const other = color === 'white' ? 'black' : 'white'
  const { match } = room
  if (!match) return { code: room.code, color, players: publicPlayers(room), match: null }

  // Draft picks are live/open information by design now — both sides watch
  // each other's army form in real time (see draftEngine.js's turn-based
  // submitPick), so nothing about match.draft needs redacting here.
  const gameState = redactGameState(match.gameState, color)
  // previousGameState is the JUST-FINISHED round's board — but sides swap
  // (see swapPlayerColors) BEFORE this broadcast goes out, so by the time
  // we're redacting, `color` is already this viewer's NEXT round's color,
  // not the one they actually played the finished round as. Redact with
  // `other` instead — the color they held when that round's secrets (fog
  // zones, meteors, mines) were actually assigned (mirrors OnlineApp.jsx's
  // `previousMyColor={oppColor}`, the client-side half of this same fix).
  const previousGameState = redactGameState(match.previousGameState, other, { revealAll: true })
  return {
    code: room.code,
    color,
    players: publicPlayers(room),
    match: { ...match, gameState, previousGameState, daily: publicDailySpec(match.daily) },
  }
}

// Sides swap every round (see matchEngine.js's applyRoundResult, which swaps
// score keys in lockstep) — this keeps each socket's own color identity in
// sync with what the match now expects from it.
function swapPlayerColors(io, room) {
  const oldWhite = room.players.white
  const oldBlack = room.players.black
  room.players.white = oldBlack
  room.players.black = oldWhite
  const whiteSocket = oldWhite?.socketId && io.sockets.sockets.get(oldWhite.socketId)
  const blackSocket = oldBlack?.socketId && io.sockets.sockets.get(oldBlack.socketId)
  if (whiteSocket) whiteSocket.data.color = 'black'
  if (blackSocket) blackSocket.data.color = 'white'
}

// lastAction can name a card id (card) at a specific square — if that
// square sits inside the actor's OWN active fog zone, that's exactly the
// information gameState.pieces already hides from this viewer, so
// broadcasting it unredacted would leak it straight through the action
// toast instead. Move/capture/bounce actions carry no piece identity to
// begin with (see gameEngine.js's tryMove), so there's nothing to redact
// there — only card play needs this (there's no in-battle shop any more).
function redactLastAction(gameState, lastAction, viewerColor) {
  if (!lastAction || lastAction.color === viewerColor) return lastAction

  // Only the TARGET square is ever secret — which card was cast is not:
  // the opponent already experiences the card being played (a mine
  // triggering, a meteor landing, a zone appearing), so hiding its
  // identity too would just be confusing, not actually secret. meteor's
  // and freeze's targets are secret unconditionally, not just inside fog —
  // the current UI toast never renders a target square anyway (see
  // OnlineApp.jsx), but the wire payload shouldn't carry it regardless of
  // what today's UI happens to display.
  if (lastAction.type === 'card' && (lastAction.cardId === 'meteor' || lastAction.cardId === 'freeze')) {
    return { type: 'card', color: lastAction.color, cardId: lastAction.cardId, hidden: true }
  }

  if (lastAction.type !== 'card') return lastAction
  const hidden = (gameState?.fogZones ?? []).some(z => z.owner === lastAction.color && z.cells.includes(lastAction.target))
  if (!hidden) return lastAction
  return { type: 'card', color: lastAction.color, cardId: lastAction.cardId, hidden: true }
}

// meteorStrikes/mineStrike (see tickMeteors/triggerMine) report detonations
// that just happened — unlike the target square while still armed/in
// flight, the impact itself is never secret, so this goes out unredacted
// and identically to both viewers (it's what drives the shared reveal
// animation).
function broadcastMatch(io, room, lastAction = null, meteorStrikes = [], mineStrike = null) {
  syncTurnTimer(io, room)
  ;['white', 'black'].forEach(color => {
    const player = room.players[color]
    if (!player?.socketId) return
    const redacted = redactLastAction(room.match?.gameState, lastAction, color)
    io.to(player.socketId).emit('match_update', { ...viewFor(room, color), lastAction: redacted, meteorStrikes, mineStrike })
  })
  if (room.bot && botHook) botHook(io, room)
}

// Re-sends the current match state with no action attached — used after a
// rejoin (see index.js's rejoin_room) to land the returning player on the
// live phase.
export function broadcastMatchTo(io, room) {
  broadcastMatch(io, room)
}

// A player's clock (see chess.js's timers) only actually gets charged when
// THEY move — someone who just stops moving entirely (AFK, closed the tab)
// would otherwise never trigger that check at all, since nothing server-side
// is driving the game forward on its own. This is the enforcement for that:
// a real setTimeout, rescheduled after every match mutation (called from
// broadcastMatch, so it's always in sync with whatever just happened),
// that fires a timeout loss for whoever's turn it is if they never act.
//
function syncTurnTimer(io, room) {
  clearTurnTimer(room)
  const { match } = room
  if (match?.phase === 'draft' && match.summaryDeadline) {
    const remainingMs = Math.max(0, match.summaryDeadline - Date.now())
    room.turnTimerHandle = setTimeout(() => handleSummaryTimeout(io, room), remainingMs)
    return
  }
  if (match?.phase === 'draft' && match.draft?.clocks && !isDraftComplete(match.draft)) {
    const color = match.draft.turn
    const remainingMs = Math.max(0, clockRemaining(match.draft, color) * 1000)
    room.turnTimerHandle = setTimeout(() => handleDraftTimeout(io, room), remainingMs)
    return
  }
  const gs = match?.gameState
  if (match?.phase !== 'battle' || !gs?.timers) return
  const remainingMs = Math.max(0, gs.timers[gs.turn] * 1000 - (Date.now() - gs.turnStartedAt))
  room.turnTimerHandle = setTimeout(() => handleTurnTimeout(io, room), remainingMs)
}

function clearTurnTimer(room) {
  if (room.turnTimerHandle) {
    clearTimeout(room.turnTimerHandle)
    room.turnTimerHandle = null
  }
}

function handleTurnTimeout(io, room) {
  const { match } = room
  // Re-check phase/turn — the timer firing doesn't guarantee the state it
  // was scheduled for is still current (a move could have landed in the
  // same tick the timeout was already queued).
  if (match?.phase !== 'battle' || !match.gameState?.timers) return
  const color = match.gameState.turn
  const oppColor = color === 'white' ? 'black' : 'white'
  const newMatch = endRound(room, match, { type: 'timeout', winner: oppColor, loser: color })
  room.match = newMatch
  if (newMatch.phase !== 'match_over') swapPlayerColors(io, room)
  broadcastMatch(io, room, { type: 'timeout', color })
}

export function startMatch(io, room, { rematch = false } = {}) {
  room.matchId = randomUUID()
  if (room.daily) {
    const now = dailyToday?.()
    if (now && now.id !== room.daily.id) {
      // the new day may put the player on the other side
      if (dailyPlayer(now) !== dailyPlayer(room.daily)) swapPlayerColors(io, room)
      room.daily = now
    }
  }
  room.match = room.daily ? createDailyMatch(room.daily) : createMatch()
  emitEvent(room, rematch ? 'rematch' : 'match_start')
  broadcastMatch(io, room)
  // A started room is no longer joinable — drop it from everyone's browser.
  broadcastLobbyList(io)
}

// "Rematch" on the match-over screen: once both seats ask (a bot always
// agrees), a fresh match starts in the same room with the same seats.
export function handleRematch(io, socket) {
  const room = getRoom(socket)
  if (room?.match?.phase !== 'match_over') return
  const color = socket.data.color
  const other = color === 'white' ? 'black' : 'white'
  if (room.daily && dailyHooks?.canStart && !dailyHooks.canStart(room)) { socket.emit('game_error', { message: 'err.dailyDone' }); return }
  const rematch = { white: false, black: false, ...room.match.rematch, [color]: true }
  if (room.players[other]?.bot) rematch[other] = true
  if (rematch.white && rematch.black) { startMatch(io, room, { rematch: true }); return }
  room.match = { ...room.match, rematch }
  broadcastMatch(io, room)
}

export function handleDraftPick(io, socket, item) {
  const room = getRoom(socket)
  if (!room?.match) return
  const res = tryDraftPick(room.match, socket.data.color, item ?? {})
  if (res.error) { socket.emit('game_error', { message: res.error }); return }
  room.match = res.match
  broadcastMatch(io, room)
}

export function handleDraftDone(io, socket) {
  const room = getRoom(socket)
  if (!room?.match) return
  const res = tryDraftDone(room.match, socket.data.color)
  if (res.error) { socket.emit('game_error', { message: res.error }); return }
  // A daily battle is an attempt — refuse it once the day's are used up.
  if (room.daily && room.match.phase === 'draft' && res.match.phase === 'battle' && dailyHooks?.start && !dailyHooks.start(room)) {
    socket.emit('game_error', { message: 'err.dailyDone' })
    return
  }
  room.match = res.match
  broadcastMatch(io, room)
}

// Draft uses the same handle too: the player on turn ran out of their
// draft time bank (see draftEngine.js's clocks), so their draft ends with
// whatever they already bought.
function handleSummaryTimeout(io, room) {
  if (room.match?.phase !== 'draft') return
  room.match = summaryTimeout(room.match)
  broadcastMatch(io, room)
}

export function handleSummaryContinue(io, socket) {
  const room = getRoom(socket)
  if (!room?.match) return
  room.match = trySummaryContinue(room.match, socket.data.color).match
  broadcastMatch(io, room)
}

function handleDraftTimeout(io, room) {
  if (room.match?.phase !== 'draft') return
  room.match = draftTimeout(room.match)
  broadcastMatch(io, room)
}

function applyBattleResult(io, room, res) {
  let match = { ...room.match, gameState: res.gameState }
  if (res.result) {
    match = endRound(room, match, res.result)
    if (match.phase !== 'match_over') swapPlayerColors(io, room)
  }
  room.match = match
}

// Dice for one step of a battle. In the daily challenge they depend only on
// the day and how far the game has got, so the same play always goes the same
// way; elsewhere null = plain random. `what` keeps the bot's thinking
// (bot.js) apart from the real rolls, or it would foresee them.
export function battleDice(match, what) {
  return match.daily ? seededRandom(`${match.daily.id}:${what}:${match.gameState.actionLog.length}`) : null
}

export function handleMove(io, socket, move) {
  const { from, to, promotion } = move ?? {}
  const room = getRoom(socket)
  if (!room?.match?.gameState || room.match.phase !== 'battle') return
  const res = withRandom(battleDice(room.match, 'roll'), () => tryMove(room.match.gameState, socket.data.color, from, to, promotion))
  if (res.error) { socket.emit('game_error', { message: res.error }); return }
  applyBattleResult(io, room, res)
  broadcastMatch(io, room, res.lastAction, res.meteorStrikes, res.mineStrike)
}

export function handlePlayCard(io, socket, play) {
  const { cardId, target } = play ?? {}
  const room = getRoom(socket)
  if (!room?.match?.gameState || room.match.phase !== 'battle') return
  const res = withRandom(battleDice(room.match, 'roll'), () => tryPlayCard(room.match.gameState, socket.data.color, cardId, target))
  if (res.error) { socket.emit('game_error', { message: res.error }); return }
  applyBattleResult(io, room, res)
  broadcastMatch(io, room, res.lastAction)
}

// Surrendering doesn't touch the board/hand at all — it just ends the
// round in the opponent's favor via the normal applyRoundResult path (see
// matchEngine.js), which starts the next round completely fresh either way.
// Allowed at any moment of the battle, on either player's turn.
export function handleSurrender(io, socket) {
  const room = getRoom(socket)
  if (!room?.match?.gameState || room.match.phase !== 'battle') return
  const color = socket.data.color
  const oppColor = color === 'white' ? 'black' : 'white'
  const newMatch = endRound(room, room.match, { type: 'surrender', winner: oppColor, loser: color })
  room.match = newMatch
  if (newMatch.phase !== 'match_over') swapPlayerColors(io, room)
  broadcastMatch(io, room, { type: 'surrender', color })
}

export function handleOfferDraw(io, socket) {
  const room = getRoom(socket)
  if (!room?.match) return
  const color = socket.data.color
  const res = tryOfferDraw(room.match, color)
  if (res.error) { socket.emit('game_error', { message: res.error }); return }
  room.match = res.match
  broadcastMatch(io, room, { type: 'draw_offer', color })
}

export function handleAnswerDraw(io, socket, answer) {
  const { accept } = answer ?? {}
  const room = getRoom(socket)
  if (!room?.match) return
  const color = socket.data.color
  const res = tryAnswerDraw(room.match, color, !!accept)
  if (res.error) { socket.emit('game_error', { message: res.error }); return }
  if (res.ended) noteRound(room, room.match, res.match.lastRoundResult, res.match)
  room.match = res.match
  if (res.ended && room.match.phase !== 'match_over') swapPlayerColors(io, room)
  broadcastMatch(io, room, { type: accept ? 'draw_accepted' : 'draw_declined', color })
}

// A player dropping out of a room that has NO match yet (still in the
// waiting lobby) is not an "opponent left the game" event — it's just the
// seat opening back up. Emitting 'opponent_left' for those used to latch a
// banner flag on the other client that only ever RENDERS on the battle
// screen, so it sat invisible through the whole lobby and then popped
// "Соперник покинул игру" the instant a (new, present!) opponent started
// the game. Lobby departures now free the seat, hand host to whoever's
// still there, and send only room_update; 'opponent_left' fires solely
// when a real match is in progress.
function dropFromLobby(io, room, color) {
  room.players[color] = null
  if (!room.players.white && !room.players.black) {
    clearTurnTimer(room)
    rooms.delete(room.code)
    broadcastLobbyList(io) // room vanished from the browser
    return
  }
  if (room.host === color) {
    room.host = color === 'white' ? 'black' : 'white'
  }
  broadcastRoom(io, room)
  // A seat just freed up (or the host changed) — the room may have become
  // joinable again, or its listed host name changed.
  broadcastLobbyList(io)
}

export function leaveRoom(io, socket) {
  const room = getRoom(socket)
  if (!room) return
  const color = socket.data.color
  socket.leave(room.code)
  socket.data.roomCode = null
  // Not (or no longer) this seat's socket — e.g. it was replaced by a
  // rejoin from another tab — so leaving must not free someone else's seat.
  if (room.players[color]?.socketId !== socket.id) return

  if (!room.match) {
    dropFromLobby(io, room, color)
    return
  }

  // Leaving a daily attempt mid-battle keeps the seat: the battle waits
  // ABANDONED_ROOM_MS for them to come back from the menu (see /daily).
  if (room.daily && room.match.phase === 'battle') {
    room.players[color].connected = false
    if (!anyHumanConnected(room)) scheduleAbandonCheck(room)
    return
  }

  room.players[color] = null
  if (!anyHumanSeated(room)) {
    deleteRoom(room) // nobody left — or only the bot
  } else {
    if (!anyHumanConnected(room)) scheduleAbandonCheck(room)
    io.to(room.code).emit('opponent_left')
    io.to(room.code).emit('room_update', { code: room.code, host: room.host, players: publicPlayers(room) })
  }
}

export function handleDisconnect(io, socket) {
  const room = getRoom(socket)
  if (!room) return
  const color = socket.data.color
  // A stale socket (its seat was already reclaimed by a newer one via
  // rejoinRoom — e.g. a dropped connection the server only noticed late)
  // must not mark the player who's actually back as gone.
  if (room.players[color]?.socketId !== socket.id) return

  if (!room.match) {
    dropFromLobby(io, room, color)
    return
  }

  if (room.players[color]) room.players[color].connected = false
  if (!anyHumanConnected(room)) scheduleAbandonCheck(room)
  io.to(room.code).emit('opponent_left')
  io.to(room.code).emit('room_update', { code: room.code, host: room.host, players: publicPlayers(room) })
}
