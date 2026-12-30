// Daily challenge service: keeps today's (and the next couple of) days
// built and stored, records results, answers leaderboard/streak queries.
//
// Days are built by validate.js's buildDay (AI self-play, seconds to a
// couple of minutes) in a worker thread so games never stall. A built day
// is stored and never rebuilt once it has started — everyone plays the same day even
// across deploys. Without a DB (STATS=off) everything lives in memory.
import { Worker } from 'worker_threads'
import { createHash } from 'crypto'
import { dayKey, dayNumber, DAILY_EPOCH } from '../../client/src/game/daily.js'
import { GENERATOR_VERSION } from './generate.js'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS daily_days (
  day        TEXT PRIMARY KEY,   -- YYYY-MM-DD (UTC)
  spec       TEXT NOT NULL,      -- JSON, see generate.js
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS daily_results (
  day        TEXT NOT NULL,
  vid        TEXT NOT NULL,
  name       TEXT,
  best       INTEGER,            -- best winning score, NULL = no win yet
  spent      INTEGER,            -- of the best
  moves      INTEGER,            -- of the best
  attempts   INTEGER NOT NULL DEFAULT 0,
  wins       INTEGER NOT NULL DEFAULT 0,
  log        TEXT,               -- one letter per attempt: w win, x loss, n in progress
  taken      INTEGER,            -- of the best: enemy pieces' worth taken
  army       TEXT,               -- of the best: JSON { placed, cards } (kept, not shown yet)
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (day, vid)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS daily_results_best ON daily_results(day, best);
`

const DAY_MS = 86400000
// Attempts per day (an attempt starts when the battle does).
export const MAX_ATTEMPTS = 5

// Columns added after the table first shipped.
const ADDED = [['log', 'TEXT'], ['taken', 'INTEGER'], ['army', 'TEXT']]
const AHEAD = 2 // build today + this many days ahead

function shiftDay(key, n) {
  return new Date(Date.parse(key) + n * DAY_MS).toISOString().slice(0, 10)
}

// In-memory stand-in for the two tables.
function memoryStore() {
  const days = new Map()
  const results = new Map() // day -> Map(vid -> row)
  return {
    getSpec: key => days.get(key) ?? null,
    putSpec: (key, spec) => { if (!days.has(key)) days.set(key, spec) },
    dropStale: (after, v) => { for (const [k, s] of days) if (k > after && s.v !== v) days.delete(k) },
    getRow: (key, vid) => results.get(key)?.get(vid) ?? null,
    putRow: (row) => {
      if (!results.has(row.day)) results.set(row.day, new Map())
      results.get(row.day).set(row.vid, row)
    },
    rows: key => [...(results.get(key)?.values() ?? [])],
    daysWon: vid => [...results.entries()].filter(([, m]) => m.get(vid)?.wins > 0).map(([d]) => d),
    byVid: vid => [...results.values()].map(m => m.get(vid)).filter(Boolean),
  }
}

function sqlStore(db) {
  db.exec(SCHEMA)
  const cols = new Set(db.prepare('PRAGMA table_info(daily_results)').all().map(c => c.name))
  for (const [name, type] of ADDED) if (!cols.has(name)) db.exec(`ALTER TABLE daily_results ADD COLUMN ${name} ${type}`)
  const q = {
    getSpec: db.prepare('SELECT spec FROM daily_days WHERE day = ?'),
    putSpec: db.prepare('INSERT OR IGNORE INTO daily_days (day, spec, created_at) VALUES (?, ?, ?)'),
    dropStale: db.prepare("DELETE FROM daily_days WHERE day > ? AND json_extract(spec, '$.v') IS NOT ?"),
    getRow: db.prepare('SELECT * FROM daily_results WHERE day = ? AND vid = ?'),
    putRow: db.prepare(`INSERT INTO daily_results (day, vid, name, best, spent, moves, attempts, wins, log, taken, army, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(day, vid) DO UPDATE SET name = excluded.name, best = excluded.best, spent = excluded.spent,
        moves = excluded.moves, attempts = excluded.attempts, wins = excluded.wins, log = excluded.log,
        taken = excluded.taken, army = excluded.army, updated_at = excluded.updated_at`),
    rows: db.prepare('SELECT * FROM daily_results WHERE day = ?'),
    daysWon: db.prepare('SELECT day FROM daily_results WHERE vid = ? AND wins > 0 ORDER BY day DESC LIMIT 400'),
    byVid: db.prepare('SELECT * FROM daily_results WHERE vid = ? ORDER BY day DESC LIMIT 400'),
  }
  return {
    getSpec: key => { const r = q.getSpec.get(key); return r ? JSON.parse(r.spec) : null },
    putSpec: (key, spec) => q.putSpec.run(key, JSON.stringify(spec), Date.now()),
    dropStale: (after, v) => q.dropStale.run(after, v),
    getRow: (key, vid) => q.getRow.get(key, vid) ?? null,
    putRow: r => q.putRow.run(r.day, r.vid, r.name, r.best, r.spent, r.moves, r.attempts, r.wins, r.log ?? null, r.taken ?? null, r.army ?? null, r.updatedAt ?? Date.now()),
    rows: key => q.rows.all(key),
    daysWon: vid => q.daysWon.all(vid).map(r => r.day),
    byVid: vid => q.byVid.all(vid),
  }
}

// A player's public id in share links (/d/<n>/<code>): a short hash of the
// visitor id, so the link never carries the id itself.
export function challengeCode(vid) {
  return createHash('sha256').update(`mischess:${vid}`).digest('base64url').slice(0, 8)
}

// Consecutive days won, ending today (or yesterday — today's not over).
export function streakOf(days, today) {
  const set = new Set(days)
  let cur = set.has(today) ? today : shiftDay(today, -1)
  let n = 0
  while (set.has(cur)) { n++; cur = shiftDay(cur, -1) }
  return n
}

// Longest run of consecutive days won.
export function bestStreak(days) {
  const sorted = [...new Set(days)].sort()
  let best = 0, run = 0, prev = null
  for (const d of sorted) {
    run = prev && shiftDay(prev, 1) === d ? run + 1 : 1
    best = Math.max(best, run)
    prev = d
  }
  return best
}

// A row's attempts, oldest first: 'w' / 'x' / 'n' (still being played).
// Rows from before the log existed only know their counts.
export function attemptLog(row) {
  if (!row) return ''
  if (row.log != null) return row.log
  return 'x'.repeat(Math.max(0, (row.attempts ?? 0) - (row.wins ?? 0))) + 'w'.repeat(row.wins ?? 0)
}

// The streak plus the last 7 days (oldest first, today last): won or not.
export function streakInfo(days, today) {
  const set = new Set(days)
  return {
    streak: streakOf(days, today),
    week: Array.from({ length: 7 }, (_, i) => set.has(shiftDay(today, i - 6))),
  }
}

// Leaderboard order: more points first; ties → fewer moves, then earlier.
function byBest(a, b) {
  return b.best - a.best || a.moves - b.moves || a.updated_at - b.updated_at
}

// Rooky, the mascot: the AI's own winning runs from validating the day
// (validate.js, same dailyScore as players). They always sit in the table
// and take places like anyone; the client marks them as the mascot. On a
// tie the human goes first.
export const ROOKY = 'Rooky'
function standings(rows, spec) {
  const humans = rows.filter(r => r.best != null).sort(byBest)
  const bots = (spec?.aiScores ?? []).filter(Number.isFinite).sort((a, b) => b - a)
  const out = []
  let i = 0, j = 0
  while (i < humans.length || j < bots.length) {
    if (j >= bots.length || (i < humans.length && humans[i].best >= bots[j])) out.push(humans[i++])
    else out.push({ bot: true, best: bots[j++] })
  }
  return out
}

export function createDailyService({ db = null, build = null, log = console.log, autoBuild = true } = {}) {
  const store = db ? sqlStore(db) : memoryStore()
  const building = new Map() // key -> Promise
  let worker = null
  const pending = new Map() // key -> { resolve, reject } of builds sent to the worker

  // Default builder: a worker thread running validate.js's buildDay. If the
  // worker dies, every build it held fails (so the chain moves on) and the
  // next ensure() starts a new one.
  function workerBuild(key) {
    if (!worker) {
      const w = new Worker(new URL('./worker.js', import.meta.url))
      w.unref()
      w.on('message', msg => {
        const p = pending.get(msg.key)
        if (!p) return
        pending.delete(msg.key)
        if (msg.error) p.reject(new Error(msg.error)); else p.resolve(msg.spec)
      })
      const die = e => {
        if (worker !== w) return
        worker = null
        log('[daily] worker failed:', e)
        for (const p of pending.values()) p.reject(e instanceof Error ? e : new Error(`worker exited (${e})`))
        pending.clear()
      }
      w.on('error', die)
      w.on('exit', die)
      worker = w
    }
    return new Promise((resolve, reject) => {
      pending.set(key, { resolve, reject })
      worker.postMessage({ key })
    })
  }
  const builder = build ?? workerBuild

  // Builds run one at a time (single worker), in request order.
  let chain = Promise.resolve()
  function ensure(key) {
    if (store.getSpec(key)) return Promise.resolve(store.getSpec(key))
    if (building.has(key)) return building.get(key)
    const p = chain.then(async () => {
      if (store.getSpec(key)) return store.getSpec(key)
      const t = Date.now()
      const spec = await builder(key)
      const full = { ...spec, id: key, number: dayNumber(key) }
      store.putSpec(key, full)
      log(`[daily] built ${key} (#${full.number}) in ${((Date.now() - t) / 1000).toFixed(1)}s, budget ${full.budget}`)
      if (full.swap) log(`[daily] ${key}: the day's own theme and modifiers were too hard for the AI, replaced with ${full.enemy.archetype}, ${full.mods.map(m => m.id).join('+')}`)
      if (full.unvalidated) log(`[daily] WARNING ${key}: NOT VALIDATED, the AI won on no candidate; the day may be unwinnable and has no Rooky scores`)
      return store.getSpec(key)
    }).finally(() => building.delete(key))
    chain = p.catch(() => {})
    building.set(key, p)
    return p
  }

  function ensureAhead(now = Date.now()) {
    const today = dayKey(now)
    store.dropStale(today, GENERATOR_VERSION) // future days from an older generator
    for (let i = 0; i <= AHEAD; i++) ensure(shiftDay(today, i)).catch(e => log('[daily] build failed:', e))
  }

  // Today's spec, or null while it's still being built.
  function today(now = Date.now()) {
    const key = dayKey(now)
    const spec = store.getSpec(key)
    if (!spec && autoBuild) ensure(key).catch(() => {})
    return spec
  }

  function rowOf(key, vid, name) {
    const prev = store.getRow(key, vid)
    return {
      day: key, vid, name: name ?? prev?.name ?? null,
      best: prev?.best ?? null, spent: prev?.spent ?? null, moves: prev?.moves ?? null,
      attempts: prev?.attempts ?? 0, wins: prev?.wins ?? 0,
      log: attemptLog(prev), taken: prev?.taken ?? null, army: prev?.army ?? null,
      updated_at: prev?.updated_at ?? Date.now(),
    }
  }
  const save = row => store.putRow({ ...row, updatedAt: row.updated_at })

  // Attempts used today, the one in progress included.
  function attemptsUsed(key, vid) {
    return vid ? attemptLog(store.getRow(key, vid)).length : 0
  }
  const canStart = (key, vid) => attemptsUsed(key, vid) < MAX_ATTEMPTS

  // A battle began: that's an attempt, whatever happens next.
  function start(key, vid, name) {
    if (!vid) return true
    const row = rowOf(key, vid, name)
    if (row.log.length >= MAX_ATTEMPTS) return false
    row.log += 'n'
    row.attempts = row.log.length
    save(row)
    return true
  }

  // The attempt in progress was walked away from for good: a loss.
  function abandon(key, vid) {
    if (!vid) return
    const row = rowOf(key, vid)
    const i = row.log.lastIndexOf('n')
    if (i < 0) return
    row.log = row.log.slice(0, i) + 'x' + row.log.slice(i + 1)
    save(row)
  }

  function record(key, vid, name, r, army = null) {
    if (!vid) return null
    const row = rowOf(key, vid, name)
    const letter = r.won ? 'w' : 'x'
    const i = row.log.lastIndexOf('n')
    row.log = i < 0 ? row.log + letter : row.log.slice(0, i) + letter + row.log.slice(i + 1)
    row.attempts = row.log.length
    if (r.won) row.wins += 1
    const improved = r.won && (row.best == null || r.score > row.best || (r.score === row.best && r.moves < row.moves))
    if (improved) {
      Object.assign(row, { best: r.score, spent: r.spent, moves: r.moves, taken: r.taken ?? 0, updated_at: Date.now() })
      if (army) row.army = JSON.stringify(army)
    }
    save(row)
    return { improved }
  }

  // Your record across all days: the streak popover's numbers.
  function stats(vid, today) {
    const rows = vid ? store.byVid(vid) : []
    const played = rows.filter(r => attemptLog(r).length > 0)
    const won = played.filter(r => r.wins > 0)
    const dist = [0, 0, 0, 0, 0, 0] // first win on attempt 1..5, then "not cleared"
    let attemptsToWin = 0
    for (const r of played) {
      const log = attemptLog(r)
      const first = log.indexOf('w')
      if (first >= 0) { dist[Math.min(first, 4)]++; attemptsToWin += first + 1 }
      else if (r.day !== today || log.length >= MAX_ATTEMPTS) dist[5]++
    }
    const daysWon = won.map(r => r.day)
    return {
      played: played.length,
      cleared: won.length,
      avgAttempts: won.length ? Math.round((attemptsToWin / won.length) * 10) / 10 : null,
      dist,
      bestStreak: bestStreak(daysWon),
      ...streakInfo(daysWon, today),
    }
  }

  // Your last few days (newest first) for the rating page's day list.
  function history(vid, today, n = 14) {
    const out = []
    for (let i = 0; i < n; i++) {
      const key = shiftDay(today, -i)
      if (key < DAILY_EPOCH) break
      const rows = store.rows(key)
      const ranked = standings(rows, store.getSpec(key))
      const mine = vid ? rows.find(r => r.vid === vid) : null
      out.push({
        day: key, number: dayNumber(key),
        players: rows.length, finishers: ranked.filter(r => !r.bot).length,
        log: attemptLog(mine), best: mine?.best ?? null,
        rank: mine?.best != null ? ranked.findIndex(r => !r.bot && r.vid === vid) + 1 : null,
      })
    }
    return out
  }

  // What the menu tile and the result screen show.
  function board(key, vid, { top = 10, today = key } = {}) {
    const rows = store.rows(key)
    const ranked = standings(rows, store.getSpec(key))
    const finishers = ranked.filter(r => !r.bot).length
    const mine = vid ? rows.find(r => r.vid === vid) ?? null : null
    const rank = mine?.best != null ? ranked.findIndex(r => !r.bot && r.vid === vid) + 1 : null
    const entry = (r, i) => r.bot
      ? { rank: i + 1, name: ROOKY, bot: true, score: r.best, me: false, log: '' }
      : {
        rank: i + 1, name: r.name, score: r.best, me: r.vid === vid,
        log: attemptLog(r), spent: r.spent, moves: r.moves, taken: r.taken ?? null,
      }
    return {
      day: key,
      today,
      number: dayNumber(key),
      maxAttempts: MAX_ATTEMPTS,
      players: rows.length,
      finishers,
      placed: ranked.length, // everyone with a place: people who won + Rooky's runs
      top: ranked.slice(0, top).map(entry),
      // played (at least one attempt finished) and not won yet: they close
      // the table with 0 points and no rank — the day shows people playing.
      // Most attempts first.
      failed: rows
        .filter(r => r.best == null && attemptLog(r).replace(/n/g, '').length > 0)
        .sort((a, b) => attemptLog(b).replace(/n/g, '').length - attemptLog(a).replace(/n/g, '').length)
        .slice(0, Math.max(0, top - ranked.length))
        .map(r => ({ name: r.name, me: r.vid === vid, log: attemptLog(r).replace(/n/g, '') })),
      me: mine ? { ...(rank ? entry(mine, rank - 1) : {}), code: challengeCode(mine.vid), best: mine.best, spent: mine.spent, moves: mine.moves, taken: mine.taken ?? null, attempts: attemptLog(mine).length, wins: mine.wins, log: attemptLog(mine), rank } : null,
      ...streakInfo(vid ? store.daysWon(vid) : [], today), // streak always up to today
    }
  }

  // Whose day a share link's code points to: name, best and attempt row.
  function challenge(key, code) {
    if (typeof code !== 'string' || !/^[\w-]{8}$/.test(code)) return null
    const row = store.rows(key).find(r => challengeCode(r.vid) === code)
    if (!row) return null
    return { day: key, number: dayNumber(key), name: row.name || null, best: row.best ?? null, log: attemptLog(row).replace(/n/g, '') }
  }

  const streak = (vid, today) => (vid ? streakOf(store.daysWon(vid), today) : 0)
  return { ensure, ensureAhead, today, record, start, abandon, attemptsUsed, canStart, board, stats, history, challenge, streak, getSpec: store.getSpec }
}
