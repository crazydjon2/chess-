import { useState } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../i18n'
import { NEEDS_NOTICE, statsChoice, setStatsChoice } from '../consent'
import { sendNoTrack } from '../net/socket'
import './StatsNotice.css'

// Portal build only: one line at the bottom until the player picks.
// Rendered into <body>: the menu layout's transforms would pin a fixed bar to itself.
export default function StatsNotice() {
  const [open, setOpen] = useState(() => NEEDS_NOTICE && statsChoice() == null)
  if (!open) return null
  function pick(value) {
    setStatsChoice(value)
    if (value === 'no') sendNoTrack()
    setOpen(false)
  }
  return createPortal(
    <div className="stats-notice" role="dialog" aria-live="polite">
      <span>{t('consent.text')}</span>
      <button type="button" className="ui-btn" onClick={() => pick('no')}>{t('consent.no')}</button>
      <button type="button" className="ui-btn primary" onClick={() => pick('yes')}>{t('consent.ok')}</button>
    </div>,
    document.body,
  )
}
