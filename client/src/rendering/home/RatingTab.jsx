// Home tab "Рейтинг": a day's full leaderboard — podium, every finisher
// with their attempts and where the points came from, my row pinned. Days
// are picked from a list (desktop), a strip (tablet) or a sheet (phone).
import { useState } from 'react'
import { t } from '../../i18n'
import Overlay from '../ui/Overlay'
import { IconBack, IconForward, IconDown, IconClose } from '../ui/Icons'
import { MiniBoard, DayConditions, DailyRulesModal, dayLabel } from '../daily/Daily'
import { Attempts, Avatar, BotTag, Medal } from '../daily/DailyBits'
import { useDailyData } from '../daily/dailyApi'
import { track } from '../../analytics'
import { dayState, useViewport } from './homeUtil'
import { PlayButton } from './DailyTab'

// One day in the list: number, date, my attempts and result.
function DayItem({ h, today, selected, onPick }) {
  const isToday = h.day === today
  const res = h.best != null
    ? t('daily.dayResult', { score: h.best, rank: h.rank })
    : h.log ? (h.log.length >= 5 || !isToday ? t('daily.dayFailed') : t('daily.notClearedYet')) : t('daily.dayNotPlayed')
  return (
    <button className={`rt-day${selected ? ' on' : ''}`} onClick={() => onPick(h.day)} aria-pressed={selected}>
      <b className="rt-day-num">#{h.number}</b>
      <span className="rt-day-text">
        <b>{isToday ? `${t('daily.today')} · ${dayLabel(h.day, true)}` : dayLabel(h.day)}</b>
        <span className="rt-day-res">{h.log && <Attempts log={h.log} size="sm" live={false} />}{res}</span>
      </span>
    </button>
  )
}

function DayList({ history, today, day, onPick, className = '' }) {
  return (
    <div className={`rt-days ui-scroll ${className}`}>
      {history.map(h => <DayItem key={h.day} h={h} today={today} selected={h.day === day} onPick={onPick} />)}
    </div>
  )
}

function PodiumBig({ top, compact }) {
  const order = [1, 0, 2]
  return (
    <div className={`rt-pod${compact ? ' compact' : ''}`}>
      {order.map(i => {
        const r = top[i]
        if (!r) return <div key={i} className={`rt-pod-card empty${i === 0 ? ' first' : ''}`}><Medal rank={i + 1} size={26} /></div>
        return (
          <div key={i} className={`rt-pod-card${i === 0 ? ' first' : ''}${r.me ? ' me' : ''}${r.bot ? ' bot' : ''}`}>
            <Medal rank={i + 1} size={compact ? 24 : 28} />
            <Avatar name={r.name} bot={r.bot} size={compact ? (i === 0 ? 40 : 34) : (i === 0 ? 52 : 44)} />
            <b className="rt-pod-name">{r.name || t('daily.anon')}{r.bot && <BotTag />}</b>
            <b className="rt-pod-score">{r.score}</b>
            {!r.bot && <Attempts log={r.log} size="sm" live={false} />}
          </div>
        )
      })}
    </div>
  )
}

function TRow({ r, compact, me, name, out }) {
  return (
    <div className={`rt-row${me ? ' me' : ''}${out ? ' out' : ''}${r.bot ? ' bot' : ''}`}>
      <span className="dl-rk">{r.rank}</span>
      <Avatar name={r.name} bot={r.bot} size={compact ? 26 : 30} />
      <span className="rt-name">{name ?? (r.name || t('daily.anon'))}{r.bot && <BotTag />}</span>
      {r.bot ? <span /> : <Attempts log={r.log} size="sm" live={false} />}
      <b className="rt-score">{r.score ?? r.best}</b>
    </div>
  )
}

