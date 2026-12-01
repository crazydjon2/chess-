import { t } from '../i18n'
import { useEffect, useState } from 'react'
import { fetchDaily, countdownParts } from './daily/dailyApi'
import HowToPlay from './HowToPlay'
import { SettingsButton } from './Settings'
import NamePlate from './NamePlate'
import { FeedbackButton } from './Feedback'
import { Piece, CardIcon } from '../skins/Piece'
import { IconRobot, IconHelp, IconMegaphone, IconPalette, IconTrophy, IconPodium, IconClock } from './ui/Icons'
import { DailyBoardModal, useCountdown } from './daily/Daily'
import { track } from '../analytics'
import { DiscordLink, IconDiscord } from './ui/Discord'
import './MainMenu.css'

const FAN = [
  { card: 'meteor', r: -15, y: 22 },
  { card: 'freeze', r: -7.5, y: 6 },
  { piece: 'knight', r: 0, y: 0 },
  { card: 'shield', r: 7.5, y: 6 },
  { card: 'barricade', r: 15, y: 22 },
]

// "Испытание дня": a full-width mode tile with one plain line on where I
// stand — keep the streak alive / my streak / my best / it's new.
function DailyTile({ onClick }) {
  const [boardOpen, setBoardOpen] = useState(false)
  const [info, setInfo] = useState(null)
  useEffect(() => {
    let alive = true
    fetchDaily().then(d => { if (alive) setInfo(d) }).catch(() => {})
    return () => { alive = false }
  }, [])
  const b = info?.board
  const me = b?.me
  const playedToday = !!me?.attempts
  const wonToday = me?.best != null
  // time left in today's challenge; a new day → fetch it
  const left = useCountdown(info?.nextInMs ?? null)
  const over = left != null && left <= 0
  useEffect(() => {
    if (!over) return
    let alive = true
    fetchDaily().then(d => { if (alive) setInfo(d) }).catch(() => {})
    return () => { alive = false }
  }, [over])
  const tl = left != null && !over ? countdownParts(left) : null
  const streak = b?.streak ?? 0
  // the streak (days won in a row) sits on the leaderboard button — the line says what to do
  let sub = t('daily.newToday')
  let hot = true
  if (!wonToday && streak > 0) sub = t('daily.keepStreak', { n: streak })
  else if (me?.best != null) { sub = `${me.best} ${t('daily.capPoints')}${me.rank ? ` · #${me.rank}` : ''}`; hot = false }
  else if (playedToday) { sub = t('daily.notCleared'); hot = false }
  return (
    <>
      {/* the tilt lives on the wrapper so the tile and its button move as one */}
      <div className="mm-daily-wrap" data-tilt>
        <button className="mm-tile mode daily" onClick={onClick} data-testid="menu-daily">
          <span className="mm-mode-art daily"><IconTrophy /></span>
          <span className="mm-daily-text">
            <span className="mm-daily-head">
              <span className="mm-tile-title">{t('daily.title')}</span>
              {b && !playedToday && <span className="mm-new">{t('menu.newBadge')}</span>}
            </span>
            <span className={`mm-daily-sub${hot ? ' hot' : ''}`}>
              <span className="mm-daily-msg">{info ? sub : ' '}</span>
              {tl && (
                <span className="mm-daily-time" title={t('daily.next', { time: t('daily.hm', tl) })} data-testid="menu-daily-time">
                  <IconClock size={14} />{tl.h > 0 ? t('daily.hShort', tl) : t('daily.mShort', tl)}
                </span>
              )}
            </span>
          </span>
        </button>
        <button className="mm-daily-board" onClick={() => { track('daily_board_open'); setBoardOpen(true) }} aria-label={t('daily.rating')} title={t('daily.rating')} data-testid="menu-daily-board">
          <IconPodium size={24} />
          {streak > 0 && <span className="mm-daily-streak" data-testid="menu-daily-streak">🔥{streak}</span>}
        </button>
      </div>
      {boardOpen && <DailyBoardModal onClose={() => setBoardOpen(false)} onPlay={() => { setBoardOpen(false); onClick() }} />}
    </>
  )
}

// Sandbox has no menu button — it's the dev/test page at /sandbox.
export default function MainMenu({ onQuickMatch, onPlayOnline, onPlayBot, onDaily, onOpenPatchNotes, unseenPatch }) {
  const [howToPlayOpen, setHowToPlayOpen] = useState(false)

  return (
    <div className="mm-screen">
      {howToPlayOpen && <HowToPlay onClose={() => setHowToPlayOpen(false)} />}
      <div className="mm-top">
        <NamePlate />
        <button className="ui-btn icon mm-news" onClick={onOpenPatchNotes} aria-label={t('menu.whatsNew')} title={t('menu.whatsNew')} data-testid="menu-news">
          <IconMegaphone size={26} />
          {unseenPatch && <span className="mm-dot" aria-label={t('menu.newBadge')} />}
        </button>
        <FeedbackButton className="mm-mail" />
        <SettingsButton />
      </div>

      <div className="mm-center">
        <h1 className="mm-logo"><b>MIS</b>CHESS</h1>

        <div className="mm-fan" aria-hidden="true">
          {FAN.map((f, i) => (
            <span key={i} className="mm-fan-card" style={{ '--r': `${f.r}deg`, '--y': `${f.y}px`, '--i': i, zIndex: 10 - Math.abs(i - 2) }}>
              {f.card
                ? <CardIcon id={f.card} size={68} radius={10} iconScale={0.5} className="mm-fan-art" />
                : <span className="mm-fan-art light"><Piece type={f.piece} color="black" size={60} center /></span>}
            </span>
          ))}
        </div>

        <div className="mm-buttons">
          <button className="mm-tile hero" data-tilt onClick={onQuickMatch} data-testid="menu-quick">
            <span className="mm-tile-title">{t('menu.findOpponent')}</span>
            <span className="mm-hero-art">
              <Piece type="pawn" color="white" size={72} center />
              <Piece type="pawn" color="black" size={72} center />
            </span>
          </button>

          <DailyTile onClick={onDaily} />

          <div className="mm-row">
            <button className="mm-tile mode" data-tilt onClick={onPlayOnline} data-testid="menu-online">
              <span className="mm-mode-art friend">
                <Piece type="king" color="white" size={44} center />
                <Piece type="king" color="black" size={44} center />
              </span>
              <span className="mm-tile-title">{t('menu.playFriend')}</span>
            </button>
            <button className="mm-tile mode" data-tilt onClick={onPlayBot} data-testid="menu-bot">
              <span className="mm-mode-art bot"><IconRobot /></span>
              <span className="mm-tile-title">{t('menu.vsBot')}</span>
            </button>
          </div>

          <div className="mm-row minor-row">
            <button className="mm-minor" onClick={() => setHowToPlayOpen(true)} data-testid="menu-howto">
              <span className="mm-mi help"><IconHelp /></span>{t('menu.howToPlay')}
            </button>
            <DiscordLink className="mm-minor" data-testid="menu-discord">
              <span className="mm-mi discord"><IconDiscord /></span>Discord
            </DiscordLink>
            <button className="mm-minor off" disabled title={t('menu.soon')}>
              <span className="mm-mi skins"><IconPalette /></span>{t('menu.skins')}
              <span className="mm-soon">{t('menu.soonTag')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
