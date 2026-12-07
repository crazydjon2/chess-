// Daily challenge UI, on the regular HUD palette: the trophy mark, the
// briefing (enemy on a mini board + the day's conditions as shop-style
// rows), the header badge, the live score chip and the result screen with
// leaderboard + streak week.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { t, tn, tParts, getLang } from '../../i18n'
import Overlay from '../ui/Overlay'
import { IconClose, IconTrophy, IconBack, IconForward } from '../ui/Icons'
import { Piece, CardIcon } from '../../skins/Piece'
import { CARD_DEFS } from '../../game/cards'
import { boardName } from '../../game/boardPatterns'
import { playerMoves, dailyPoints, takenValue, dailyPlayer, dailyEnemy, DAILY_EPOCH } from '../../game/daily'
import { fetchDaily, countdownParts } from './dailyApi'
import { track } from '../../analytics'
import './Daily.css'

const cardName = id => CARD_DEFS[id]?.name ?? id
const cardList = ids => ids.map(cardName).join(', ')

// The daily's mark: the menu tile's trophy on its striped green square.
export function DailyMark({ size = 48 }) {
  return (
    <span className="dl-mark" style={{ '--s': `${size}px` }} aria-hidden="true">
      <IconTrophy size={Math.round(size * 0.72)} />
    </span>
  )
}

// What the opponent is called in a daily game — never "AI · level".
export function dailyOpponentName() {
  return t('common.opponent')
}

