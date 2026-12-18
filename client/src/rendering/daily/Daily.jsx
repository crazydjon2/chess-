// Daily challenge UI, on the regular HUD palette: the trophy mark, the day's
// card (enemy on a mini board + the day's conditions), the rules sheet, the
// in-game header badge with the attempt squares, the live score chip and the
// result sheet after each attempt.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { t, tn, getLang } from '../../i18n'
import Overlay from '../ui/Overlay'
import { IconClose, IconTrophy } from '../ui/Icons'
import { Piece, CardIcon } from '../../skins/Piece'
import { CARD_DEFS } from '../../game/cards'
import { boardName } from '../../game/boardPatterns'
import { playerMoves, dailyPoints, takenValue, dailyPlayer, dailyEnemy, SPEED_PAR } from '../../game/daily'
import { fetchDaily, useChallenge } from './dailyApi'
import { Attempts, ScoreFacts, ShareButton, ChallengeLine, IconStopwatch, IconCoin, IconSword, MAX_ATTEMPTS } from './DailyBits'
import { scoreParts } from './dailyApi'
import './Daily.css'

export { DAILY_URL } from './DailyBits'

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

export function dayLabel(key, short = false) {
  return new Intl.DateTimeFormat(getLang(), { day: 'numeric', month: short ? 'short' : 'long', timeZone: 'UTC' }).format(new Date(key + 'T12:00:00Z'))
}

// Icon + text for one modifier (generate.js MODS).
export function modView(mod, spec, iconSize = 30) {
  const me = dailyPlayer(spec), foe = dailyEnemy(spec)
  const P = (type, color = me) => <Piece type={type} color={color} size={iconSize} center thin />
  const C = (id) => <CardIcon id={id} size={Math.round(iconSize * 1.33)} radius={Math.round(iconSize / 3)} iconScale={0.62} />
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
export function splitMod(text) {
  const m = /^([^:：]{1,24})[:：]\s*(.+)$/.exec(text)
  return m ? [m[1], m[2]] : [text, null]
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
    <div className="dl-mini" style={{ gridTemplateColumns: `repeat(${cols}, ${cell}px)`, gridAutoRows: `${cell}px`, '--cell': `${cell}px` }} role="img" aria-label={t('daily.boardAria')}>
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

// A floating hint, like the card descriptions: hover on desktop, tap on
// touch; a tap anywhere else closes it.
export function HelpTip({ title, children, label = '?' }) {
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
      const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w + 40))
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
      >{label}</button>
      {open && createPortal(
        <div ref={tip} className="dl-tip" role="tooltip" style={pos ? { left: pos.left, top: pos.top } : { visibility: 'hidden', left: 0, top: 0 }}>
          <span className="dl-tip-title">{title}</span>
          {children}
        </div>,
        document.body,
      )}
    </>
  )
}

// How a win is scored: one line per source, then the fine print.
export function ScoreRules({ spec }) {
  return (
    <div className="dl-srules">
      <span><span className="dl-tok"><IconCoin size={22} /></span>{t('daily.ruleLeft')}</span>
      {spec.capturePoints && <span><span className="dl-tok"><IconSword size={22} /></span>{t('daily.ruleTaken')}</span>}
      <span><span className="dl-tok"><IconStopwatch size={22} /></span>{t('daily.ruleSpeed', { n: SPEED_PAR, mult: spec.speedMult ?? 1 })}</span>
      <small>{t('daily.ruleFine', { n: MAX_ATTEMPTS })}</small>
    </div>
  )
}

// "(coin) остаток + (queen) взятые + (bolt) скорость", each icon on a round token
export function ScoreFormula({ spec, labels = true }) {
  return (
    <span className={`dl-formula${labels ? '' : ' bare'}`}>
      <span><span className="dl-tok"><IconCoin size={20} /></span>{labels && t('daily.partLeft')}</span>
      {spec.capturePoints && <><i>+</i><span><span className="dl-tok"><IconSword size={20} /></span>{labels && t('daily.partTaken')}</span></>}
      <i>+</i><span><span className="dl-tok"><IconStopwatch size={20} /></span>{labels && t('daily.partSpeed')}</span>
    </span>
  )
}

