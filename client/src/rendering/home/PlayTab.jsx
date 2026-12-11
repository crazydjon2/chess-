// Home tab "Партия": the regular 1-on-1 game — a random opponent, a friend
// (link or code), the AI. Desktop: three cards; tablet/phone: the random
// opponent up top, friend and AI as rows opening their sheets.
import { useRef, useState } from 'react'
import { t, tErr } from '../../i18n'
import { Piece } from '../../skins/Piece'
import { IconRobot, IconChevron, IconLink } from '../ui/Icons'
import Modal from '../ui/Modal'
import { ColorSeg } from '../PlayOnlineMenu'

const CODE_LEN = 5

function Art({ kind, size = 64 }) {
  const p = Math.round(size * 0.42)
  if (kind === 'quick') return <span className="pt-art quick" style={{ '--s': `${size}px` }}><Piece type="pawn" color="white" size={p} center /><Piece type="pawn" color="black" size={p} center /></span>
  if (kind === 'friend') return <span className="pt-art friend" style={{ '--s': `${size}px` }}><Piece type="king" color="white" size={p} center /><Piece type="king" color="black" size={p} center /></span>
  return <span className="pt-art bot" style={{ '--s': `${size}px` }}><IconRobot size={Math.round(size * 0.62)} /></span>
}

// Five letter boxes over one real input: paste a code or a whole link.
// `error` = a failed join coming back from the room ({ joinError, code }).
function CodeBoxes({ onJoin, error }) {
  const [code, setCode] = useState(error?.code ?? '')
  const [err, setErr] = useState(error?.joinError ?? null)
  const ref = useRef(null)
  const set = v => {
    const c = v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_LEN)
    setCode(c)
    setErr(null)
    if (c.length === CODE_LEN) onJoin(c)
  }
  const onPaste = e => {
    const text = (e.clipboardData?.getData('text') ?? '').toUpperCase()
    const m = text.match(/ROOM\/([A-Z0-9]+)/) ?? text.match(/\b[A-Z0-9]{5}\b/)
    e.preventDefault()
    if (m) set(m[1] ?? m[0])
  }
  return (
    <>
    <label className={`pt-code${err ? ' bad' : ''}`} onClick={() => ref.current?.focus()}>
      <input
        ref={ref}
        type="text"
        inputMode="text"
        autoCapitalize="characters"
        autoComplete="off"
        spellCheck="false"
        value={code}
        maxLength={CODE_LEN}
        aria-label={t('lobby.codePlaceholder')}
        onChange={e => set(e.target.value)}
        onPaste={onPaste}
        data-testid="code-input"
      />
      {Array.from({ length: CODE_LEN }, (_, i) => (
        <span key={i} className={`pt-code-box${i === code.length ? ' cur' : ''}`} aria-hidden="true">{code[i] ?? ''}</span>
      ))}
    </label>
    {err && <div className="pt-code-err" role="alert">{tErr(err)}</div>}
    </>
  )
}

function FriendBody({ onCreate, onJoin, joinError }) {
  const [color, setColor] = useState('random')
  return (
    <>
      <div className="ui-label">{t('lobby.yourColor')}</div>
      <ColorSeg value={color} onChange={setColor} />
      <button className="ui-btn pt-btn" onClick={() => onCreate(color)} data-testid="create-lobby"><IconLink size={18} />{t('play.createLink')}</button>
      <div className="pt-or"><span>{t('play.orCode')}</span></div>
      <CodeBoxes onJoin={onJoin} error={joinError} />
    </>
  )
}

function BotBody({ onPlayBot, primary = false }) {
  const [level, setLevel] = useState('normal')
  const [color, setColor] = useState('random')
  const levels = ['weak', 'normal', 'strong']
  return (
    <>
      <div className="ui-label">{t('lobby.level')} · <b>{t(`bot.${level}Hint`)}</b></div>
      <div className="ui-seg" role="radiogroup" aria-label={t('lobby.level')}>
        {levels.map(l => (
          <button key={l} type="button" role="radio" aria-checked={level === l} className={level === l ? 'on' : ''} onClick={() => setLevel(l)}>{t(`bot.${l}`)}</button>
        ))}
      </div>
      <div className="ui-label">{t('lobby.yourColor')}</div>
      <ColorSeg value={color} onChange={setColor} />
      <button className={`ui-btn pt-btn${primary ? ' primary' : ''}`} onClick={() => onPlayBot(level, color)} data-testid="bot-start">{t('lobby.start')}</button>
    </>
  )
}

export default function PlayTab({ layout, onQuickMatch, onCreate, onJoin, onPlayBot, joinError }) {
  const [sheet, setSheet] = useState(joinError ? 'friend' : null) // 'friend' | 'bot'
  if (layout === 'desk') {
    return (
      <div className="pt desk">
        <header className="pt-head">
          <h1>{t('play.title')}</h1>
          <span>{t('play.sub')}</span>
        </header>
        <div className="pt-cards">
          <section className="hm-panel pt-card hero">
            <Art kind="quick" />
            <h2>{t('play.random')}</h2>
            <p>{t('play.randomHint')}</p>
            <span style={{ flex: 1 }} />
            <button className="ui-btn primary big pt-find" onClick={onQuickMatch} data-testid="menu-quick">{t('menu.findOpponent')}</button>
          </section>
          <section className="hm-panel pt-card">
            <Art kind="friend" />
            <h2>{t('menu.playFriend')}</h2>
            <p>{t('play.friendHint')}</p>
            <FriendBody onCreate={onCreate} onJoin={onJoin} joinError={joinError} />
          </section>
          <section className="hm-panel pt-card">
            <Art kind="bot" />
            <h2>{t('menu.vsBot')}</h2>
            <p>{t('play.botHint')}</p>
            <BotBody onPlayBot={onPlayBot} />
          </section>
        </div>
      </div>
    )
  }
  return (
    <div className={`pt ${layout}`}>
      <section className="hm-panel pt-card hero">
        <div className="pt-hero-top">
          <Art kind="quick" size={layout === 'phone' ? 56 : 64} />
          <span>
            <h2>{t('play.random')}</h2>
            <p>{t('play.randomHint')}</p>
          </span>
        </div>
        <button className="ui-btn primary big pt-find" onClick={onQuickMatch} data-testid="menu-quick">{t('menu.findOpponent')}</button>
      </section>
      <button className="hm-panel pt-rowbtn" onClick={() => setSheet('friend')} data-testid="menu-online">
        <Art kind="friend" size={48} />
        <span><b>{t('menu.playFriend')}</b><small>{t('play.friendHint')}</small></span>
        <IconChevron />
      </button>
      <button className="hm-panel pt-rowbtn" onClick={() => setSheet('bot')} data-testid="menu-bot">
        <Art kind="bot" size={48} />
        <span><b>{t('menu.vsBot')}</b><small>{t('play.botHint')}</small></span>
        <IconChevron />
      </button>
      <div className="pt-note">{t('play.sub')}</div>
      {sheet === 'friend' && (
        <Modal title={t('menu.playFriend')} onClose={() => setSheet(null)}>
          <div className="pt-sheet"><FriendBody onCreate={c => { setSheet(null); onCreate(c) }} onJoin={onJoin} joinError={joinError} /></div>
        </Modal>
      )}
      {sheet === 'bot' && (
        <Modal title={t('menu.vsBot')} onClose={() => setSheet(null)}>
          <div className="pt-sheet"><BotBody primary onPlayBot={(l, c) => { setSheet(null); onPlayBot(l, c) }} /></div>
        </Modal>
      )}
    </div>
  )
}
