// Home tab "Испытание": the day's card (board + conditions + how it's
// scored), my day (attempt squares, best, the button), today's standings.
import { useState, useSyncExternalStore } from 'react'
import { t, tn } from '../../i18n'
import { MiniBoard, DayHead, DayConditions, ScoreFormula, ScoreRules, HelpTip, DailyRulesModal, useCountdown, leftLine } from '../daily/Daily'
import { Attempts, Avatar, BotTag, Medal, ShareButton, IconShare, Flame } from '../daily/DailyBits'
import { clockParts } from '../daily/dailyApi'
import { IconChevron, IconPodium, IconBell } from '../ui/Icons'
import { IN_TELEGRAM, getRemind, subscribeRemind, toggleRemind } from '../../telegram'
import { dayState, nearMe, nextUp, isShort } from './homeUtil'
import { StreakWeekRow, StatTiles } from './Stats'

// Telegram only: the bot's daily reminder switch, next to the new-board countdown.
function RemindBell() {
  const on = useSyncExternalStore(subscribeRemind, getRemind, () => null)
  if (!IN_TELEGRAM || on == null) return null
  const label = t(on ? 'daily.remindOn' : 'daily.remindOff')
  return (
    <button type="button" className={`hm-bell${on ? ' on' : ''}`} onClick={toggleRemind} title={label} aria-label={label} aria-pressed={on} data-testid="home-remind">
      <IconBell size={16} off={!on} />
    </button>
  )
}

// An hourglass whose sand runs out, then it flips (CSS, every 6 s).
function Hourglass({ size = 18 }) {
  return (
    <svg className="hm-hg" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path className="hm-hg-glass" d="M6 3h12M6 21h12M7 3c0 5 5 6 5 9s-5 4-5 9M17 3c0 5-5 6-5 9s5 4 5 9" />
      <path className="hm-hg-top" d="M8.6 7h6.8c-.6 1.6-3.4 2.8-3.4 4.2C12 9.8 9.2 8.6 8.6 7z" />
      <path className="hm-hg-bot" d="M7.8 20c.4-2.6 4.2-3.6 4.2-5.6 0 2 3.8 3 4.2 5.6z" />
    </svg>
  )
}

// Time to the next board: the hourglass, then h / mm / ss on chunky tiles;
// the seconds tile ticks. Gold once less than an hour is left.
export function Countdown({ ms, label = t('daily.newBoardIn'), className = '' }) {
  const left = useCountdown(ms ?? null)
  if (left == null) return null
  const text = clockParts(left)
  if (className.includes('inline')) return <b className="hm-timer inline">{text}</b>
  const [h, m, s] = text.split(':')
  return (
    <div className={`hm-timer ${left < 3600000 ? 'soon ' : ''}${className}`} role="timer" aria-label={`${label || ''} ${text}`}>
      {label && <small>{label}</small>}
      <span className="hm-clock" aria-hidden="true">
        <span className="hm-clock-ic"><Hourglass /></span>
        <b>{h}</b><i>:</i><b>{m}</b><i>:</i><b key={s} className="s">{s}</b>
      </span>
    </div>
  )
}

// The board cell for the day's card: as big as the layout allows.
// Desktop/tablet: the board sits in a fixed square box sized for the
// biggest board (8×8), so the card keeps its height from day to day; smaller
// boards get bigger cells. Phone: the same, with the board on top.
const BOX_N = 8
function boxFor(layout, vp) {
  // phone: the board leads the card, centred above the conditions
  if (layout === 'phone') return Math.max(200, Math.min(vp.w - 60, Math.round(vp.h * 0.36), 300))
  if (layout === 'short') return Math.max(150, Math.min(vp.h - 215, Math.round(vp.w * 0.34), 320))
  if (layout === 'tab') {
    const byW = Math.floor((vp.w - 48 - 40 - 360) / BOX_N)
    const byH = Math.floor((vp.h - 650) / BOX_N)
    return BOX_N * Math.max(24, Math.min(54, byW, byH))
  }
  const byH = Math.floor((vp.h - 310) / BOX_N)
  const byW = Math.floor((Math.min(vp.w - 64, 1500) * 0.62 - 380) / BOX_N)
  return BOX_N * Math.max(30, Math.min(58, byH, byW))
}
function cellFor(layout, vp, spec, box) {
  return Math.floor(box / Math.max(spec.board.cols, spec.board.rows))
}