function Table({ data, compact, onPlay, isToday }) {
  const b = data.board
  const me = b.me
  const rest = b.top.slice(3)
  // played and never won: under the winners, 0 points, no place
  const failed = (b.failed ?? []).map(r => ({ ...r, rank: '—', score: 0 }))
  const myFailed = failed.find(r => r.me)
  const myName = me ? `${t('daily.you')}${me.name ? ` · ${me.name}` : ''}` : null
  if (!b.top.length && failed.length === 0) {
    return (
      <div className="rt-empty">
        <div className="rt-pod ghost">{[0, 1, 2].map(i => <div key={i} className="rt-pod-card empty"><Medal rank={i + 1} size={26} /></div>)}</div>
        <b>{t(isToday ? 'daily.noneYet' : 'daily.nonePast')}</b>
        {isToday && <span>{t('daily.beFirst')}</span>}
        {isToday && onPlay && <PlayButton st={dayState(data)} onPlay={onPlay} className="rt-empty-play" />}
      </div>
    )
  }
  return (
    <>
      <PodiumBig top={b.top} compact={compact} />
      <div className="rt-table">
        {!compact && (
          <div className="rt-row rt-th">
            <span>#</span><span /><span>{t('daily.colPlayer')}</span><span>{t('daily.colAttempts')}</span><span className="rt-score">{t('daily.colPoints')}</span>
          </div>
        )}
        <div className="rt-list ui-scroll">
          {rest.map(r => <TRow key={r.rank} r={r} compact={compact} me={r.me} name={r.me ? myName : undefined} />)}
          {failed.map((r, i) => <TRow key={'f' + i} r={r} compact={compact} me={r.me} name={r.me ? myName : undefined} out />)}
          {rest.length === 0 && failed.length === 0 && <div className="rt-list-none">{t('daily.onlyPodium')}</div>}
        </div>
        <div className="rt-pin">
          {me?.rank ? (
            <TRow r={{ ...me, score: me.best }} compact={compact} me name={myName} />
          ) : myFailed ? (
            <TRow r={myFailed} compact={compact} me name={myName} out />
          ) : (
            <div className="rt-pin-none">{t(me?.log ? (isToday ? 'daily.notClearedYet' : 'daily.dayFailed') : isToday ? 'daily.notPlayed' : 'daily.notPlayedDay')}</div>
          )}
        </div>
      </div>
    </>
  )
}

// Desktop right column: the day's board and conditions, and the way in.
function BoardPanel({ data, todayData, isToday, onPlay }) {
  const spec = data.spec
  const vp = useViewport()
  // by width (the 330px column) and by height (the rest of the panel needs
  // ~500px), so the panel never scrolls on shorter screens
  const cell = Math.max(16, Math.min(36,
    Math.floor(296 / Math.max(spec.board.cols, spec.board.rows)),
    Math.floor((vp.h - 500) / spec.board.rows)))
  return (
    <aside className="hm-panel rt-board">
      <div className="rt-board-head"><b>{t('daily.boardOfDay')}</b><span>#{spec.number} · {dayLabel(spec.id)}</span></div>
      <MiniBoard spec={spec} cell={cell} />
      <DayConditions spec={spec} compact />
      <span style={{ flex: 1 }} />
      {isToday
        ? <PlayButton st={dayState(todayData)} onPlay={onPlay} className="rt-board-play" />
        : <button className="ui-btn primary hm-play rt-board-play" onClick={onPlay}><span>{t('daily.playToday')}</span></button>}
    </aside>
  )
}

function DayPickSheet({ history, today, day, onPick, onClose }) {
  return (
    <Overlay onClose={onClose}>
      <div className="ui-modal rt-pick" role="dialog" aria-label={t('daily.pickDay')} onClick={e => e.stopPropagation()}>
        <button className="ui-btn icon dl-x" onClick={onClose} aria-label={t('common.close')}><IconClose /></button>
        <h2 className="ui-modal-title rt-pick-title">{t('daily.pickDay')}</h2>
        <DayList history={history} today={today} day={day} onPick={d => { onPick(d); onClose() }} />
      </div>
    </Overlay>
  )
}

const shift = (key, d) => new Date(Date.parse(key + 'T12:00:00Z') + d * 86400000).toISOString().slice(0, 10)

