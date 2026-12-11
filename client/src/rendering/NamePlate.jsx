import { useState } from 'react'
import { t } from '../i18n'
import { useNickname } from '../nickname'
import Modal from './ui/Modal'

// Rename dialog — the name chip below, and the phone's profile sheet.
export function RenameModal({ onClose }) {
  const [nickname, setNickname] = useNickname()
  const [draft, setDraft] = useState(nickname)
  const done = () => { const v = draft.trim(); if (v) setNickname(v); onClose() }
  return (
    <Modal title={t('lobby.nickname')} onClose={onClose}>
      <input
        className="po-nick-input"
        type="text"
        value={draft}
        maxLength={20}
        autoFocus
        onChange={e => setDraft(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') done() }}
        aria-label={t('lobby.nickname')}
        data-testid="nick-input"
      />
      <button className="ui-btn primary big po-modal-submit" onClick={done}>{t('common.done')}</button>
    </Modal>
  )
}

export const initialOf = name => (name || '?').trim().charAt(0).toUpperCase() || '?'

// The player's name chip with rename — on every non-game screen header.
export default function NamePlate() {
  const [nickname] = useNickname()
  const [open, setOpen] = useState(false)
  return (
    <>
      <button className="po-me" onClick={() => setOpen(true)} aria-label={t('lobby.nickname')} data-testid="nick-btn">
        <span className="po-me-ini">{initialOf(nickname)}</span>
        <span className="po-me-name">{nickname || t('lobby.player')}</span>
      </button>
      {open && <RenameModal onClose={() => setOpen(false)} />}
    </>
  )
}