// The day's colour, from the menu tiles' palette, turning with the number.
const DAY_COLORS = ['var(--c-tile-daily)', 'var(--c-tile-help)', 'var(--c-tile-bot)', 'var(--c-tile-sandbox)', '#6C7FD2', 'var(--c-tile-news)']
const dayColor = n => DAY_COLORS[(((n ?? 0) % DAY_COLORS.length) + DAY_COLORS.length) % DAY_COLORS.length]

const MAX_MODS = 3
const tallest = spec => spec.mods.length >= MAX_MODS || !spec.mods.length ? spec
  : { ...spec, mods: [...spec.mods, ...Array(MAX_MODS - spec.mods.length).fill(spec.mods[0])] }

function DaySide({ spec }) {
  return (
    <>
      <DayConditions spec={spec} />
      {/* the "?" sits by the caption: the formula row needs its full width */}
      <div className="dl-cap hm-formula-head">{t('daily.pointsForWin')}<HelpTip title={t('daily.howScored')}><ScoreRules spec={spec} /></HelpTip></div>
      <div className="hm-formula">
        <ScoreFormula spec={spec} />
      </div>
    </>
  )
}

function DayCard({ data, layout, vp, onRules }) {
  const spec = data.spec
  const phone = layout === 'phone'
  const short = layout === 'short'
  const compact = phone || short
  const box = boxFor(layout, vp)
  const cell = cellFor(layout, vp, spec, box)
  return (
    <section className={`hm-panel hm-day ${layout}`} style={{ '--day-c': dayColor(spec.number) }} data-testid="home-day">
      <DayHead spec={spec} short={compact} right={compact ? null : <span className="hm-head-right"><Countdown ms={data.nextInMs} /><RemindBell /></span>}
        sub={compact ? <span className="hm-head-clock"> · <Hourglass size={13} /><Countdown ms={data.nextInMs} label={false} className="inline" /><RemindBell /></span> : null} />
      <div className="hm-day-body">
        <div className="hm-day-board" style={{ width: box, height: box }}>
          <MiniBoard spec={spec} cell={cell} />
        </div>
        {compact ? (
          <div className="hm-day-side"><DayConditions spec={spec} compact /></div>
        ) : (
          // the invisible twin is the side as tall as any day makes it (MAX_MODS
          // conditions): the box keeps that height, the real side centres in it
          <div className="hm-day-sidebox">
            <div className="hm-day-side"><DaySide spec={spec} /></div>
            <div className="hm-day-side hm-day-ghost" aria-hidden="true"><DaySide spec={tallest(spec)} /></div>
          </div>
        )}
      </div>
      {compact && (
        <button className="hm-formula hm-formula-btn" onClick={onRules} data-testid="home-rules">
          <span className="hm-formula-cap">{t('daily.pointsForWin')}</span>
          <ScoreFormula spec={spec} labels={false} />
          <span className="hm-more">{t('daily.more')}<IconChevron size={16} /></span>
        </button>
      )}
    </section>
  )
}

// The big button: what to do next today.
export function PlayButton({ st, onPlay, className = '' }) {
  if (st.kind === 'done' || st.kind === 'loading') return null
  const [label, sub] = {
    new: [t('daily.play'), null],
    resume: [t('daily.resume'), t('daily.resumeHint', { n: st.now })],
    won: [t('daily.improve'), leftLine(st.left)],
    lost: [t('daily.oneMore'), leftLine(st.left)],
  }[st.kind]
  return (
    <button className={`ui-btn primary hm-play ${className}`} onClick={onPlay} data-testid="home-play">
      <span>{label}</span>
      {sub && <small>{sub}</small>}
    </button>
  )
}

