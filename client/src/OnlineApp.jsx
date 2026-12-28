import { t, tErr, playerName } from './i18n'
import { useState, useEffect, useReducer, useCallback, useRef } from 'react'
import { useMatch, useNavigate, useLocation } from 'react-router'
import GameView from './rendering/GameView'
import Lobby from './rendering/Lobby'
import RecruitPhase from './rendering/RecruitPhase'
import RoundSummary, { resultLine } from './rendering/RoundSummary'
import ResultModal, { ResultBeat, resultBeat, useRevealAfter } from './rendering/match/ResultModal'
import { BoardIntroKey } from './rendering/board/boardIntro'
import { DiscordNudge } from './rendering/ui/Discord'
import { IS_PORTAL } from './portal'
import { SettingsButton } from './rendering/Settings'
import { IconFlag, IconExit } from './rendering/ui/Icons'
import { Piece } from './skins/Piece'
import PromotionPicker from './rendering/PromotionPicker'
import ConfirmModal from './rendering/ConfirmModal'
import PageTransition from './rendering/PageTransition'
import { getSocket, connectSocket, disconnectSocket, request } from './net/socket'
import { saveSeat, loadSeatToken, loadSeat, clearSeat } from './net/seat'
import { useNickname } from './nickname'
import { getValidTargets } from './game/cards'
import { needsPromotion } from './game/chess'
import { boardModeReducer, IDLE } from './game/boardMode'
import { play } from './sound'
import { track } from './analytics'
import { flashTitle } from './tabAlert'
import { DailyRulesModal, DailyScoreChip, DailyResult, DailyBadge, dailyOpponentName, useDailyMe, attemptNo } from './rendering/daily/Daily'
import { MAX_ATTEMPTS } from './rendering/daily/DailyBits'

const other = color => (color === 'white' ? 'black' : 'white')

// Real multiplayer over Socket.IO — the draft-match game mode: draft ->
// open placement -> battle -> round result -> next round, best of 3.
// The server is fully authoritative; this component just renders whatever
// `match` phase the last `match_update` broadcast said we're in and sends
// requests (draft_pick / draft_done / submit_placement / move / play_card).
// Routing (see App.jsx): /online is the room browser, /room/:code is a
// room — waiting, draft, placement, battle, all of it. Which of those is
// on screen is still the SERVER's match phase, never part of the URL; the
// URL only says which room you're in. Landing on /room/:code (invite link,
// reload) walks into that room — reclaiming your own seat if this browser
// holds one (see net/seat.js), otherwise joining as a new player.
// The daily result's title for a lost attempt: about me, not "Black resigns:
// White wins" (it's me against the day's board).
const DAILY_LOSS = { surrender: 'daily.lossSurrender', king_captured: 'daily.lossKing', elimination: 'daily.lossArmy', checkmate: 'daily.lossKing', timeout: 'daily.lossTime', no_moves: 'daily.lossNoMoves' }
function dailyLossLine(result, myColor) {
  if (result?.winner && result.winner !== myColor && DAILY_LOSS[result.type]) return t(DAILY_LOSS[result.type])
  return resultLine(result)
}

