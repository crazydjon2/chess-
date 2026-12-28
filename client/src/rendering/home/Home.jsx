// The home screen: header (modes, help, streak, news, the rest), and one of
// three tabs — the daily challenge (default), its rating, a regular game.
// Phones get a bottom nav instead of the header's mode switch.
import { useEffect, useRef, useState } from 'react'
import { t } from '../../i18n'
import { useNickname } from '../../nickname'
import Overlay from '../ui/Overlay'
import { IconHelp, IconMegaphone, IconMail, IconSettings, IconPalette, IconClose, IconPodium, IconTrophy, IconBack } from '../ui/Icons'
import { DiscordLink, IconDiscord } from '../ui/Discord'
import { Piece } from '../../skins/Piece'
import HowToPlay from '../HowToPlay'
import Settings, { SettingsButton } from '../Settings'
import { FeedbackButton, FeedbackModal } from '../Feedback'
import NamePlate, { RenameModal, initialOf } from '../NamePlate'
import { Flame } from '../daily/DailyBits'
import { useDailyData } from '../daily/dailyApi'
import { useViewport, layoutOf, isShort } from './homeUtil'
import { StatsContent } from './Stats'
import DailyTab from './DailyTab'
import RatingTab from './RatingTab'
import PlayTab from './PlayTab'
import '../MainMenu.css' // menu icon colours (.mi-svg, .mm-mail)
import './Home.css'

function ModeIcon({ kind, size = 24 }) {
  if (kind === 'rating') return <span className="hm-mi rating" style={{ '--s': `${size}px` }}><IconPodium size={Math.round(size * 0.66)} /></span>
  if (kind === 'daily') return <span className="hm-mi daily" style={{ '--s': `${size}px` }}><IconTrophy size={Math.round(size * 0.74)} /></span>
  return <span className="hm-mi play" style={{ '--s': `${size}px` }}><Piece type="pawn" color="black" size={Math.round(size * 0.8)} center thin /></span>
}

function StreakButton({ streak, open, onClick, btnRef }) {
  return (
    <button ref={btnRef} className={`ui-btn hm-streak-btn${open ? ' open' : ''}`} onClick={onClick} aria-label={t('daily.statsTitle')} title={t('daily.statsTitle')} aria-expanded={open} data-testid="home-streak">
      <Flame size={22} on={streak > 0} /><b>{streak}</b>
    </button>
  )
}

