// Daily challenge service: keeps today's (and the next couple of) days
// built and stored, records results, answers leaderboard/streak queries.
//
// Days are built by validate.js's buildDay (AI self-play, seconds to a
// couple of minutes) in a worker thread so games never stall. A built day
// is stored and never rebuilt once it has started — everyone plays the same day even
// across deploys. Without a DB (STATS=off) everything lives in memory.
import { Worker } from 'worker_threads'
import { dayKey, dayNumber } from '../../client/src/game/daily.js'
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
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (day, vid)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS daily_results_best ON daily_results(day, best);
`

const DAY_MS = 86400000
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
  }
}

function sqlStore(db) {
  db.exec(SCHEMA)
  const q = {
    getSpec: db.prepare('SELECT spec FROM daily_days WHERE day = ?'),
    putSpec: db.prepare('INSERT OR IGNORE INTO daily_days (day, spec, created_at) VALUES (?, ?, ?)'),
    dropStale: db.prepare("DELETE FROM daily_days WHERE day > ? AND json_extract(spec, '$.v') IS NOT ?"),
    getRow: db.prepare('SELECT * FROM daily_results WHERE day = ? AND vid = ?'),
    putRow: db.prepare(`INSERT INTO daily_results (day, vid, name, best, spent, moves, attempts, wins, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(day, vid) DO UPDATE SET name = excluded.name, best = excluded.best, spent = excluded.spent,
        moves = excluded.moves, attempts = excluded.attempts, wins = excluded.wins, updated_at = excluded.updated_at`),
    rows: db.prepare('SELECT * FROM daily_results WHERE day = ?'),
    daysWon: db.prepare('SELECT day FROM daily_results WHERE vid = ? AND wins > 0 ORDER BY day DESC LIMIT 400'),
  }
  return {
    getSpec: key => { const r = q.getSpec.get(key); return r ? JSON.parse(r.spec) : null },
    putSpec: (key, spec) => q.putSpec.run(key, JSON.stringify(spec), Date.now()),
    dropStale: (after, v) => q.dropStale.run(after, v),
    getRow: (key, vid) => q.getRow.get(key, vid) ?? null,
    putRow: r => q.putRow.run(r.day, r.vid, r.name, r.best, r.spent, r.moves, r.attempts, r.wins, r.updatedAt ?? Date.now()),
    rows: key => q.rows.all(key),
    daysWon: vid => q.daysWon.all(vid).map(r => r.day),
  }
}

// Consecutive days won, ending today (or yesterday — today's not over).
export function streakOf(days, today) {
  const set = new Set(days)
  let cur = set.has(today) ? today : shiftDay(today, -1)
  let n = 0
  while (set.has(cur)) { n++; cur = shiftDay(cur, -1) }
  return n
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

  function record(key, vid, name, r) {
    if (!vid) return null
    const prev = store.getRow(key, vid)
    const row = {
      day: key, vid, name: name ?? prev?.name ?? null,
      best: prev?.best ?? null, spent: prev?.spent ?? null, moves: prev?.moves ?? null,
      attempts: (prev?.attempts ?? 0) + 1,
      wins: (prev?.wins ?? 0) + (r.won ? 1 : 0),
      updated_at: prev?.updated_at ?? Date.now(),
    }
    const improved = r.won && (row.best == null || r.score > row.best || (r.score === row.best && r.moves < row.moves))
    if (improved) Object.assign(row, { best: r.score, spent: r.spent, moves: r.moves, updated_at: Date.now() })
    store.putRow({ ...row, updatedAt: row.updated_at })
    return { improved }
  }

  // What the menu tile and the result screen show.
  function board(key, vid, { top = 10, today = key } = {}) {
    const rows = store.rows(key)
    const ranked = rows.filter(r => r.best != null).sort(byBest)
    const mine = vid ? rows.find(r => r.vid === vid) ?? null : null
    const rank = mine?.best != null ? ranked.findIndex(r => r.vid === vid) + 1 : null
    return {
      day: key,
      today,
      number: dayNumber(key),
      players: rows.length,
      finishers: ranked.length,
      top: ranked.slice(0, top).map((r, i) => ({ rank: i + 1, name: r.name, score: r.best, me: r.vid === vid })),
      me: mine ? { best: mine.best, spent: mine.spent, moves: mine.moves, attempts: mine.attempts, wins: mine.wins, rank } : null,
      ...streakInfo(vid ? store.daysWon(vid) : [], today), // streak always up to today
    }
  }

  return { ensure, ensureAhead, today, record, board, getSpec: store.getSpec }
}