function dayLabel(key) {
  return new Intl.DateTimeFormat(getLang(), { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(key + 'T12:00:00Z'))
}

// Icon + text for one modifier (generate.js MODS).
function modView(mod, spec) {
  const me = dailyPlayer(spec), foe = dailyEnemy(spec)
  const P = (type, color = me) => <Piece type={type} color={color} size={30} center thin />
  const C = (id) => <CardIcon id={id} size={40} radius={10} iconScale={0.62} />
  const G = (s) => <span className="dl-glyph">{s}</span>
  switch (mod.id) {
    case 'stones':      return [P('barricade', 'neutral'), t('daily.mod.stones', { n: mod.n })]
    case 'minefield':   return [C('freeze'), t('daily.mod.minefield', { n: mod.n })]
    case 'cardFree':    return [C(mod.card), t('daily.mod.cardFree', { card: cardName(mod.card) })]
    case 'cardSale':    return [C(mod.card), t('daily.mod.cardSale', { card: cardName(mod.card) })]
    case 'cardBan':     return [G('⊘'), t('daily.mod.cardBan', { cards: cardList(mod.cards) })]
    case 'cardLimited': return [C(mod.cards[0]), t('daily.mod.cardLimited', { cards: cardList(mod.cards) })]
    case 'noCards':     return [G('∅'), t('daily.mod.noCards')]
    case 'enemyCards':  return [C(mod.cards[0]), t('daily.mod.enemyCards', { cards: cardList(mod.cards) })]
    case 'discount':    return [P(mod.piece), t('daily.mod.discount', { piece: t('piece.' + mod.piece), price: mod.price })]
    case 'markup':      return [P(mod.piece), t('daily.mod.markup', { piece: t('piece.' + mod.piece), price: mod.price })]
    case 'noQueen':     return [P('queen'), t('daily.mod.noQueen')]
    case 'flatPrices':  return [P('rook'), t('daily.mod.flatPrices', { price: mod.price })]
    case 'greedyTax':   return [G('×2'), t('daily.mod.greedyTax')]
    case 'bulk':        return [G('×1'), t('daily.mod.bulk')]
    case 'tight':       return [P('king'), t('daily.mod.tight', { n: mod.n })]
    case 'kingShield':  return [C('shield'), t('daily.mod.kingShield')]
    case 'enemyFirst':  return [P('king', foe), t('daily.mod.enemyFirst')]
    case 'traps':       return [C('freeze'), t('daily.mod.traps', { n: mod.n })]
    case 'gorge':       return [P('barricade', 'neutral'), t('daily.mod.gorge')]
    case 'armor':       return [C('shield'), t('daily.mod.armor', { n: mod.n })]
    case 'reinforcements': return [P(mod.piece, foe), t('daily.mod.reinforcements', { piece: t('piece.' + mod.piece) })]
    case 'exposedKing': return [P('king', foe), t('daily.mod.exposedKing')]
    case 'pieceBan':    return [P(mod.piece), t('daily.mod.pieceBan', { piece: t('piece.' + mod.piece) })]
    case 'lightOnly':   return [P('knight'), t('daily.mod.lightOnly')]
    case 'noLight':     return [P('rook'), t('daily.mod.noLight')]
    case 'cheapPawns':  return [P('pawn'), t('daily.mod.cheapPawns', { price: mod.price })]
    case 'magicFair':   return [G('½'), t('daily.mod.magicFair')]
    case 'magicTax':    return [G('2×'), t('daily.mod.magicTax')]
    case 'blitz':       return [G('⚡'), t('daily.mod.blitz')]
    default:            return [null, mod.id]
  }
}

// "Скидка: Конь за 5" → title "Скидка", detail "Конь за 5".
function splitMod(text) {
  const m = /^([^:：]{1,24})[:：]\s*(.+)$/.exec(text)
  return m ? [m[1], m[2]] : [text, null]
}

// One condition, styled like a card row in the shop.
function Row({ icon, title, detail, value }) {
  return (
    <div className="dl-row">
      <span className="dl-row-ic">{icon}</span>
      <span className="dl-row-text">
        <b>{title}</b>
        {detail && <span>{detail}</span>}
      </span>
      {value != null && <span className="dl-row-val">{value}</span>}
    </div>
  )
}

// The day's board in miniature: blocked cells, stones, the enemy army
// standing, and the player's home ranks tinted — seen from the player's side.
export function MiniBoard({ spec, cell = 30 }) {
  const { rows, cols, blockedCells = [] } = spec.board
  const black = dailyPlayer(spec) === 'black'
  const home = rank => (black ? rank > rows - 2 : rank <= 2)
  const blocked = new Set(blockedCells)
  const stones = new Set(spec.neutral ?? [])
  const pieces = spec.enemy.placed
  return (
    <div className="dl-mini" style={{ gridTemplateColumns: `repeat(${cols}, ${cell}px)`, gridAutoRows: `${cell}px` }} aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (black ? i + 1 : rows - i)).map(rank =>
        Array.from({ length: cols }, (_, i) => (black ? cols - 1 - i : i)).map(c => {
          const sq = String.fromCharCode(97 + c) + rank
          const dark = (rank + c) % 2 === 1
          const cls = blocked.has(sq) ? 'hole' : dark ? 'dark' : 'light'
          return (
            <span key={sq} className={`dl-mini-c ${cls}${home(rank) && !blocked.has(sq) ? ' mine' : ''}`}>
              {pieces[sq] && <Piece type={pieces[sq]} color={dailyEnemy(spec)} size={cell - 2} center thin />}
              {stones.has(sq) && <Piece type="barricade" color="neutral" size={cell - 4} center thin />}
            </span>
          )
        }),
      )}
    </div>
  )
}

// "?" with a floating hint, like the card descriptions: hover on desktop,
// tap on touch; a tap anywhere else closes it.
function HelpTip({ title, lines }) {
  const btn = useRef(null)
  const tip = useRef(null)
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState(null)
  // a mouse already opened it on hover — its click must not close it again
  const pointer = useRef('mouse')
  useLayoutEffect(() => {
    if (!open) { setPos(null); return }
    const place = () => {
      const r = btn.current?.getBoundingClientRect()
      const w = tip.current?.offsetWidth ?? 280
      const h = tip.current?.offsetHeight ?? 0
      if (!r) return
      const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w))
      const below = r.bottom + 10 + h < window.innerHeight - 8
      setPos({ left, top: below ? r.bottom + 10 : r.top - h - 10 })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true) }
  }, [open])
  useEffect(() => {
    if (!open) return
    const close = e => { if (!btn.current?.contains(e.target)) setOpen(false) }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [open])
  return (
    <>
      <button
        ref={btn}
        type="button"
        className={`dl-help${open ? ' on' : ''}`}
        onPointerEnter={e => { if (e.pointerType === 'mouse') setOpen(true) }}
        onPointerLeave={e => { if (e.pointerType === 'mouse') setOpen(false) }}
        onPointerDown={e => { pointer.current = e.pointerType }}
        onClick={() => setOpen(o => (pointer.current === 'mouse' ? true : !o))}
        aria-expanded={open}
        aria-label={title}
        data-testid="daily-help"
      >?</button>
      {open && createPortal(
        <div ref={tip} className="dl-tip" role="tooltip" style={pos ? { left: pos.left, top: pos.top } : { visibility: 'hidden', left: 0, top: 0 }}>
          <span className="dl-tip-title">{title}</span>
          {lines.map((l, i) => <span key={i} className="dl-tip-line">{l}</span>)}
        </div>,
        document.body,
      )}
    </>
  )
}

