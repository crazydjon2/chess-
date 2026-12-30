// Small pieces shared by the daily's home, rating and in-game screens:
// attempt squares, player avatars, medals, a win's points by source, sharing.
import { useState } from 'react'
import { t } from '../../i18n'
import { track } from '../../analytics'
import { attemptEmoji } from './dailyApi'
import { IS_PORTAL } from '../../portal'
import { IN_TELEGRAM, appLink, shareToChat, shareCard, canStory, shareStory } from '../../telegram'

export const MAX_ATTEMPTS = 5
// The address that always opens today's challenge (App.jsx route /daily).
export const DAILY_URL = 'https://mischess.com/daily'
// share links: /d/<n> redirects to /daily tagged utm_source=daily_share
const SHORT_URL = 'mischess.com/d'

// Five squares, one per attempt: won (green ✓), lost (red ✕), being played
// (gold outline), still free (empty). `log` is the server's 'w'/'x'/'n' string.
export function Attempts({ log = '', max = MAX_ATTEMPTS, size = 'md', live = true, className = '' }) {
  const cells = [...log.padEnd(max, '.')].slice(0, max)
  return (
    <span className={`dl-att ${size} ${className}`} role="img" aria-label={t('daily.attemptsAria', { used: log.length, max })}>
      {cells.map((c, i) => {
        const k = c === 'w' ? 'w' : c === 'x' || (c === 'n' && !live) ? 'x' : c === 'n' ? 'n' : 'e'
        return (
          <i key={i} className={k}>
            {k === 'w' && <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>}
            {k === 'x' && <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" /></svg>}
          </i>
        )
      })}
    </span>
  )
}

const PAL = ['#F2B544', '#8FA35A', '#7CC6E0', '#A77BC8', '#C98B5A', '#E0614A', '#6C7FD2', '#D9D2C8']
// Rooky's rows (the AI's own runs of the day) wear the mascot instead of a letter.
export function Avatar({ name, size = 32, bot = false }) {
  if (bot) return <img className="dl-av bot" src={`${import.meta.env.BASE_URL}rooky.webp`} alt="" width={size} height={size} style={{ width: size, height: size, borderRadius: Math.round(size * 0.26) }} />
  const n = name || '?'
  const bg = PAL[[...n].reduce((a, c) => a + c.charCodeAt(0), 0) % PAL.length]
  return (
    <span className="dl-av" style={{ width: size, height: size, background: bg, fontSize: Math.round(size * 0.44), borderRadius: Math.round(size * 0.26) }} aria-hidden="true">
      {[...n.trim()][0]?.toUpperCase() ?? '?'}
    </span>
  )
}

// 1–3 as gold/silver/bronze coins, the rest a plain number.
export function Medal({ rank, size = 26 }) {
  if (rank > 3) return <span className="dl-rk">{rank}</span>
  return <span className={`dl-medal m${rank}`} style={{ width: size, height: size, fontSize: Math.round(size * 0.55) }}>{rank}</span>
}

// The daily's score icons, drawn like the menu and card icons: a face with
// its shade on the right, a thick dark outline, a light glint.
const LINE = '#16141F'
const SW = { stroke: LINE, strokeWidth: 3, strokeLinejoin: 'round', strokeLinecap: 'round' }

export function IconCoin({ size = 18 }) {
  return (
    <svg className="dl-ico coin" width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <circle cx="24" cy="24" r="19" fill="#F2B544" />
      <path d="M24 5 A19 19 0 0 1 24 43 A26 26 0 0 0 24 5 Z" fill="#D99A2B" />
      <circle cx="24" cy="24" r="12.5" fill="none" stroke="#B07A18" strokeWidth="2.6" />
      <path d="M12.5 20 A12.5 12.5 0 0 1 19 12.5" fill="none" stroke="#FFF1BF" strokeWidth="3.2" strokeLinecap="round" />
      <circle cx="24" cy="24" r="19" fill="none" {...SW} />
    </svg>
  )
}

// Taken pieces: a sword, blade up to the right.
export function IconSword({ size = 18 }) {
  return (
    <svg className="dl-ico sword" width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <g transform="rotate(45 24 24)">
        <path d="M24 2 L28.5 7 V30 H19.5 V7 Z" fill="#FFFFFF" />
        <path d="M24 2 L28.5 7 V30 H24 Z" fill="#D8D2E4" />
        <path d="M24 2 L28.5 7 V30 H19.5 V7 Z" fill="none" {...SW} />
        <rect x="21" y="34" width="6" height="8" rx="1.5" fill="#8A5A3C" {...SW} strokeWidth="2.6" />
        <rect x="12.5" y="29" width="23" height="5.5" rx="2.5" fill="#F2B544" {...SW} />
        <circle cx="24" cy="44" r="3.2" fill="#F2B544" {...SW} strokeWidth="2.6" />
      </g>
    </svg>
  )
}

// Speed (a win in few moves): a stopwatch with its run in gold.
export function IconStopwatch({ size = 18 }) {
  return (
    <svg className="dl-ico watch" width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <rect x="20" y="3.5" width="8" height="5" rx="1.8" fill="#F2B544" {...SW} strokeWidth="2.6" />
      <path d="M22.5 8.5 V11.5 M25.5 8.5 V11.5" fill="none" {...SW} strokeWidth="2.6" />
      <path d="M35.5 11.5 L39 15" fill="none" {...SW} strokeWidth="4" />
      <circle cx="24" cy="27.5" r="16.5" fill="#FFFFFF" />
      <path d="M24 11 A16.5 16.5 0 0 1 24 44 A23 23 0 0 0 24 11 Z" fill="#D8D2E4" />
      <path d="M24 27.5 V16 A11.5 11.5 0 0 1 34 21.8 Z" fill="#F2B544" />
      <circle cx="24" cy="27.5" r="16.5" fill="none" {...SW} />
      <path d="M24 27.5 V16" fill="none" {...SW} strokeWidth="2.8" />
      <circle cx="24" cy="27.5" r="2.6" fill={LINE} />
    </svg>
  )
}

// "🪙 12  ♕ +45  ⚡ +30" — a win's points by source.
export function ScoreFacts({ parts, enemy: _enemy = 'white', size = 14, showTaken = true, className = '' }) {
  if (!parts) return null
  return (
    <span className={`dl-facts ${className}`} style={{ '--fs': `${size}px` }}>
      <span title={t('daily.partLeft')}><IconCoin size={size + 2} />{parts.left}</span>
      {showTaken && <span title={t('daily.partTaken')}><IconSword size={size + 2} />+{parts.taken}</span>}
      <span title={t('daily.partSpeed')}><IconStopwatch size={size + 2} />+{parts.speed}</span>
    </span>
  )
}

// The streak's flame, drawn like the menu icons; grey when there's no streak.
export function Flame({ size = 40, on }) {
  return (
    <svg className={`dl-flame${on ? ' on' : ''}`} width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <path d="M24 3.5 C27 11 37.5 16 37.5 29 A13.5 13.5 0 0 1 10.5 29 C10.5 21.5 14.5 17 17.5 12.5 C18.5 17.5 20.5 20 23 20.5 C22.5 14 22 9 24 3.5 Z" className="fl-out" stroke="#16141F" strokeWidth="3" strokeLinejoin="round" />
      <path d="M24 23 C26.5 27.5 31 29.5 31 34.5 A7 7 0 0 1 17 34.5 C17 30 21.5 28 24 23 Z" className="fl-in" />
    </svg>
  )
}

export function IconShare({ size = 22 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 15V3M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
    </svg>
  )
}

async function shareText(text) {
  const touch = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches
  if (touch && navigator.share) {
    try { await navigator.share({ text }); return 'shared' } catch (e) { if (e?.name === 'AbortError') return null }
  }
  try { await navigator.clipboard.writeText(text); return 'copied' } catch { return null }
}

// The share text for day #number, Wordle-style: the attempt row, my best and
// place if I have them, else an invite. The day number goes into the link so
// every day is a new URL for messengers — they cache link previews per URL.
export function shareLines({ number, log, best, rank, finishers, streak, code }) {
  // Wordle-style "k/5": the attempt that first won, else X.
  const first = (log ?? '').indexOf('w')
  const tries = log ? ` ${first >= 0 ? first + 1 : 'X'}/5` : ''
  const head = `${t('daily.shareHead', { n: number })}${tries}`
  const row = log ? attemptEmoji(log) : ''
  const tail = best != null
    ? t('daily.shareScore', { score: best, rank, n: finishers })
    : log ? t('daily.shareNotYet') : t('daily.shareInvite2')
  const fire = streak > 1 ? ` · 🔥${streak}` : ''
  // with a result, the link carries my code: its preview shows my score
  const link = `${SHORT_URL}/${number}${log && code ? `/${code}` : ''}`
  // on a portal the link would point at the playable copy on mischess.com;
  // in Telegram it opens the Mini App instead (shareToChat adds it)
  return [head, row, `${tail}${fire}`, IS_PORTAL ? '' : link].filter(Boolean).join('\n')
}

// "Kirill: 140 pts. Beat it!" — the friend whose link brought me here.
export function ChallengeLine({ ch, score = null }) {
  if (!ch) return null
  const name = ch.name || t('daily.aFriend')
  const beaten = score != null && (ch.best == null || score > ch.best)
  const text = beaten ? t('daily.vsBeaten', { name, score: ch.best ?? '—' })
    : ch.best != null ? t('daily.vsScore', { name, score: ch.best }) : t('daily.vsNoWin', { name })
  return <div className={`dl-vs${beaten ? ' won' : ''}`} data-testid="daily-vs"><span aria-hidden="true">{beaten ? '🏆' : '🎯'}</span>{text}</div>
}

export function ShareButton({ info, where, className = 'ui-btn', label, icon = true, iconOnly = false }) {
  const [copied, setCopied] = useState(false)
  async function onClick() {
    track('daily_share')
    const code = info.log ? info.code : null
    if (IN_TELEGRAM && (await shareCard({ number: info.number, code, text: shareLines(info) }) || shareToChat(shareLines(info), appLink(info.number, code)))) return
    if (await shareText(shareLines(info)) === 'copied') {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    }
  }
  const text = copied ? t('daily.copied') : (label ?? t('daily.share'))
  return (
    <button className={className} onClick={onClick} data-testid={`daily-share-${where}`} aria-label={iconOnly ? text : undefined} title={iconOnly ? text : undefined}>
      {icon && <IconShare size={iconOnly ? 24 : 20} />}
      {iconOnly ? (copied ? <span className="dl-copied-pop">{text}</span> : null) : <span>{text}</span>}
    </button>
  )
}

// Telegram only: the same result as a Telegram story.
export function StoryButton({ info, className = 'ui-btn' }) {
  if (!canStory()) return null
  const code = info.log ? info.code : null
  const text = shareLines(info).split('\n').slice(0, 2).join('\n')
  return (
    <button className={className} onClick={() => { track('daily_story'); shareStory({ number: info.number, code, text }) }} data-testid="daily-story">
      <span>{t('daily.story')}</span>
    </button>
  )
}

// "AI" after Rooky's name: not a player.
export function BotTag() {
  return <span className="dl-bot">AI</span>
}