export default function OnlineApp({ onExit }) {
  const navigate = useNavigate()
  // BrowserRouter hands out a new navigate on every location change — the
  // long-lived socket handlers below read it through this ref instead of
  // depending on it (which would tear the socket down on every navigation).
  const navigateRef = useRef(navigate)
  navigateRef.current = navigate
  const urlCode = useMatch('/room/:code')?.params.code?.toUpperCase() ?? null
  // Main menu's "Против ИИ" lands here with the bot dialog open.
  const location = useLocation()
  const openBotOnEnter = location.state?.bot === true
  // Home's "Партия" tab: where leaving goes back to, and a room to make or a
  // bot game to start right away (create / bot carry their settings).
  const exitToRef = useRef(location.state?.from ?? null)
  const autoRef = useRef(
    location.state?.create ? { create: location.state.create }
      : location.state?.bot && typeof location.state.bot === 'object' ? { bot: location.state.bot }
        : null,
  )
  const [autoStarting, setAutoStarting] = useState(!!autoRef.current)
  // Main menu's "Найти соперника" lands here and starts searching at once.
  const quickPendingRef = useRef(!!location.state?.quick)
  // True from that click until we're seated — the waiting screen shows right
  // away instead of flashing the "С другом" menu.
  const [searching, setSearching] = useState(quickPendingRef.current)
  // /daily (the menu tile, or a shared link) opens today's challenge.
  const onDailyPath = location.pathname === '/daily'
  const [dailyLoading, setDailyLoading] = useState(onDailyPath)
  const dailyStartingRef = useRef(false)
  // Set on leaving: the room is gone a beat before the URL leaves /daily,
  // and without it the start effect below would open a fresh attempt.
  const leavingRef = useRef(false)
  const [dailyRulesOpen, setDailyRulesOpen] = useState(false)
  const dailyIntroShownRef = useRef(null)
  const [phase, setPhase]       = useState('menu') // 'menu' | 'waiting' | 'match'
  const [busy, setBusy]         = useState(false)
  const [errorMsg, setErrorMsg] = useState(null)
  const [room, setRoom]         = useState(null)   // { code, color, players }
  const [match, setMatch]       = useState(null)   // per-color redacted match view
  const [opponentLeft, setOpponentLeft] = useState(false)
  // "Остаться" on the opponent-left dialog hides it until they come back and leave again.
  const [oppLeftSeen, setOppLeftSeen] = useState(false)
  useEffect(() => { if (!opponentLeft) setOppLeftSeen(false) }, [opponentLeft])
  // Live list of open public lobbies, pushed by the server while we're on
  // the browse screen (see rooms.js's broadcastLobbyList).
  const [lobbyRooms, setLobbyRooms] = useState([])
  const [roomsLoading, setRoomsLoading] = useState(true)

  const [boardMode, dispatch]           = useReducer(boardModeReducer, IDLE)
  const [lastMoveAnim, setLastMoveAnim] = useState(null)
  const [cardSplash, setCardSplash]     = useState(null) // { cardId, color, ts }
  const [drawConfirm, setDrawConfirm]   = useState(false)
  // Recruit → battle: a short "Бой!" beat instead of a hard swap.
  const [battleIntro, setBattleIntro] = useState(false)
  const prevPhaseRef = useRef(null)
  useEffect(() => {
    const prev = prevPhaseRef.current
    prevPhaseRef.current = match?.phase ?? null
    if (prev === 'draft' && match?.phase === 'battle') {
      setBattleIntro(true)
      const id = setTimeout(() => setBattleIntro(false), 1500)
      return () => clearTimeout(id)
    }
  }, [match?.phase])
  const [meteorStrikeAnim, setMeteorStrikeAnim] = useState(null) // { strikes: [{square, destroyed}], ts }
  const [mineStrikeAnim, setMineStrikeAnim] = useState(null) // { strike: {square, owner}, ts }
  const [pendingPromotion, setPendingPromotion] = useState(null) // { from, to } awaiting a piece choice
  const [surrenderConfirm, setSurrenderConfirm] = useState(false)
  const [leaveConfirm, setLeaveConfirm] = useState(false) // browser "back" pressed mid-match
  // Daily: my attempts today, for the header badge and the confirms.
  const dailyMe = useDailyMe(match?.daily ?? null, `${match?.phase}:${room?.code}`)
  const dailyLog = dailyMe?.board?.day === match?.daily?.id ? dailyMe?.board?.me?.log ?? '' : null
  const [nickname, setNickname] = useNickname()
  const [premove, setPremove] = useState(null) // { from, to } | null
  const premoveRef = useRef(null) // mirrors premove for the socket handler below (avoids a stale closure)
  useEffect(() => { premoveRef.current = premove }, [premove])
  // Which battle-log entry the board is currently displaying — null means
  // "live" (see GameView.jsx's displayGameState). Never carries over: each
  // round is a fresh actionLog (see initialState.js), so a stale index
  // would either point at nothing or, worse, silently land on the wrong
  // round's snapshot.
  const [historyIndex, setHistoryIndex] = useState(null)
  useEffect(() => { setHistoryIndex(null) }, [match?.round])

  // Match-over jingle: win/lose from my perspective, once, when the whole
  // best-of-N finishes. (Per-ROUND win/lose is played by RoundSummary; the
  // final round never shows a RoundSummary — it goes straight to the
  // match-over screen — so that ending is covered here instead.) Keyed on
  // phase so it fires exactly on the transition into match_over.
  // The result waits a beat when the round ended on the board (the last
  // capture plays out first); the jingle comes with it.
  const isMatchOver = match?.phase === 'match_over'
  const [resultShown, skipBeat] = useRevealAfter(isMatchOver, resultBeat(match?.lastRoundResult))
  useEffect(() => {
    if (!isMatchOver || !room?.color) return
    const opp = room.color === 'white' ? 'black' : 'white'
    play(match.scores[room.color] > match.scores[opp] ? 'win' : 'lose')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMatchOver])

  function handleNicknameChange(name) {
    setNickname(name)
  }

  const flashError = useCallback((msg) => {
    setErrorMsg(tErr(msg))
    setTimeout(() => setErrorMsg(null), 3000)
  }, [])

  useEffect(() => {
    const socket = connectSocket()

    socket.on('room_update', (data) => {
      setRoom(prev => (prev ? { ...prev, ...data } : prev))
      // Both seats present again — any latched "opponent left" flag is
      // stale by definition (the server only emits opponent_left during a
      // live match now, but a transient dev-reload/etc could still have
      // latched it earlier; without this it would sit invisible until the
      // battle screen finally rendered it as a bogus banner).
      if (data.players?.white?.connected && data.players?.black?.connected) {
        setOpponentLeft(false)
      }
    })

    socket.on('match_update', ({ match: m, lastAction, meteorStrikes, mineStrike, ...roomInfo }) => {
      setRoom(prev => (prev ? { ...prev, ...roomInfo } : prev))
      setMatch(m)
      dispatch({ type: 'CANCEL' })

      // Fire a queued premove once it's our turn; drop it if we've left battle.
      if (premoveRef.current) {
        if (m.phase === 'battle' && m.gameState.turn === roomInfo.color) {
          const { from, to } = premoveRef.current
          premoveRef.current = null
          setPremove(null)
          getSocket().emit('move', { from, to })
        } else if (m.phase !== 'battle') {
          premoveRef.current = null
          setPremove(null)
        }
      }
      // `hidden: true` means the server redacted this action's TARGET
      // square because it happened inside the actor's own active fog zone
      // (see rooms.js's redactLastAction) — the card itself is still shown
      // (never secret which card was played, only where), so the toast
      // fires exactly the same as a normal card play. Move/capture/bounce
      // actions carry no target-square secrecy at all — `hidden` only ever
      // applies to cards.
      if (lastAction) {
        if (['move', 'capture', 'bounce'].includes(lastAction.type)) {
          setLastMoveAnim({ type: lastAction.type, from: lastAction.from, to: lastAction.to, ts: Date.now() })
          // A capture is "get" if I was the one capturing, "lost" if it was
          // MY piece that just got taken. Plain moves/bounces are "move".
          if (lastAction.type === 'capture') play(lastAction.color === roomInfo.color ? 'get' : 'lost')
          else play('move')
        } else if (lastAction.type === 'draw_declined' && lastAction.color !== roomInfo.color) {
          flashError(t('err.drawDeclined'))
        } else if (lastAction.type === 'card') {
          const ts = Date.now()
          setCardSplash({ cardId: lastAction.cardId, color: lastAction.color, ts })
          setTimeout(() => setCardSplash(s => (s?.ts === ts ? null : s)), 1900)
          play('card')
        }
        // The opponent just acted and the turn passed to us — one gentle
        // "you're up" chime layered after their action's own sound.
        const passedTurn = ['move', 'capture', 'bounce', 'card'].includes(lastAction.type)
        if (passedTurn && m.phase === 'battle' && m.gameState.turn === roomInfo.color && lastAction.color !== roomInfo.color) {
          setTimeout(() => play('yourTurn'), 220)
        }
      }
      // Meteor impacts are never secret (unlike the target square while
      // still in flight) — both players see the same explosion, at the
      // same square, the moment it lands.
      if (meteorStrikes && meteorStrikes.length > 0) {
        { const ts = Date.now(); setMeteorStrikeAnim({ strikes: meteorStrikes, ts })
        setTimeout(() => setMeteorStrikeAnim(a => (a?.ts === ts ? null : a)), 3000) }
      }
      // Mine impacts are never secret either (unlike the square while still
      // armed) — both players see the same reveal, at the same square, the
      // instant it's stepped on.
      if (mineStrike) {
        { const ts = Date.now(); setMineStrikeAnim({ strike: mineStrike, ts })
        setTimeout(() => setMineStrikeAnim(a => (a?.ts === ts ? null : a)), 3300) }
      }
      setPhase('match')
    })

    socket.on('lobby_list', ({ rooms }) => {
      setLobbyRooms(rooms ?? [])
      setRoomsLoading(false)
    })

    socket.on('opponent_left', () => setOpponentLeft(true))
    // socket.io reconnects on its own after a dropped connection, but as a
    // NEW socket the server doesn't know — reclaim the seat right away.
    socket.on('connect', () => {
      if (roomRef.current) enterRef.current(roomRef.current.code)
    })
    // Our seat was reclaimed by another socket holding the same token (a
    // duplicated tab) — see index.js's rejoin_room. This tab is out.
    socket.on('seat_taken', () => {
      flashError(t('err.otherTab'))
      clearSeat()
      resetRoomState()
      navigateRef.current('/online', { replace: true })
    })
    socket.on('game_error', ({ message }) => flashError(message))
    socket.on('connect_error', () => flashError(t('err.connectFailed')))

    return () => {
      socket.off('room_update')
      socket.off('match_update')
      socket.off('lobby_list')
      socket.off('opponent_left')
      socket.off('connect')
      socket.off('seat_taken')
      socket.off('game_error')
      socket.off('connect_error')
      disconnectSocket()
    }
  }, [flashError])

  // Subscribe to the lobby list only while actually browsing — a room in
  // progress has no use for it, and the server would otherwise keep fanning
  // list updates out to every player mid-match.
  useEffect(() => {
    if (phase !== 'menu' || quickPendingRef.current || onDailyPath) {
      getSocket().emit('unlist_rooms')
      return
    }
    let cancelled = false
    setRoomsLoading(true)
    const socket = connectSocket()
    const subscribe = () => {
      request('list_rooms')
        .then(res => { if (!cancelled) { setLobbyRooms(res?.rooms ?? []); setRoomsLoading(false) } })
        .catch(() => { if (!cancelled) setRoomsLoading(false) })
    }
    if (socket.connected) subscribe()
    else socket.once('connect', subscribe)
    // Leaving the menu (incl. back to the main page) ends the server's
    // "browsing the room list" timer — see waits in server/analytics.js.
    return () => { cancelled = true; getSocket().emit('unlist_rooms') }
  }, [phase, onDailyPath])

  // Seated in a room (create/join/rejoin all answer the same shape) — the
  // match itself, if one is running, arrives separately as match_update.
  function seat(res) {
    saveSeat(res.code, res.token)
    setRoom({ code: res.code, color: res.color, host: res.host, visibility: res.visibility, quick: !!res.quick, players: res.players })
    setPhase(prev => (prev === 'match' ? prev : 'waiting'))
    // A daily room lives at /daily — that's the address worth sharing.
    // Already there: leave the history entry alone — the match may have arrived
    // before this reply and put its back-guard on it (see dailyGuard).
    if (res.daily) { if (window.location.pathname !== '/daily') navigate('/daily', { replace: true }) }
    else navigate(`/room/${res.code}`, { replace: urlCode === res.code })
  }

  // "Найти соперника": join whoever is waiting, or open a room and wait.
  async function handleQuick() {
    setBusy(true)
    try {
      seat(await request('quick_match', { name: nickname }))
    } catch (e) {
      flashError(e.message)
      onExit(exitToRef.current ?? '/')
    }
    setSearching(false)
    setBusy(false)
  }
  useEffect(() => {
    if (!quickPendingRef.current || urlCode) return
    const socket = connectSocket()
    const go = () => { quickPendingRef.current = false; handleQuick() }
    if (socket.connected) go()
    else socket.once('connect', go)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const auto = autoRef.current
    if (!auto || urlCode) return
    autoRef.current = null
    const socket = connectSocket()
    const go = async () => {
      if (auto.create) await handleCreate(auto.create, 'private')
      else await handlePlayBot(auto.bot.level, auto.bot.color)
      setAutoStarting(false)
    }
    if (socket.connected) go()
    else socket.once('connect', go)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Someone sat down while we were waiting — a chime, and if this tab is in
  // the background, a blinking title until the player looks again.
  const oppHere = !!(room && room.players?.[other(room.color)]?.connected)
  const oppHereRef = useRef(oppHere)
  useEffect(() => {
    const was = oppHereRef.current
    oppHereRef.current = oppHere
    if (!oppHere || was || phase !== 'waiting') return
    play('win')
    flashTitle(`⚔ ${t('wait.oppFound')}`)
  }, [oppHere, phase])

  // The opponent offered a rematch on the match-over screen — same alert.
  const rematchOffered = !!(match?.phase === 'match_over' && room && match.rematch?.[other(room.color)] && !match.rematch?.[room.color])
  useEffect(() => {
    if (!rematchOffered) return
    play('win')
    flashTitle(`⚔ ${t('online.rematchOffer', { name: playerName(room?.players?.[other(room.color)]) || t('common.opponent') })}`)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rematchOffered])

  async function handleCreate(color, visibility) {
    setBusy(true)
    try {
      seat(await request('create_room', { color, name: nickname, visibility }))
    } catch (e) {
      flashError(e.message)
    }
    setBusy(false)
  }

  // A private room against the AI — the server seats the bot and starts
  // the match straight away (see server/bot.js).
  async function handlePlayBot(level, color) {
    setBusy(true)
    try {
      seat(await request('create_bot_room', { level, color, name: nickname }))
    } catch (e) {
      flashError(e.message)
    }
    setBusy(false)
  }

  // Daily challenge — back into this tab's room of today's challenge, or a
  // fresh bot room on today's board (server: daily_enter).
  async function handleDaily() {
    track('daily_open')
    try {
      seat(await request('daily_enter', { name: nickname, ...loadSeat() }))
    } catch (e) {
      // the loading screen stays up (with the toast) until we're back in the menu
      flashError(e.message)
      setTimeout(onExit, 1500)
    } finally {
      dailyStartingRef.current = false
    }
  }
  // Seated isn't enough — a rejoin replies before its first match_update, and
  // the room's waiting screen must not flash in between.
  useEffect(() => { if (match) setDailyLoading(false) }, [match])

  // /daily has no room code in its URL, so browser back would land on the
  // main menu unasked. During a live daily match an extra history entry sits
  // on top: popping it asks first (and puts it back), like /room/:code does.
  const dailyGuard = !!location.state?.dailyGuard
  const dailyLive = !!match?.daily && phase === 'match' && match.phase !== 'match_over'
  const hadDailyGuardRef = useRef(false)
  useEffect(() => {
    // only losing the guard entry during play is a "back" press
    const popped = hadDailyGuardRef.current && !dailyGuard
    hadDailyGuardRef.current = dailyGuard
    if (!onDailyPath || !dailyLive || dailyGuard) return
    if (popped) setLeaveConfirm(true)
    navigate('/daily', { state: { dailyGuard: true } })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onDailyPath, dailyLive, dailyGuard])
  useEffect(() => {
    if (!onDailyPath || room || dailyStartingRef.current || leavingRef.current) return
    dailyStartingRef.current = true
    setDailyLoading(true)
    const socket = connectSocket()
    if (socket.connected) handleDaily()
    else socket.once('connect', handleDaily)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onDailyPath, room])

  // The day's rules pop up once when its recruit first opens in this room.
  useEffect(() => {
    if (!match?.daily || match.phase !== 'draft' || !room?.code) return
    if (dailyIntroShownRef.current === room.code) return
    dailyIntroShownRef.current = room.code
    // only at the very start of an attempt — not when a reload lands mid-recruit
    if (Object.keys(match.draft?.placed?.[room.color] ?? {}).length > 0) return
    // once a day: on the 2nd–5th attempt it's the same board, already read
    const seenKey = `dailyBrief:${match.daily.id}`
    try { if (localStorage.getItem(seenKey)) return; localStorage.setItem(seenKey, '1') } catch { /* private mode: show it */ }
    setDailyRulesOpen(true)
  }, [match?.daily, match?.phase, room?.code])

  async function handleJoin(code) {
    setBusy(true)
    try {
      seat(await request('join_room', { code, name: nickname }))
    } catch (e) {
      flashError(e.message)
    }
    setBusy(false)
  }

  // Walks into room `code` — reclaiming our own seat if this browser holds
  // one (reload, dropped connection), otherwise joining as a new player
  // (invite link). A room that's gone/full sends us back to the browser.
  const enteringRef = useRef(null)
  async function enterRoom(code) {
    if (enteringRef.current === code) return
    enteringRef.current = code
    const token = loadSeatToken(code)
    try {
      if (token) {
        try {
          seat(await request('rejoin_room', { code, token }))
          return
        } catch {
          clearSeat() // seat's gone (e.g. lobby seats free up on disconnect) — try joining fresh
        }
      }
      track('invite_open') // walking into someone else's room by its link
      seat(await request('join_room', { code, name: nickname }))
    } catch (e) {
      resetRoomState()
      // someone's daily-challenge room: send them to today's challenge instead
      if (e.message === 'err.dailyRoom') { navigate('/daily', { replace: true }); return }
      // typed a code on the home "Партия" tab: back there, the error under the code
      if (exitToRef.current) { onExit(exitToRef.current, { joinError: e.message, code }); return }
      flashError(e.message)
      navigate('/online', { replace: true })
    } finally {
      enteringRef.current = null
    }
  }
  const enterRef = useRef(enterRoom)
  enterRef.current = enterRoom
  const roomRef = useRef(room)
  roomRef.current = room

  // URL -> room, reacting only to the URL actually CHANGING. The router
  // commits a navigation a beat after our own state updates, so right after
  // create/join there's a render where we're already in the room but the
  // URL still says /online (and right after leaving, one where the room is
  // gone but the URL still says /room/:code) — treating those in-between
  // renders as "the user navigated" would leave a room we just made, or
  // walk back into one we just left.
  //   arrived on /room/:code (invite link, reload) and not in it: enter it
  //   moved off our room's URL (browser back): in a live match, ask first
  //   (and put the URL back meanwhile); otherwise just leave.
  const prevUrlCodeRef = useRef(null)
  useEffect(() => {
    const prevUrlCode = prevUrlCodeRef.current
    prevUrlCodeRef.current = urlCode
    if (urlCode && urlCode !== prevUrlCode && room?.code !== urlCode) {
      const socket = connectSocket()
      const go = () => enterRef.current(urlCode)
      if (socket.connected) go()
      else socket.once('connect', go)
      return
    }
    if (room && prevUrlCode === room.code && urlCode !== room.code) {
      const liveMatch = phase === 'match' && match?.phase !== 'match_over'
      if (liveMatch) {
        navigate(`/room/${room.code}`)
        setLeaveConfirm(true)
      } else {
        handleLeave()
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlCode, room?.code])

  function resetRoomState() {
    setPhase('menu')
    setRoom(null)
    setMatch(null)
    setOpponentLeft(false)
    setCardSplash(null)
    setDrawConfirm(false)
    setLastMoveAnim(null)
    setMeteorStrikeAnim(null)
    setPendingPromotion(null)
    setSurrenderConfirm(false)
    setLeaveConfirm(false)
    premoveRef.current = null
    setPremove(null)
    dispatch({ type: 'CANCEL' })
  }

  function handleLeave() {
    leavingRef.current = true
    const wasDaily = !!match?.daily
    const wasQuick = !!room?.quick || searching
    getSocket().emit('leave_room')
    clearSeat()
    resetRoomState()
    // A game started from home goes back there: the daily to its tab, the
    // rest to "Партия".
    if (wasDaily) onExit('/')
    else if (wasQuick || exitToRef.current || urlCode) onExit(exitToRef.current ?? '/play')
  }

  // Transient messages (server rejections, "opponent declined the draw", …)
  // — shown on every screen.
  const toast = errorMsg ? <div className="ui-toast" role="status">{errorMsg}</div> : null

  // ── Daily challenge: its room is on the way ───────────────────────
  if (dailyLoading && (phase !== 'match' || !match)) {
    return (
      <>
        {toast}
        <div className="dl-loading" role="status">{t('daily.loading')}</div>
      </>
    )
  }

  // ── A room/bot game asked for from home: on its way ───────────────
  if (autoStarting && !room) {
    return <>{toast}<div className="dl-loading" role="status" /></>
  }

  // ── Menu / waiting for the second seat — no match yet ─────────────
  if (phase !== 'match' || !room || !match) {
    return (
      <PageTransition pageKey={phase === 'menu' && !searching ? 'online-menu' : 'online-waiting'}>
        <Lobby
          phase={phase === 'menu' && !searching ? 'menu' : 'waiting'}
          room={room ?? (searching ? { quick: true, players: {} } : null)}
          busy={busy}
          errorMsg={errorMsg}
          onCreate={handleCreate}
          onJoin={handleJoin}
          onPlayBot={handlePlayBot}
          onLeave={handleLeave}
          onStart={() => getSocket().emit('start_match')}
          onExit={() => onExit(exitToRef.current ?? '/play')}
          nickname={nickname}
          onNicknameChange={handleNicknameChange}
          rooms={lobbyRooms}
          roomsLoading={roomsLoading}
          openBot={openBotOnEnter}
          onRefresh={() => request('list_rooms').then(res => setLobbyRooms(res?.rooms ?? [])).catch(() => {})}
        />
      </PageTransition>
    )
  }

  const myColor  = room.color
  const oppColor = other(myColor)
  const names = {
    white: playerName(room.players?.white) || t('common.white'),
    black: playerName(room.players?.black) || t('common.black'),
  }
  // Daily challenge: the opponent is "the day's army", never "AI · level".
  const dailyNames = match.daily ? { [oppColor]: dailyOpponentName() } : undefined
  if (dailyNames) Object.assign(names, dailyNames)
  // Recruit, battle and the round summary share one page (same layout, the
  // board stays put); only a new round fades in as a fresh page.
  const gamePageKey = `game-${match.round}`
  // the board builds itself once per round (recruit → battle → result keep it)
  const introKey = `${room.code}:${match.round}`

  // Daily: leaving keeps a started attempt's room a while; recruit costs nothing.
  const dailyAttempt = match.daily ? attemptNo(dailyLog, match.phase) : null
  const leaveModal = leaveConfirm && (
    <ConfirmModal
      icon={<IconExit />}
      tone="danger"
      title={t(match.daily ? 'daily.leaveTitle' : 'online.leaveTitle')}
      message={match.daily
        ? (match.phase === 'draft' ? t('daily.leaveRecruit') : t('daily.leaveBattle', { n: dailyAttempt }))
        : t('online.leaveMsg')}
      confirmLabel={t('common.exit')}
      cancelLabel={t('online.stay')}
      onConfirm={handleLeave}
      onCancel={() => setLeaveConfirm(false)}
    />
  )
  // Battle shows its own banner over the board; recruit and the round
  // summary had nothing, so the one left behind just sat there.
  const oppLeftModal = opponentLeft && !oppLeftSeen && match.phase === 'draft' && (
    <ConfirmModal
      icon={<IconExit />}
      tone="danger"
      title={t('online.opponentLeft')}
      confirmLabel={t('online.leaveToMenu')}
      cancelLabel={t('online.stay')}
      onConfirm={handleLeave}
      onCancel={() => setOppLeftSeen(true)}
    />
  )

  // ── Round-over summary ───────────────────────────────────────────────
  // Server-driven: stays up until the server has registered MY "continue"
  // (or its SUMMARY_MAX_SECONDS cap ran out).
  if (match.phase === 'draft' && match.previousRound != null && match.summaryReady && !match.summaryReady[myColor]) {
    return (
      <>
        {toast}
        <PageTransition pageKey={`game-${match.previousRound}`}>
          <BoardIntroKey.Provider value={`${room.code}:${match.previousRound}`}>
          <RoundSummary
            match={match}
            // Colors swap every round — during the round that just ended,
            // "my" pieces were whatever color I'm NOT playing now.
            previousMyColor={oppColor}
            room={room}
            onContinue={() => getSocket().emit('summary_continue')}
            onExit={() => setLeaveConfirm(true)}
          />
          </BoardIntroKey.Provider>
        </PageTransition>
        {leaveModal}{oppLeftModal}
      </>
    )
  }

  // Daily challenge: the rules card (auto on entry, or from the score chip).
  const dailyRules = match.daily && dailyRulesOpen && (
    <DailyRulesModal
      spec={match.daily}
      // "Start" before the first move of the recruit, "Close" any time later
      startLabel={match.phase === 'draft' && Object.keys(match.draft?.placed?.[myColor] ?? {}).length === 0 ? undefined : t('common.close')}
      onClose={() => setDailyRulesOpen(false)}
    />
  )
  const dailyChip = match.daily && (
    <DailyScoreChip
      spec={match.daily}
      draft={match.draft}
      gameState={match.phase === 'draft' ? null : match.gameState}
      onClick={() => setDailyRulesOpen(true)}
    />
  )

  // ── Recruit (turn-based buying straight onto the board) ─────────────
  if (match.phase === 'draft') {
    return (
      <>
        {toast}
        <PageTransition pageKey={gamePageKey}>
          <BoardIntroKey.Provider value={introKey}>
          <RecruitPhase
            match={match}
            myColor={myColor}
            room={room}
            onPick={(item) => { play('buy'); getSocket().emit('draft_pick', item) }}
            onDone={() => getSocket().emit('draft_done')}
            onExit={() => setLeaveConfirm(true)}
            extraActions={dailyChip}
            roundsToWin={match.daily ? 0 : 2}
            nameOverrides={dailyNames}
            badge={match.daily && <DailyBadge spec={match.daily} phase="draft" log={dailyLog} onClick={() => setDailyRulesOpen(true)} />}
          />
          </BoardIntroKey.Provider>
        </PageTransition>
        {leaveModal}{oppLeftModal}{dailyRules}
      </>
    )
  }

  // ── Battle / match-over ──────────────────────────────────────────────
  const gameState    = match.gameState
  const matchOver    = match.phase === 'match_over'
  const myTurn       = !matchOver && gameState.turn === myColor
  const cardsLocked  = myTurn && gameState.cardPlayedThisTurn
  const drawDisabled = !!gameState.drawOffer || gameState.drawOfferedAt?.[myColor] === (gameState.moveHistory?.length ?? 0)

  function handleMove({ from, to }) {
    if (match.phase !== 'battle' || !myTurn) return
    if (needsPromotion(gameState, from, to)) {
      setPendingPromotion({ from, to })
      return
    }
    getSocket().emit('move', { from, to })
  }

  function handlePromotionPick(promotion) {
    if (!pendingPromotion) return
    getSocket().emit('move', { ...pendingPromotion, promotion })
    setPendingPromotion(null)
  }

  function handleCardSelect(card) {
    if (match.phase !== 'battle' || !myTurn || cardsLocked) return
    play('select')
    if (boardMode.type === 'card_targeting' && boardMode.card.id === card.id) {
      dispatch({ type: 'CANCEL' })
      return
    }
    dispatch({ type: 'PLAY_CARD', card, validTargets: getValidTargets(card.id, gameState, myColor) })
  }

  function handlePlayCard({ card, target }) {
    if (match.phase !== 'battle' || !myTurn || cardsLocked) return
    getSocket().emit('play_card', { cardId: card.id, target })
  }

  const battleActions = match.phase === 'battle' && match.daily ? (
    <>
      {dailyChip}
      <SettingsButton />
      <button className="ui-btn has-lbl danger-text" onClick={() => setSurrenderConfirm(true)} title={t('player.surrender')} data-testid="surrender-btn">
        <span className="bt-flag"><IconFlag size={20} /></span><span className="lbl">{t('online.surrender')}</span>
      </button>
    </>
  ) : match.phase === 'battle' && (
    <>
      <SettingsButton />
      <button className="ui-btn has-lbl" disabled={drawDisabled} onClick={() => setDrawConfirm(true)} title={t('player.offerDraw')} data-testid="draw-btn">
        <span className="bt-half">½</span><span className="lbl">{t('battle.draw')}</span>
      </button>
      <button className="ui-btn has-lbl danger-text" onClick={() => setSurrenderConfirm(true)} title={t('player.surrender')} data-testid="surrender-btn">
        <span className="bt-flag"><IconFlag size={20} /></span><span className="lbl">{t('online.surrender')}</span>
      </button>
    </>
  )

  const outcome = matchOver ? (match.scores[myColor] > match.scores[oppColor] ? 'win' : match.scores[myColor] < match.scores[oppColor] ? 'loss' : 'draw') : null
  const rematch = match.rematch ?? {}

  return (
    <>
      {toast}
      <PageTransition pageKey={gamePageKey}>
        <BoardIntroKey.Provider value={introKey}>
        <GameView
          round={match.daily ? null : match.round}
          boardPattern={match.boardPattern}
          names={names}
          scores={match.scores}
          gameState={gameState}
          boardMode={boardMode}
          dispatch={dispatch}
          lastMoveAnim={lastMoveAnim}
          cardSplash={cardSplash}
          meteorStrikeAnim={meteorStrikeAnim}
          mineStrikeAnim={mineStrikeAnim}
          myColor={myColor}
          flipped={myColor === 'black'}
          // Always your own color (not gated by whose turn it is) so you can
          // select your pieces to queue a premove while waiting.
          boardPlayerColor={matchOver ? 'none' : myColor}
          isMyTurn={myTurn}
          premove={premove}
          onSetPremove={setPremove}
          onClearPremove={() => setPremove(null)}
          onMove={matchOver ? undefined : handleMove}
          onPlayCard={matchOver ? undefined : handlePlayCard}
          draftLog={match.draft?.log ?? []}
          historyIndex={historyIndex}
          onSelectHistory={setHistoryIndex}
          onReturnToLive={() => setHistoryIndex(null)}
          finished={matchOver}
          roundsToWin={match.daily ? 0 : 2}
          badge={match.daily && <DailyBadge spec={match.daily} phase={match.phase} log={dailyLog} onClick={() => setDailyRulesOpen(true)} />}
          intro={battleIntro}
          onBack={matchOver ? handleLeave : () => setLeaveConfirm(true)}
          actions={matchOver ? <SettingsButton /> : battleActions}
          hand={{
            cards: gameState.cards[myColor].hand,
            isActive: myTurn && !cardsLocked,
            selectedCardId: boardMode.type === 'card_targeting' ? boardMode.card.id : null,
            onCardClick: handleCardSelect,
          }}
          boardOverlay={(
            <>
              {match.phase === 'battle' && gameState.drawOffer === oppColor && (
                <div className="mx-banner" role="alertdialog">
                  <span className={`ui-avatar md ${oppColor}`}><Piece type="king" color={oppColor} size={24} center thin /></span>
                  <span className="mx-banner-text">{t('online.drawOffered', { name: names[oppColor] })}</span>
                  <button className="ui-btn" onClick={() => getSocket().emit('answer_draw', { accept: false })}>{t('online.no')}</button>
                  <button className="ui-btn primary" onClick={() => getSocket().emit('answer_draw', { accept: true })} data-testid="draw-accept">{t('online.accept')}</button>
                </div>
              )}
              {opponentLeft && !matchOver && (
                <div className="mx-opp-left">
                  {t('online.opponentLeft')}
                  <button className="ui-btn" onClick={handleLeave}>{t('online.leaveToMenu')}</button>
                </div>
              )}
            </>
          )}
        >
          {pendingPromotion && (
            <PromotionPicker
              color={myColor}
              square={pendingPromotion.to}
              onPick={handlePromotionPick}
              onCancel={() => setPendingPromotion(null)}
            />
          )}
          {drawConfirm && (
            <ConfirmModal
              icon="½"
              tone="accent"
              title={t('online.offerDrawTitle')}
              confirmLabel={t('online.offer')}
              onConfirm={() => { getSocket().emit('offer_draw'); setDrawConfirm(false) }}
              onCancel={() => setDrawConfirm(false)}
            />
          )}
          {surrenderConfirm && (
            <ConfirmModal
              icon={<IconFlag />}
              tone="danger"
              title={t('online.surrenderTitle')}
              message={match.daily ? t(dailyAttempt >= MAX_ATTEMPTS ? 'daily.surrenderLast' : 'daily.surrenderMsg', { n: dailyAttempt }) : undefined}
              cancelLabel={t('online.playOn')}
              confirmLabel={t('online.surrender')}
              onConfirm={() => { getSocket().emit('surrender'); setSurrenderConfirm(false) }}
              onCancel={() => setSurrenderConfirm(false)}
            />
          )}
          {matchOver && !resultShown && (
            <ResultBeat
              text={match.daily ? dailyLossLine(match.lastRoundResult, myColor) : resultLine(match.lastRoundResult)}
              outcome={outcome}
              onSkip={skipBeat}
            />
          )}
          {resultShown && match.daily && match.dailyResult && (
            <DailyResult
              // a fresh fetch of the leaderboard for every finished attempt
              key={room.code + ':' + (match.daily.id) + ':' + (gameState.moveHistory?.length ?? 0) + ':' + (match.lastRoundResult?.type ?? '')}
              spec={match.daily}
              result={match.dailyResult}
              reason={dailyLossLine(match.lastRoundResult, myColor)}
              onAgain={() => getSocket().emit('rematch')}
              onMenu={handleLeave}
            />
          )}
          {resultShown && !match.daily && (
            <ResultModal
              title={t(outcome === 'win' ? 'online.victory' : outcome === 'loss' ? 'online.defeat' : 'summary.drawTitle')}
              reason={resultLine(match.lastRoundResult)}
              outcome={outcome}
              showDots={false}
              me={{ color: myColor, name: names[myColor], score: match.scores[myColor] }}
              opp={{ color: oppColor, name: names[oppColor], score: match.scores[oppColor] }}
              secondary={{ label: t('online.toMenu'), onClick: handleLeave }}
              primary={opponentLeft ? undefined : {
                label: rematch[myColor] ? t('online.rematchSent', { name: names[oppColor] }) : rematch[oppColor] ? t('online.acceptRematch') : t('online.rematch'),
                onClick: () => getSocket().emit('rematch'),
                disabled: !!rematch[myColor],
                pulse: !rematch[myColor] && !!rematch[oppColor],
              }}
              banner={opponentLeft
                ? { tone: 'muted', color: oppColor, text: t('online.opponentLeft') }
                : !rematch[myColor] && rematch[oppColor] ? { tone: 'offer', color: oppColor, text: t('online.rematchOffer', { name: names[oppColor] }) } : null}
              footer={IS_PORTAL ? null : <DiscordNudge />}
            />
          )}
        </GameView>
        </BoardIntroKey.Provider>
      </PageTransition>
      {leaveModal}{dailyRules}
    </>
  )
}