function YourDay({ data, onPlay, layout }) {
  const st = dayState(data)
  const b = data.board
  const share = { number: b.number, log: st.log, best: st.best, rank: st.rank, finishers: b.placed ?? b.finishers, streak: b.streak, code: b.me?.code }
  const place = st.rank ? t(layout === 'tab' ? 'daily.placeOfShort' : 'daily.placeOf', { rank: st.rank, n: b.placed ?? b.finishers }) : null

  if (st.kind === 'done') {
    return (
      <section className="hm-panel hm-you done" data-testid="home-you">
        <div className="hm-you-cap">{t('daily.dayOver')}</div>
        <Attempts log={st.log} size="lg" live={false} />
        {st.best != null ? (
          <div className="hm-you-final"><b>{st.best}</b><span>{t('daily.capPoints')} · {place}</span></div>
        ) : (
          <div className="hm-you-final fail"><span>{t('daily.notCleared')}{b.streak === 0 ? ` · ${t('daily.streakBroken')}` : ''}</span></div>
        )}
        <ShareButton info={share} where="home" className="ui-btn primary hm-share-big" />
        <div className="hm-you-next">{t('daily.newBoardIn')} <Countdown ms={data.nextInMs} label={false} className="inline" /></div>
      </section>
    )
  }

  let right
  if (st.kind === 'won') right = <><b className="hm-you-score">{st.best}</b><span>{place}</span></>
  else if (st.kind === 'resume') right = <span>{t('daily.attemptN', { n: st.now })}</span>
  else if (st.kind === 'lost') right = <span>{t('daily.notClearedYet')}</span>
  else right = <span>{tn('daily.attemptsN', 5)}</span>

  return (
    <section className="hm-panel hm-you" data-testid="home-you">
      <div className="hm-you-top">
        <Attempts log={st.log} live={st.kind === 'resume'} />
        <div className="hm-you-r">{right}</div>
      </div>
      <div className="hm-you-row">
        <PlayButton st={st} onPlay={onPlay} />
        {/* nothing to share until one attempt is over (resume: the last one's still live) */}
        {st.kind !== 'new' && !(st.kind === 'resume' && st.log.length < 2) && <ShareButton info={share} where="home" className="ui-btn hm-share" iconOnly />}
      </div>
    </section>
  )
}

function Podium({ top, small = false }) {
  return (
    <div className="hm-pod">
      {[0, 1, 2].map(i => {
        const r = top[i]
        if (!r) return <div key={i} className="hm-pod-chip empty"><Medal rank={i + 1} size={22} /><b>—</b></div>
        return (
          <div key={i} className={`hm-pod-chip${r.me ? ' me' : ''}`}>
            <span className="hm-pod-top"><Medal rank={i + 1} size={small ? 20 : 22} />{small && <Avatar name={r.name} bot={r.bot} size={22} />}<b>{r.score}</b></span>
            {!small && <span className="hm-pod-name">{r.name || t('daily.anon')}{r.bot && <BotTag />}</span>}
          </div>
        )
      })}
    </div>
  )
}

function Row({ r, compact }) {
  return (
    <div className={`hm-row${r.me ? ' me' : ''}`}>
      <Medal rank={r.rank} size={24} />
      <Avatar name={r.name} bot={r.bot} size={28} />
      <span className="hm-row-name">{r.me ? t('daily.you') : (r.name || t('daily.anon'))}{r.bot && <BotTag />}</span>
      {!compact && (r.bot ? <span /> : <Attempts log={r.log} size="sm" live={false} />)}
      <b className="hm-row-score">{r.score ?? r.best}</b>
    </div>
  )
}

function Standings({ data, onOpenRating }) {
  const b = data.board
  const near = nearMe(b)
  const up = nextUp(b)
  const st = dayState(data)
  return (
    <section className="hm-panel hm-stand" data-testid="home-standings">
      <div className="hm-stand-head">
        <b>{t('daily.ratingToday')}</b>
        <span>{tn('daily.finishers', b.finishers)}</span>
      </div>
      {!b.top?.length ? (
        <div className="hm-stand-empty">{t('daily.noneYetBeFirst')}</div>
      ) : (
        <>
          <Podium top={b.top} />
          {near ? (
            <>
              <div className="dl-cap">{t('daily.nearYou')}</div>
              <div className="hm-rows">{near.map(r => <Row key={r.rank} r={r} />)}</div>
              {up && <div className="hm-up">{t('daily.nextUp', { n: up.need, rank: up.rank })}</div>}
            </>
          ) : (
            <div className="hm-stand-empty sm">{t(st.kind === 'new' ? 'daily.playToSee' : 'daily.clearToSee')}</div>
          )}
        </>
      )}
      <button className="ui-btn hm-all" onClick={onOpenRating} data-testid="home-rating">
        <IconPodium size={20} /><b>{t('daily.fullTable')}</b>{b.finishers > 0 && <span>· {tn('daily.players', b.finishers)}</span>}<IconChevron size={18} />
      </button>
    </section>
  )
}