export function DailyRulesModal({ spec, onClose, startLabel }) {
  const [tab, setTab] = useState('rules')
  const [data, setData] = useState(null)
  useEffect(() => {
    if (tab !== 'rating') return
    let alive = true
    fetchDaily(spec.id).then(d => { if (alive) setData(d) }).catch(() => {})
    return () => { alive = false }
  }, [tab, spec.id])
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const narrow = typeof window !== 'undefined' && window.innerWidth < 600
  const cell = Math.floor((narrow ? Math.min(window.innerWidth - 96, 200) : 288) / Math.max(spec.board.cols, spec.board.rows))
  return (
    <Overlay onClose={onClose}>
      <div className="ui-modal dl-brief" role="dialog" aria-label={t('daily.title')} onClick={e => e.stopPropagation()} data-testid="daily-rules">
        <button className="ui-btn icon dl-x" onClick={onClose} aria-label={t('common.close')}><IconClose /></button>
        <header className="dl-head">
          <DailyMark size={narrow ? 44 : 52} />
          <div className="dl-head-text">
            <h2 className="dl-title">{t('daily.title')} <span className="dl-num">#{spec.number}</span></h2>
            <span className="dl-sub">{dayLabel(spec.id)} · {boardName(spec.board)} {spec.board.cols}×{spec.board.rows}</span>
          </div>
        </header>

        <div className="dl-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'rules'} className={tab === 'rules' ? 'on' : ''} onClick={() => setTab('rules')}>{t('daily.rules')}</button>
          <button role="tab" aria-selected={tab === 'rating'} className={tab === 'rating' ? 'on' : ''} onClick={() => { if (tab !== 'rating') track('daily_rating_tab'); setTab('rating') }} data-testid="daily-tab-rating">{t('daily.rating')}</button>
        </div>

        {/* both tabs share one box sized by the rules, so switching never
            resizes (and re-centers) the card; the rating scrolls inside it */}
        <div className="dl-tabbox">
        {tab === 'rating' && <div className="dl-rating-tab"><Standing data={data} /></div>}
        <div className="dl-brief-body" aria-hidden={tab === 'rating'} style={tab === 'rating' ? { visibility: 'hidden' } : undefined}>
          <figure className="dl-board">
            <MiniBoard spec={spec} cell={cell} />
            <figcaption><i className="dl-swatch" />{t('daily.yourZone')}</figcaption>
          </figure>
          <div className="dl-rows">
            <Row
              icon={<span className="dl-goal-ic"><IconTrophy size={30} /></span>}
              title={t('daily.goalTitle')}
              detail={t(spec.capturePoints ? 'daily.goalDetailTake' : 'daily.goalDetail')}
              value={<HelpTip title={t('daily.howScored')} lines={[t('daily.helpPoints'), ...(spec.capturePoints ? [t('daily.helpTaken')] : []), t('daily.helpMoves'), t('daily.helpRank'), t('daily.helpTries')]} />}
            />
            {spec.capturePoints && (
              <div className="dl-take">
                <Row icon={<Piece type="queen" color={dailyEnemy(spec)} size={30} center thin />} title={t('daily.takeTitle')} detail={t('daily.takeDetail')} value={<span className="dl-take-plus">+</span>} />
              </div>
            )}
            {dailyPlayer(spec) === 'black' && (() => {
              const [title, detail] = splitMod(t('daily.playBlack'))
              return <Row icon={<Piece type="king" color="black" size={30} center thin />} title={title} detail={detail} />
            })()}
            <Row icon={<span className="ui-coin lg" />} title={t('daily.budget')} detail={t('daily.budgetHint')} value={spec.budget} />
            {spec.mods.map((m, i) => {
              const [icon, text] = modView(m, spec)
              const [title, detail] = splitMod(text)
              return <Row key={i} icon={icon} title={title} detail={detail} />
            })}
          </div>
        </div>
        </div>

        <button className="ui-btn primary big" onClick={onClose} data-testid="daily-start">{startLabel ?? t('daily.start')}</button>
      </div>
    </Overlay>
  )
}