// The day's conditions. `full`: budget + side tiles, then the day's mods
// as rows with a detail line. `compact` (phone card): one short line each.
export function DayConditions({ spec, compact = false }) {
  const black = dailyPlayer(spec) === 'black'
  const mods = spec.mods.map((m, i) => {
    const [icon, text] = modView(m, spec, compact ? 20 : 28)
    const [title, detail] = splitMod(text)
    return { key: i, icon, title, detail }
  })
  if (compact) {
    return (
      <ul className="dl-cc">
        <li><span className="dl-cc-ic"><IconCoin size={26} /></span><b className="dl-cc-budget">{spec.budget}</b><span className="dl-cc-cap">{t('daily.budgetShort')}</span></li>
        <li><span className="dl-cc-ic"><Piece type="king" color={black ? 'black' : 'white'} size={20} center thin /></span><span>{t(black ? 'daily.youBlackShort' : 'daily.youWhiteShort')}</span></li>
        {mods.map(m => <li key={m.key}><span className="dl-cc-ic">{m.icon}</span><span>{m.title}</span></li>)}
      </ul>
    )
  }
  return (
    <div className="dl-conds">
      <div className="dl-tiles">
        <div className="dl-tile">
          <IconCoin size={36} />
          <span><small>{t('daily.budget')}</small><b>{spec.budget}</b></span>
        </div>
        <div className="dl-tile">
          <span className="dl-tile-ic"><Piece type="king" color={black ? 'black' : 'white'} size={28} center thin /></span>
          <span><b className="sm">{t(black ? 'daily.youBlack' : 'daily.youWhite')}</b><small>{t(black ? 'daily.youBlackHint' : 'daily.youWhiteHint')}</small></span>
        </div>
      </div>
      {mods.length > 0 && <div className="dl-cap">{t('daily.modsTitle', { n: mods.length })}</div>}
      {mods.map(m => (
        <div key={m.key} className="dl-cond">
          <span className="dl-cond-ic">{m.icon}</span>
          <span className="dl-cond-text"><b>{m.title}</b>{m.detail && <span>{m.detail}</span>}</span>
        </div>
      ))}
    </div>
  )
}

// "Испытание #11 / 10 декабря · Коридор 8×8"
export function DayHead({ spec, short = false, right, sub = null }) {
  return (
    <header className="dl-dhead">
      <DailyMark size={short ? 40 : 48} />
      <div className="dl-dhead-text">
        <h2>{t('daily.titleShort')} <span className="dl-num">#{spec.number}</span></h2>
        <span>{dayLabel(spec.id, short)} · {boardName(spec.board)} {spec.board.cols}×{spec.board.rows}{short ? '' : ` · ${t('daily.oneBoard')}`}{sub}</span>
      </div>
      {right}
    </header>
  )
}

function useEscape(onClose) {
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
}

// The day's rules: board, conditions, how it's scored. In a game it opens on
// entry ("Начать"); on the home screen it's the phone's "Подробно" sheet.
export function DailyRulesModal({ spec, onClose, startLabel, board = true }) {
  useEscape(onClose)
  // came by a friend's "beat my score" link: say whose score (in-game entry only)
  const ch = useChallenge(startLabel !== null ? spec.number : null)
  const narrow = typeof window !== 'undefined' && window.innerWidth < 600
  const cell = Math.floor((narrow ? Math.min(window.innerWidth - 60, 300) : 260) / Math.max(spec.board.cols, spec.board.rows))
  return (
    <Overlay onClose={onClose}>
      <div className="ui-modal dl-brief" role="dialog" aria-label={t('daily.title')} onClick={e => e.stopPropagation()} data-testid="daily-rules">
        <button className="ui-btn icon dl-x" onClick={onClose} aria-label={t('common.close')}><IconClose /></button>
        <DayHead spec={spec} short={narrow} />
        <div className="dl-brief-body ui-scroll">
          {(board === 'always' || (board && !narrow)) && <figure className="dl-board"><MiniBoard spec={spec} cell={cell} /></figure>}
          <div className="dl-brief-side">
            <div className="dl-cond dl-goal">
              <span className="dl-cond-ic"><Piece type="king" color={dailyPlayer(spec) === 'black' ? 'white' : 'black'} size={28} center thin /></span>
              <span className="dl-cond-text"><b>{t('daily.goalKing')}</b><span>{t('daily.goalKingHint')}</span></span>
            </div>
            <DayConditions spec={spec} />
            <div className="dl-cap">{t('daily.howScored')}</div>
            <ScoreRules spec={spec} />
          </div>
        </div>
        <ChallengeLine ch={ch} />
        {startLabel !== null && <button className="ui-btn primary big" onClick={onClose} data-testid="daily-start">{startLabel ?? t('daily.start')}</button>}
      </div>
    </Overlay>
  )
}

// My attempts today ('w'/'x'/'n' per attempt), refetched whenever `when`
// changes (the match's phase) — for the badge and the result sheet.
export function useDailyMe(spec, when) {
  const [data, setData] = useState(null)
  useEffect(() => {
    if (!spec) return
    let alive = true
    fetchDaily(spec.id).then(d => { if (alive) setData(d) }).catch(() => {})
    return () => { alive = false }
  }, [spec?.id, when])
  return data
}

// Which attempt this is: the one being played, or the next one in recruit.
export function attemptNo(log, phase) {
  const l = log ?? ''
  if (phase === 'draft') return Math.min(MAX_ATTEMPTS, (l.endsWith('n') ? l.length : l.length + 1))
  return Math.max(1, l.length)
}

