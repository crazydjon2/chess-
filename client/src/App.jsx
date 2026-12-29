import { useLang } from './i18n'
import { useState, useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router'
import OnlineApp from './OnlineApp'
import SandboxApp from './SandboxApp'
import PatchNotes from './rendering/PatchNotes'
import Home from './rendering/home/Home'
import MenuLayout from './rendering/MenuLayout'
import PageTransition from './rendering/PageTransition'
import StatsNotice from './rendering/StatsNotice'
import { PATCH_NOTES } from './game/patchNotes'
import { track } from './analytics'
// last on purpose: hover/press feedback overrides the screens' own styles
import './theme/interactions.css'

const PATCH_SEEN_KEY = 'chessplus_patchnotes_seen'
const latestPatchId = PATCH_NOTES[0]?.id ?? null  // no notes yet → no badge

// Same try/catch-and-fall-through pattern as nickname.js — localStorage can
// be unavailable (privacy mode, etc.); worst case the "new patch" badge just
// reappears next visit instead of crashing the menu.
function hasUnseenPatch() {
  try {
    return latestPatchId != null && localStorage.getItem(PATCH_SEEN_KEY) !== latestPatchId
  } catch {
    return false
  }
}

function markPatchSeen() {
  try {
    localStorage.setItem(PATCH_SEEN_KEY, latestPatchId)
  } catch {
    // Ignore — badge just won't stay dismissed across reloads here.
  }
}

// Top-level screen from the URL: / menu, /online room browser, /room/:code
// a room, /sandbox. /online and /room/:code are both the SAME 'online'
// screen — OnlineApp stays mounted (socket and all) while moving between
// browser and room, and does its own inner page transitions there. Any
// unknown path falls back to the menu.
function modeFor(pathname) {
  if (pathname === '/online' || pathname === '/daily' || pathname.startsWith('/room/')) return 'online'
  if (pathname === '/sandbox') return 'sandbox'
  return null
}

// Home's tab from the URL: / the daily, /rating, /play.
function homeTab(pathname) {
  if (pathname === '/rating') return 'rating'
  if (pathname === '/play') return 'play'
  return 'daily'
}

export default function App() {
  useLang() // re-render the whole tree on language switch
  const location = useLocation()
  const navigate = useNavigate()
  const mode = modeFor(location.pathname) // null | 'online' | 'sandbox'
  const [patchNotesOpen, setPatchNotesOpen] = useState(false)

  // Funnel step: reached the online screen (browser or a room via invite link).
  // The daily challenge also lives under 'online' but has its own funnel.
  const dailyPath = location.pathname === '/daily'
  useEffect(() => { if (mode === 'online' && !dailyPath) track('online_open') }, [mode, dailyPath])
  // Which door into it: the "С другом" screen or the AI dialog ("Найти
  // соперника" is counted by the server as quick_search).
  useEffect(() => {
    if (location.pathname !== '/online') return
    if (location.state?.bot) track('bot_open')
    else if (!location.state?.quick) track('friend_open')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key])

  // Old-style invite links (…/?room=KX92F) still work — forwarded to the
  // room's own address.
  useEffect(() => {
    const code = new URLSearchParams(location.search).get('room')
    if (code) navigate(`/room/${code.trim().toUpperCase()}`, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [unseenPatch, setUnseenPatch] = useState(hasUnseenPatch)

  function openPatchNotes() {
    setPatchNotesOpen(true)
    setUnseenPatch(false)
    markPatchSeen()
  }

  // MenuLayout wraps every mode (not just the menu) and is mounted exactly
  // once here — that's what keeps its background/floating pieces from
  // resetting every time `mode` changes. Sandbox/online screens paint
  // their own full-viewport background over it, so it's simply invisible
  // (not absent) whenever those are active.
  return (
    <MenuLayout>
      <PageTransition pageKey={mode ?? 'menu'} noExitSnapshotFor={['sandbox']}>
        {mode === 'online' && <OnlineApp onExit={(to = '/', state) => navigate(to, { replace: !!state, state })} />}
        {mode === 'sandbox' && <SandboxApp onExit={() => navigate('/')} />}
        {mode === null && (
          <>
            {patchNotesOpen && <PatchNotes onClose={() => setPatchNotesOpen(false)} />}
            <Home
              tab={homeTab(location.pathname)}
              onTab={k => {
                if (k === 'rating') track('daily_board_open')
                navigate(k === 'daily' ? '/' : `/${k}`)
              }}
              onPlayDaily={() => navigate('/daily')}
              onQuickMatch={() => navigate('/online', { state: { quick: true, from: '/play' } })}
              onCreate={color => navigate('/online', { state: { create: color, from: '/play' } })}
              onJoin={code => navigate(`/room/${code}`, { state: { from: '/play' } })}
              onPlayBot={(level, color) => navigate('/online', { state: { bot: { level, color }, from: '/play' } })}
              joinError={location.state?.joinError ? location.state : null}
              onOpenPatchNotes={openPatchNotes}
              unseenPatch={unseenPatch}
            />
          </>
        )}
      </PageTransition>
      <StatsNotice />
    </MenuLayout>
  )
}