// Header badge replacing the "Набор › Бой" pill in a daily game — a tap
// opens the day's rules card.
export function DailyBadge({ spec, phase, onClick }) {
  return (
    <button type="button" className="dl-badge" onClick={onClick} title={t('daily.rules')} data-testid="daily-badge">
      <DailyMark size={32} />
      <span className="dl-badge-text">
        <b>{t('daily.title')} #{spec.number}</b>
        <span>{t(phase === 'recruit' ? 'phase.recruit' : 'phase.battle')}</span>
      </span>
    </button>
  )
}

// Header chip: the points a win would bring right now — they melt with
// every coin spent and every move made.
export function DailyScoreChip({ spec, draft, gameState, onClick }) {
  const spent = spec.budget - (draft?.budgets?.[dailyPlayer(spec)] ?? spec.budget)
  const moves = gameState ? playerMoves(gameState, dailyPlayer(spec)) : 0
  const taken = takenValue(spec, gameState)
  // a buy flies off as "−9", a capture as "+28" (a move's −1 doesn't)
  const [floats, setFloats] = useState([])
  const last = useRef({ spent, taken })
  useEffect(() => {
    const was = last.current
    last.current = { spent, taken }
    const add = []
    if (spent > was.spent) add.push({ n: -(spent - was.spent), kind: 'minus' })
    if (taken > was.taken) add.push({ n: taken - was.taken, kind: 'plus' })
    if (!add.length) return
    const stamped = add.map(f => ({ ...f, id: Math.random() }))
    setFloats(fs => [...fs, ...stamped])
    const ids = new Set(stamped.map(f => f.id))
    // (not cleared on the next change: each float leaves on its own)
    setTimeout(() => setFloats(fs => fs.filter(f => !ids.has(f.id))), 1400)
  }, [spent, taken])
  return (
    <button className="dl-chip" onClick={onClick} title={t('daily.rules')} data-testid="daily-chip">
      <span className="dl-chip-num">{dailyPoints(spec, spent, moves, taken)}</span>
      <span className="dl-chip-cap">{t('daily.capPoints')}</span>
      {floats.map(f => <span key={f.id} className={`dl-chip-float ${f.kind}`} aria-hidden="true">{f.n > 0 ? `+${f.n}` : `−${-f.n}`}</span>)}
    </button>
  )
}

// The win's points, big; what they came from, small; where I stand today
// (result screen).
function Breakdown({ spent, moves, taken, enemy, score, badge, place }) {
  return (
    <div className="dl-breakdown" data-testid="daily-score">
      {badge && <span className="dl-newbest">{badge}</span>}
      <span className="dl-bd-total"><b>{score}</b>{t('daily.capPoints')}</span>
      <span className="dl-bd-facts">
        <span><span className="ui-coin sm" />{t('daily.factSpent', { n: spent })}</span>
        {taken != null && <span className="dl-bd-taken"><Piece type="queen" color={enemy} size={16} thin />{t('daily.factTaken', { n: taken })}</span>}
        <span><Piece type="pawn" color="white" size={16} thin />{tn('daily.factMoves', moves)}</span>
      </span>
      {place}
    </div>
  )
}

