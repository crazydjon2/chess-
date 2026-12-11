// My daily record: streak + last 7 days, totals, and on which attempt the
// first win of a day came (Wordle's guess distribution).
import { t, tn, getLang } from '../../i18n'
import { Flame } from '../daily/DailyBits'

// The last 7 days as date tiles, won days gold, today outlined.
export function StreakWeekRow({ week, today }) {
  const base = Date.parse((today ?? new Date().toISOString().slice(0, 10)) + 'T12:00:00Z')
  return (
    <div className="st-week">
      {week.map((on, i) => {
        const d = new Date(base - (6 - i) * 86400000)
        return <span key={i} className={`st-wd${on ? ' on' : ''}${i === 6 ? ' today' : ''}`}>{d.getUTCDate()}</span>
      })}
    </div>
  )
}

export function StatTiles({ stats }) {
  const pct = stats.played ? Math.round((stats.cleared / stats.played) * 100) : 0
  const avg = stats.avgAttempts == null ? '—' : new Intl.NumberFormat(getLang(), { maximumFractionDigits: 1 }).format(stats.avgAttempts)
  return (
    <div className="st-tiles">
      <span><b>{stats.played}</b><small>{t('daily.statPlayed')}</small></span>
      <span><b>{pct}%</b><small>{t('daily.statCleared')}</small></span>
      <span><b>{avg}</b><small>{t('daily.statAvg')}</small></span>
    </div>
  )
}

// `todayWin`: 1–5, the attempt today's first win came on (highlighted).
export function Distribution({ dist, todayWin }) {
  const max = Math.max(1, ...dist)
  return (
    <div className="st-dist">
      {dist.map((n, i) => (
        <div key={i} className="st-dist-row">
          <span className="st-dist-k">{i < 5 ? i + 1 : '✕'}</span>
          <span className="st-dist-track">
            <span className={`st-bar${todayWin === i + 1 ? ' me' : ''}${i === 5 ? ' miss' : ''}`} style={{ width: `max(28px, ${(n / max) * 100}%)` }}>{n}</span>
          </span>
        </div>
      ))}
    </div>
  )
}

export function StatsContent({ stats, today, todayLog }) {
  if (!stats) return <div className="hm-loading sm">…</div>
  const first = (todayLog ?? '').indexOf('w')
  return (
    <div className="st-body" data-testid="daily-stats">
      <div className="st-head">
        <Flame size={36} on={stats.streak > 0} />
        <span>
          <b>{stats.streak > 0 ? tn('daily.streak', stats.streak) : t('daily.noStreak')}</b>
          <small>{t('daily.bestStreak', { n: stats.bestStreak })} · {t('daily.streakIs')}</small>
        </span>
      </div>
      <StreakWeekRow week={stats.week} today={today} />
      <StatTiles stats={stats} />
      <div className="dl-cap">{t('daily.distTitle')}</div>
      <Distribution dist={stats.dist} todayWin={first >= 0 ? first + 1 : null} />
    </div>
  )
}