// Desktop: the stats hang under the flame button; elsewhere a sheet.
function StatsPop({ data, onClose, anchor }) {
  const box = useRef(null)
  const [left, setLeft] = useState(null)
  useEffect(() => {
    const place = () => {
      const r = anchor.current?.getBoundingClientRect()
      if (r) setLeft(Math.max(12, Math.min(window.innerWidth - 392, r.left + r.width / 2 - 190)))
    }
    place()
    const close = e => { if (!box.current?.contains(e.target) && !anchor.current?.contains(e.target)) onClose() }
    const esc = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('resize', place)
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', esc)
    return () => { window.removeEventListener('resize', place); window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', esc) }
  }, [anchor, onClose])
  const r = anchor.current?.getBoundingClientRect()
  return (
    <div ref={box} className="hm-pop" role="dialog" aria-label={t('daily.statsTitle')} style={{ left: left ?? 0, top: (r?.bottom ?? 60) + 12, visibility: left == null ? 'hidden' : undefined, '--arrow': r && left != null ? `${r.left + r.width / 2 - left}px` : '50%' }}>
      <StatsContent stats={data?.stats} today={data?.board?.today} todayLog={data?.board?.me?.log} />
    </div>
  )
}

function Sheet({ title, onClose, children, className = '' }) {
  useEffect(() => {
    const esc = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])
  return (
    <Overlay onClose={onClose}>
      <div className={`ui-modal hm-sheet ${className}`} role="dialog" aria-label={title} onClick={e => e.stopPropagation()}>
        <button className="ui-btn icon dl-x" onClick={onClose} aria-label={t('common.close')}><IconClose /></button>
        {children}
      </div>
    </Overlay>
  )
}

// Phone/tablet: the avatar opens everything the desktop header shows.
function ProfileSheet({ stats, onClose, onOpen }) {
  const [nickname] = useNickname()
  const go = what => { onClose(); onOpen(what) }
  return (
    <Sheet title={t('lobby.nickname')} onClose={onClose} className="hm-profile">
      <div className="hm-prof-head">
        <span className="po-me-ini lg">{initialOf(nickname)}</span>
        <span>
          <b>{nickname || t('lobby.player')}</b>
          {stats && <small>{t('daily.profileLine', { streak: stats.streak, best: stats.bestStreak })}</small>}
        </span>
      </div>
      <div className="hm-menu">
        <button onClick={() => go('rename')} data-testid="nick-btn"><span className="hm-menu-ic"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" /></svg></span>{t('home.rename')}</button>
        <DiscordLink className="hm-menu-a" data-testid="menu-discord"><span className="hm-menu-ic"><IconDiscord size={20} /></span>Discord</DiscordLink>
        <button onClick={() => go('mail')} data-testid="feedback-btn"><span className="hm-menu-ic"><IconMail size={22} /></span>{t('feedback.button')}</button>
        <button onClick={() => go('settings')} data-testid="settings-btn"><span className="hm-menu-ic"><IconSettings size={20} /></span>{t('settings.title')}</button>
        <button disabled className="off"><span className="hm-menu-ic"><IconPalette size={22} /></span>{t('home.skinShop')}<span className="hm-soon">{t('menu.soonTag')}</span></button>
      </div>
    </Sheet>
  )
}

const TABS = ['daily', 'rating', 'play']

export default function Home({ tab = 'daily', onTab, onPlayDaily, onQuickMatch, onCreate, onJoin, onPlayBot, joinError, onOpenPatchNotes, unseenPatch }) {
  const vp = useViewport()
  const layout = layoutOf(vp)
  const data = useDailyData(null, { top: 200, stats: true, history: true })
  const [nickname] = useNickname()
  const [help, setHelp] = useState(false)
  const [stats, setStats] = useState(false)
  const [profile, setProfile] = useState(false)
  const [modal, setModal] = useState(null) // 'rename' | 'mail' | 'settings'
  const streakRef = useRef(null)
  const streak = data?.stats?.streak ?? data?.board?.streak ?? 0

  const nav = (
    <nav className="hm-nav" aria-label={t('home.modes')}>
      <button className={tab === 'daily' ? 'on' : ''} onClick={() => onTab('daily')} aria-current={tab === 'daily' ? 'page' : undefined} data-testid="nav-daily"><ModeIcon kind="daily" />{t('daily.title')}</button>
      <button className={tab === 'play' ? 'on' : ''} onClick={() => onTab('play')} aria-current={tab === 'play' ? 'page' : undefined} data-testid="nav-play"><ModeIcon kind="play" />{t('home.game')}</button>
    </nav>
  )

  const streakBtn = <StreakButton btnRef={streakRef} streak={streak} open={stats} onClick={() => setStats(s => !s)} />
  const news = (
    <button className="ui-btn icon hm-news" onClick={onOpenPatchNotes} aria-label={t('menu.whatsNew')} title={t('menu.whatsNew')} data-testid="menu-news">
      <IconMegaphone size={24} />
      {unseenPatch && <span className="mm-dot" aria-label={t('menu.newBadge')} />}
    </button>
  )

  return (
    <div className={`hm ${layout} tab-${tab}${layout !== 'phone' && isShort(vp) ? ' short' : ''}`}>
      <header className="hm-top">
        <h1 className="hm-logo"><b>MIS</b>CHESS</h1>
        {layout !== 'phone' && nav}
        {/* the rating is a page under the daily: an explicit way back */}
        {layout !== 'phone' && tab === 'rating' && (
          <span className="hm-crumb">
            <button className="ui-btn icon hm-back" onClick={() => onTab('daily')} aria-label={t('daily.title')} title={t('daily.title')} data-testid="rating-back"><IconBack size={20} /></button>
            {t('daily.rating')}
          </span>
        )}
        <span className="hm-gap" />
        {layout === 'desk' ? (
          <>
            <button className="hm-textbtn" onClick={() => setHelp(true)} data-testid="menu-howto" aria-label={t('menu.howToPlay')} title={t('menu.howToPlay')}><IconHelp size={20} /><span className="hm-textbtn-l">{t('menu.howToPlay')}</span></button>
            {streakBtn}
            {news}
            <DiscordLink className="ui-btn icon hm-dc" data-testid="menu-discord"><IconDiscord size={22} /></DiscordLink>
            <FeedbackButton className="mm-mail" />
            <SettingsButton />
            <NamePlate />
          </>
        ) : (
          <>
            <button className="ui-btn icon" onClick={() => setHelp(true)} aria-label={t('menu.howToPlay')} data-testid="menu-howto"><IconHelp size={22} /></button>
            {streakBtn}
            {news}
            <button className="hm-avatar" onClick={() => setProfile(true)} aria-label={t('home.profile')} data-testid="home-profile">{initialOf(nickname)}</button>
          </>
        )}
      </header>

      {/* key: every tab switch replays the panels' entrance */}
      <main className="hm-main" key={tab}>
        {tab === 'daily' && <DailyTab data={data} layout={layout} vp={vp} onPlay={onPlayDaily} onOpenRating={() => onTab('rating')} onOpenStats={() => setStats(true)} />}
        {tab === 'rating' && <RatingTab today={data} layout={layout} onPlay={onPlayDaily} />}
        {tab === 'play' && <PlayTab layout={layout} onQuickMatch={onQuickMatch} onCreate={onCreate} onJoin={onJoin} onPlayBot={onPlayBot} joinError={joinError} />}
      </main>

      {layout === 'phone' && (
        <nav className="hm-bottom" aria-label={t('home.modes')}>
          {TABS.map(k => (
            <button key={k} className={tab === k ? 'on' : ''} onClick={() => onTab(k)} aria-current={tab === k ? 'page' : undefined} data-testid={`nav-${k}`}>
              <ModeIcon kind={k} size={30} />
              <span>{t(k === 'daily' ? 'home.tabDaily' : k === 'rating' ? 'daily.rating' : 'home.game')}</span>
            </button>
          ))}
        </nav>
      )}

      {help && <HowToPlay onClose={() => setHelp(false)} />}
      {stats && layout === 'desk' && <StatsPop data={data} anchor={streakRef} onClose={() => setStats(false)} />}
      {stats && layout !== 'desk' && (
        <Sheet title={t('daily.statsTitle')} onClose={() => setStats(false)} className="hm-stats-sheet">
          <StatsContent stats={data?.stats} today={data?.board?.today} todayLog={data?.board?.me?.log} />
        </Sheet>
      )}
      {profile && <ProfileSheet stats={data?.stats} onClose={() => setProfile(false)} onOpen={setModal} />}
      {modal === 'rename' && <RenameModal onClose={() => setModal(null)} />}
      {modal === 'mail' && <FeedbackModal onClose={() => setModal(null)} />}
      {modal === 'settings' && <Settings onClose={() => setModal(null)} />}
    </div>
  )
}