// "Лучший: 40 · Место 3 из 22" — today's best when this attempt isn't it.
function BestLine({ me, finishers }) {
  if (me?.best == null) return null
  return (
    <span className="dl-bestline">
      {t('daily.yourBest', { score: me.best })}
      <span className="dl-me-rank">{t('daily.rank', { rank: me.rank, n: finishers })}</span>
    </span>
  )
}

// The streak's flame, drawn like the menu icons (dark outline, two-tone
// fill); grey when there's no streak.
function Flame({ size = 40, on }) {
  return (
    <svg className={`dl-flame${on ? ' on' : ''}`} width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <path d="M24 3.5 C27 11 37.5 16 37.5 29 A13.5 13.5 0 0 1 10.5 29 C10.5 21.5 14.5 17 17.5 12.5 C18.5 17.5 20.5 20 23 20.5 C22.5 14 22 9 24 3.5 Z" className="fl-out" stroke="#16141F" strokeWidth="3" strokeLinejoin="round" />
      <path d="M24 23 C26.5 27.5 31 29.5 31 34.5 A7 7 0 0 1 17 34.5 C17 30 21.5 28 24 23 Z" className="fl-in" />
    </svg>
  )
}

// The last 7 days up to today as a track of date tiles: won days gold and
// chained together, today outlined. With onPick, a tile opens that day's
// results; `selected` marks the one shown.
export function StreakWeek({ week, streak, today, onPick, selected }) {
  const base = Date.parse((today ?? new Date().toISOString().slice(0, 10)) + 'T12:00:00Z')
  return (
    <div className={`dl-week${streak > 0 ? ' hot' : ''}`} data-testid="daily-streak">
      <div className="dl-week-head">
        <Flame size={streak > 0 ? 40 : 32} on={streak > 0} />
        <span className="dl-week-title">{streak > 0 ? tn('daily.streak', streak) : t('daily.noStreak')}</span>
      </div>
      <div className="dl-week-days">
        {week.map((on, i) => {
          const date = new Date(base - (6 - i) * 86400000)
          const key = date.toISOString().slice(0, 10)
          const pickable = onPick && key >= DAILY_EPOCH
          const link = on && week[i + 1]
          const cls = `dl-wd${on ? ' on' : ''}${link ? ' link' : ''}${i === 6 ? ' today' : ''}${selected === key ? ' sel' : ''}`
          const inner = <span className="dl-wd-num">{date.getUTCDate()}</span>
          return pickable
            ? <button key={i} type="button" className={cls} onClick={() => onPick(key)} aria-label={dayLabel(key)} aria-pressed={selected === key}>{inner}</button>
            : <span key={i} className={cls} title={dayLabel(key)}>{inner}</span>
        })}
      </div>
    </div>
  )
}

export function useCountdown(ms) {
  const [left, setLeft] = useState(ms)
  useEffect(() => {
    if (ms == null) return
    const t0 = Date.now()
    setLeft(ms)
    const id = setInterval(() => setLeft(ms - (Date.now() - t0)), 30000)
    return () => clearInterval(id)
  }, [ms])
  return ms == null ? null : left
}

async function shareText(text) {
  const touch = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches
  if (touch && navigator.share) {
    try { await navigator.share({ text }); return 'shared' } catch (e) { if (e?.name === 'AbortError') return null }
  }
  try { await navigator.clipboard.writeText(text); return 'copied' } catch { return null }
}

// The share line for day #number: my best if I have one, else an invite.
// The day number goes into the link so every day is a new URL for
// messengers — they cache link previews per URL.
async function shareDaily(number, me) {
  const line = me?.best != null
    ? t('daily.shareText', { n: number, score: me.best, spent: me.spent, moves: me.moves })
    : t('daily.shareInvite', { n: number })
  track('daily_share')
  return shareText(`${line}\n${DAILY_URL}?d=${number}&utm_source=daily_share`)
}

function ShareButton({ number, me, where, className = 'ui-btn' }) {
  const [copied, setCopied] = useState(false)
  async function onClick() {
    if (await shareDaily(number, me) === 'copied') setCopied(true)
  }
  return <button className={className} onClick={onClick} data-testid={`daily-share-${where}`}>{copied ? t('daily.copied') : t('daily.share')}</button>
}