// Header badge replacing the "Набор › Бой" pill in a daily game: the day,
// the phase, which attempt, the attempt squares — a tap opens the rules.
export function DailyBadge({ spec, phase, log, onClick }) {
  const l = log ?? ''
  // in recruit the coming attempt shows as "being played" already
  const shown = phase === 'draft' && !l.endsWith('n') ? l + 'n' : l
  return (
    <button type="button" className="dl-badge" onClick={onClick} title={t('daily.rules')} data-testid="daily-badge">
      <DailyMark size={32} />
      <span className="dl-badge-text">
        <b><span className="dl-badge-full">{t('daily.title')} </span>#{spec.number}</b>
        <span className="dl-badge-sub">
          <span className="dl-badge-phase">{t(phase === 'draft' ? 'phase.recruit' : 'phase.battle')} · {t('daily.attemptOf', { n: attemptNo(log, phase), max: MAX_ATTEMPTS })}</span>
          {log != null && <Attempts log={shown} size="xs" />}
        </span>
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

export function useCountdown(ms) {
  const [left, setLeft] = useState(ms)
  useEffect(() => {
    if (ms == null) return
    const t0 = Date.now()
    setLeft(ms)
    const id = setInterval(() => setLeft(ms - (Date.now() - t0)), 1000)
    return () => clearInterval(id)
  }, [ms])
  return ms == null ? null : left
}

// The CTA's second line: attempts left.
export const leftLine = n => tn('daily.attemptsLeft', n)

// After each attempt: won (points by source, new record?) or lost (how), the
// day's attempt squares and my standing, then the next step — another
// attempt, or the day's summary when they're used up.
export function DailyResult({ spec, result, reason, onAgain, onMenu }) {
  const data = useDailyMe(spec, `${result.won}:${result.score}:${result.moves}:${result.spent}`)
  const b = data?.board
  const me = b?.me
  const log = me?.log ?? ''
  const left = MAX_ATTEMPTS - log.length
  const won = result.won
  const isBest = won && me?.best === result.score
  const record = isBest && (me?.wins ?? 1) > 1
  const last = b && left <= 0
  const parts = won ? scoreParts(spec, result) : null
  const place = me?.rank ? t('daily.placeOf', { rank: me.rank, n: b.placed ?? b.finishers }) : null
  const share = b && { number: spec.number, log, best: me?.best, rank: me?.rank, finishers: b.placed ?? b.finishers, streak: b.streak, code: me?.code }
  const ch = useChallenge(spec.number, me?.code)

  let right = null
  if (b) {
    if (last && me?.best != null) right = <><b>{t('daily.finalScore', { score: me.best })}</b><span>{place}</span></>
    else if (won && isBest) right = <><b>{place}</b><span>{t('daily.ofFinishers', { n: b.placed ?? b.finishers })}</span></>
    else if (me?.best != null) right = <><b>{t('daily.recordIs', { score: me.best })}</b><span>{place}</span></>
    else right = <span>{t('daily.notClearedYet')}</span>
  }

  return (
    <Overlay sheet>
      <div className="ui-modal dl-result" role="dialog" aria-label={t('daily.title')} data-testid="daily-result">
        <div className="dl-tags">
          <span className={`dl-tag ${won ? 'win' : 'loss'}`}>{t(won ? 'daily.tagWin' : 'daily.tagLoss')}</span>
          {record && <span className="dl-tag best">{t('daily.newBest')}</span>}
          {last && <span className="dl-tag done">{t('daily.tagDone')}</span>}
        </div>
        {won ? (
          <div className="dl-big" data-testid="daily-score">
            <b>{result.score}</b><span>{t('daily.capPoints')}</span>
          </div>
        ) : (
          <h2 className="dl-result-title">{reason || t('daily.lost')}</h2>
        )}
        {parts && <ScoreFacts parts={parts} enemy={dailyEnemy(spec)} showTaken={!!spec.capturePoints} size={16} className="dl-result-facts" />}
        <ChallengeLine ch={ch} score={me?.best ?? null} />
        <div className="dl-attline">
          <Attempts log={log} size="lg" live={false} />
          <span className="dl-attline-r">{right}</span>
        </div>
        {!b ? (
          <div className="dl-result-wait">…</div>
        ) : last ? (
          <button className="ui-btn primary big dl-cta" onClick={onMenu} data-testid="daily-summary">{t('daily.daySummary')}</button>
        ) : (
          <>
            <button className="ui-btn primary big dl-cta" onClick={onAgain} data-testid="daily-again">
              <span>{t(me?.best != null ? 'daily.improve' : 'daily.oneMore')}</span>
              <small>{leftLine(left)}</small>
            </button>
            <div className="dl-actions">
              <ShareButton info={share} where="result" />
              <button className="ui-btn" onClick={onMenu} data-testid="daily-menu">{t('daily.toHome')}</button>
            </div>
          </>
        )}
      </div>
    </Overlay>
  )
}