export default function RatingTab({ today: todayData, layout, onPlay }) {
  const today = todayData?.board?.today ?? todayData?.board?.day
  const [picked, setPicked] = useState(null) // null = today
  const past = picked && picked !== today ? picked : null
  const pastData = useDailyData(past, { top: 200 })
  const fresh = past ? (pastData?.board?.day === past ? pastData : null) : todayData
  // while the picked day loads, the last shown day stays up: blanking it
  // remounts the board panel and the layout jumps (and replays its entrance)
  const [shown, setShown] = useState(null)
  if (fresh && fresh !== shown) setShown(fresh)
  const data = fresh ?? shown
  const [pickOpen, setPickOpen] = useState(false)
  const [boardOpen, setBoardOpen] = useState(false)
  const history = todayData?.history ?? []
  const day = past ?? today
  const isToday = !past
  const pick = d => { if (d !== today) track('daily_past_day'); setPicked(d === today ? null : d) }
  const oldest = history[history.length - 1]?.day

  if (!todayData?.board) return <div className="hm-loading">…</div>
  const b = data?.board
  const num = history.find(h => h.day === day)?.number ?? b?.number ?? ''
  const loading = !fresh
  const sub = b && `${isToday ? t('daily.today').toLowerCase() + ' · ' : ''}${t('daily.finishersOf', { n: b.finishers, m: b.players })}`

  const main = !data ? <div className="hm-loading">…</div> : (
    <div className={`rt-body${loading ? ' loading' : ''}`}>
      <Table data={data} compact={layout === 'phone'} onPlay={onPlay} isToday={isToday} />
    </div>
  )

  if (layout === 'phone') {
    return (
      <div className="rt phone">
        <div className="rt-nav">
          <button className="ui-btn icon" onClick={() => pick(shift(day, -1))} disabled={!oldest || day <= oldest} aria-label={t('daily.prevDay')}><IconBack size={20} /></button>
          <button className="ui-btn rt-nav-day" onClick={() => setPickOpen(true)} data-testid="rating-day">
            <b>{isToday ? t('daily.today') : dayLabel(day)} · #{num}</b><IconDown size={16} />
          </button>
          <button className="ui-btn icon" onClick={() => pick(shift(day, 1))} disabled={isToday} aria-label={t('daily.nextDay')}><IconForward size={20} /></button>
        </div>
        <div className="rt-subrow">
          <span>{b && t('daily.finishersOf', { n: b.finishers, m: b.players })}</span>
          {data?.spec && <button className="ui-btn rt-boardbtn" onClick={() => setBoardOpen(true)}>{t('daily.boardOfDay')}</button>}
        </div>
        {main}
        {pickOpen && <DayPickSheet history={history} today={today} day={day} onPick={pick} onClose={() => setPickOpen(false)} />}
        {boardOpen && data?.spec && <DailyRulesModal spec={data.spec} onClose={() => setBoardOpen(false)} startLabel={null} board="always" />}
      </div>
    )
  }

  return (
    <div className={`rt ${layout}`}>
      {layout === 'desk' && (
        <aside className="hm-panel rt-side">
          <div className="dl-cap">{t('daily.days')}</div>
          <DayList history={history} today={today} day={day} onPick={pick} />
        </aside>
      )}
      <section className="hm-panel rt-main" data-testid="rating">
        {layout === 'tab' && <DayList history={history} today={today} day={day} onPick={pick} className="strip" />}
        <header className="rt-head">
          <h2>{t('daily.titleShort')} #{num}</h2>
          <span>{sub}</span>
          {layout === 'tab' && data?.spec && <button className="ui-btn rt-boardbtn" onClick={() => setBoardOpen(true)}>{t('daily.boardOfDay')}</button>}
        </header>
        {main}
      </section>
      {layout === 'desk' && data?.spec && <BoardPanel data={data} todayData={todayData} isToday={isToday} onPlay={onPlay} />}
      {boardOpen && data?.spec && <DailyRulesModal spec={data.spec} onClose={() => setBoardOpen(false)} startLabel={null} board="always" />}
    </div>
  )
}