// Today's leaderboard: top 10, plus my own row underneath when I'm lower.
// Ranks 1–3 get medal colors; names ellipsize, numbers keep their width.
export function DailyTable({ board }) {
  const { top, me, finishers } = board
  const past = board.today && board.day < board.today
  const mineBelow = me?.rank != null && me.rank > top.length
  return (
    <section className="dl-top" data-testid="daily-table">
      <div className="dl-top-head">
        <span className="dl-top-title">{t(past ? 'daily.topDay' : 'daily.top')}</span>
        {finishers > 0 && <span className="dl-top-count">{tn('daily.finishers', finishers)}</span>}
      </div>
      {top.length === 0
        ? <div className="dl-top-empty">{t('daily.noneYet')}</div>
        : (
          <ol className="dl-top-list">
            {top.map(r => <TableRow key={r.rank} rank={r.rank} name={r.name || t('daily.anon')} score={r.score} me={r.me} />)}
            {mineBelow && <li className="dl-top-gap" aria-hidden="true">···</li>}
            {mineBelow && <TableRow rank={me.rank} name={t('common.you')} score={me.best} me />}
          </ol>
        )}
    </section>
  )
}

function TableRow({ rank, name, score, me }) {
  return (
    <li className={`dl-tr${me ? ' me' : ''}${rank <= 3 ? ' m' + rank : ''}`}>
      <span className="dl-tr-rank">{rank}</span>
      <span className="dl-tr-name">{name}</span>
      <b className="dl-tr-score">{score}</b>
    </li>
  )
}

// Standing on a day without playing: my best and place, streak week,
// the leaderboard (menu tile's podium button, the rules card's tab).
function Standing({ data, onPick }) {
  const b = data?.board
  if (!b) return <div className="dl-standing-load">…</div>
  const me = b.me
  const isToday = !b.today || b.day === b.today
  return (
    <>
      <div className="dl-me">
        {me?.best != null ? (
          <>
            <span className="dl-me-score"><b>{me.best}</b>{t('daily.capPoints')}</span>
            <span className="dl-me-side">
              <span className="dl-me-rank">{t('daily.rank', { rank: me.rank, n: b.finishers })}</span>
              <ShareButton number={b.number} me={me} where="standing" className="ui-btn dl-me-share" />
            </span>
          </>
        ) : (
          <span className="dl-me-none">{t(me?.attempts ? 'daily.notCleared' : isToday ? 'daily.notPlayed' : 'daily.notPlayedDay')}</span>
        )}
      </div>
      <StreakWeek week={b.week} streak={b.streak} today={b.today ?? b.day} onPick={onPick} selected={onPick ? b.day : null} />
      <DailyTable board={b} />
    </>
  )
}

const shiftDay = (key, d) => new Date(Date.parse(key + 'T12:00:00Z') + d * 86400000).toISOString().slice(0, 10)