// Phone: the standings in one tap-through card.
function StandingsMini({ data, onOpenRating }) {
  const b = data.board
  const me = b.me
  const up = nextUp(b)
  const st = dayState(data)
  return (
    <button className="hm-panel hm-stand mini" onClick={onOpenRating} data-testid="home-rating">
      <span className="hm-stand-head">
        <b>{t('daily.ratingToday')}</b>
        <span>{tn('daily.finishers', b.finishers)}<IconChevron size={16} /></span>
      </span>
      {!b.top?.length ? (
        <span className="hm-stand-empty sm">{t('daily.noneYetBeFirst')}</span>
      ) : (
        <>
          <Podium top={b.top} small />
          {me?.rank ? (
            <span className="hm-row me">
              <span className="dl-rk">{me.rank}</span>
              <Avatar name={me.name} size={26} />
              <span className="hm-row-name">{t('daily.you')}{up && <em> · {t('daily.nextUpShort', { n: up.need, rank: up.rank })}</em>}</span>
              <Attempts log={me.log} size="sm" live={false} />
              <b className="hm-row-score">{me.best}</b>
            </span>
          ) : (
            <span className="hm-stand-empty sm hint">{t(st.kind === 'new' ? 'daily.playToSee' : 'daily.clearToSee')}</span>
          )}
        </>
      )}
    </button>
  )
}

// Tablet portrait: the streak card beside my day.
function StreakCard({ stats, onOpenStats }) {
  if (!stats) return null
  return (
    <section className="hm-panel hm-streak">
      <div className="hm-streak-head">
        <Flame size={30} on={stats.streak > 0} />
        <span className="hm-streak-title">
          <b>{stats.streak > 0 ? tn('daily.streak', stats.streak) : t('daily.noStreak')}</b>
          <small>{t('daily.bestStreak', { n: stats.bestStreak })}</small>
        </span>
        <button className="hm-link" onClick={onOpenStats}>{t('daily.statsTitle')}<IconChevron size={16} /></button>
      </div>
      <StreakWeekRow week={stats.week} />
      <StatTiles stats={stats} />
    </section>
  )
}

export default function DailyTab({ data, layout, vp, onPlay, onOpenRating, onOpenStats }) {
  const [rules, setRules] = useState(false)
  // still fetching: a quiet placeholder; "preparing" only when the server
  // says today's board is really still being built
  if (!data) return <div className="hm-loading">…</div>
  if (!data.spec) return <div className="hm-loading">{t('daily.loading')}</div>
  if (layout !== 'phone' && isShort(vp)) {
    return (
      <div className="hm-daily short">
        <DayCard data={data} layout="short" vp={vp} onRules={() => setRules(true)} />
        <div className="hm-col hm-side">
          <YourDay data={data} onPlay={onPlay} layout="tab" />
          <StandingsMini data={data} onOpenRating={onOpenRating} />
        </div>
        {rules && <DailyRulesModal spec={data.spec} onClose={() => setRules(false)} startLabel={null} board={false} />}
      </div>
    )
  }
  return (
    <div className={`hm-daily ${layout}`}>
      <DayCard data={data} layout={layout} vp={vp} onRules={() => setRules(true)} />
      {layout === 'tab' ? (
        <div className="hm-cols">
          <div className="hm-col">
            <YourDay data={data} onPlay={onPlay} layout={layout} />
            <StreakCard stats={data.stats} onOpenStats={onOpenStats} />
          </div>
          <Standings data={data} onOpenRating={onOpenRating} />
        </div>
      ) : (
        <div className="hm-col hm-side">
          <YourDay data={data} onPlay={onPlay} layout={layout} />
          {layout === 'phone' ? <StandingsMini data={data} onOpenRating={onOpenRating} /> : <Standings data={data} onOpenRating={onOpenRating} />}
        </div>
      )}
      {rules && <DailyRulesModal spec={data.spec} onClose={() => setRules(false)} startLabel={null} board={false} />}
    </div>
  )
}

export { Podium, Row, IconShare }