// The leaderboard on its own (menu): today by default, ‹ › through past days.
export function DailyBoardModal({ onClose, onPlay }) {
  const [day, setDay] = useState(null) // null = today
  const [data, setData] = useState(null)
  useEffect(() => {
    let alive = true
    fetchDaily(day ?? undefined).then(d => { if (alive) setData(d) }).catch(() => {})
    return () => { alive = false }
  }, [day])
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const b = data?.board
  const today = b?.today
  const shown = b?.day
  const isToday = !shown || shown === today
  const left = useCountdown(isToday ? data?.nextInMs ?? null : null)
  const go = key => {
    const past = today && key < today
    if (past && key !== day) track('daily_past_day')
    setDay(past ? key : null)
  }
  return (
    <Overlay onClose={onClose}>
      <div className="ui-modal dl-result dl-board-modal" role="dialog" aria-label={t('daily.rating')} onClick={e => e.stopPropagation()} data-testid="daily-board">
        <button className="ui-btn icon dl-x" onClick={onClose} aria-label={t('common.close')}><IconClose /></button>
        <header className="dl-head">
          <DailyMark size={48} />
          <div className="dl-head-text">
            <span className="dl-sub">{t('daily.title')}</span>
            <h2 className="dl-result-title">{t('daily.rating')}</h2>
          </div>
        </header>
        {shown && (
          <div className="dl-daynav">
            <button className="ui-btn icon" onClick={() => go(shiftDay(shown, -1))} disabled={shown <= DAILY_EPOCH} aria-label={t('daily.prevDay')} data-testid="daily-prev"><IconBack size={20} /></button>
            <span className="dl-daynav-label">
              <b>#{b.number}</b>
              <span>{isToday ? t('daily.today') : dayLabel(shown)}</span>
            </span>
            <button className="ui-btn icon" onClick={() => go(shiftDay(shown, 1))} disabled={isToday} aria-label={t('daily.nextDay')} data-testid="daily-next"><IconForward size={20} /></button>
          </div>
        )}
        <div className="dl-scroll">
          <Standing data={data} onPick={go} />
        </div>
        <div className="dl-foot">
          <button className="ui-btn primary big" onClick={onPlay} data-testid="daily-board-play">{isToday ? t('daily.play') : t('daily.playToday')}</button>
          {left != null && (
            <div className="dl-next">{tParts('daily.next', { time: <b key="t">{t('daily.hm', countdownParts(left))}</b> })}</div>
          )}
        </div>
      </div>
    </Overlay>
  )
}

// The address that always opens today's challenge (App.jsx route /daily).
export const DAILY_URL = 'https://mischess.com/daily'

// Match-over screen of a daily game: the score breakdown, my best and
// place, today's top, the streak week, countdown to the next day.
export function DailyResult({ spec, result, onAgain, onMenu }) {
  const [data, setData] = useState(null)
  useEffect(() => {
    let alive = true
    fetchDaily(spec.id).then(d => { if (alive) setData(d) }).catch(() => {})
    return () => { alive = false }
  }, [spec.id])
  const left = useCountdown(data?.nextInMs ?? null)
  const b = data?.board
  const me = b?.me
  const won = result.won
  const isBest = won && me?.best === result.score

  return (
    <Overlay sheet={false}>
      <div className="ui-modal dl-result" role="dialog" aria-label={t('daily.title')} data-testid="daily-result">
        <header className="dl-head">
          <DailyMark size={48} />
          <div className="dl-head-text">
            <span className="dl-sub">{t('daily.title')} #{spec.number}</span>
            <h2 className={`dl-result-title ${won ? 'win' : 'loss'}`}>{t(won ? 'daily.won' : 'daily.lost')}</h2>
          </div>
        </header>

        <div className="dl-scroll">
          {won ? (
            <Breakdown
              spent={result.spent}
              taken={spec.capturePoints ? result.taken ?? 0 : null}
              enemy={dailyEnemy(spec)}
              moves={result.moves}
              score={result.score}
              badge={isBest && me.attempts > 1 ? t('daily.newBest') : null}
              place={b && (isBest
                ? <span className="dl-me-rank">{t('daily.rank', { rank: me.rank, n: b.finishers })}</span>
                : <BestLine me={me} finishers={b.finishers} />)}
            />
          ) : (
            <div className="dl-lost">
              <span>{t('daily.lostHint')}</span>
              {b && <BestLine me={me} finishers={b.finishers} />}
            </div>
          )}

          {b && b.streak > 0 && <StreakWeek week={b.week} streak={b.streak} today={b.today ?? b.day} />}

          {b && <DailyTable board={b} />}
        </div>

        <div className="dl-foot">
          <div className="dl-actions">
            <button className="ui-btn" onClick={onMenu}>{t('online.toMenu')}</button>
            <ShareButton number={spec.number} me={me} where="result" />
            <button className="ui-btn primary" onClick={onAgain} data-testid="daily-again">{t('daily.again')}</button>
          </div>
          {left != null && (
            <div className="dl-next">{tParts('daily.next', { time: <b key="t">{t('daily.hm', countdownParts(left))}</b> })}</div>
          )}
        </div>
      </div>
    </Overlay>
  )
}
