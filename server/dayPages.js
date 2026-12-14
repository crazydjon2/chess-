// Static, crawlable pages for the daily challenge: /day/<n> (one per day:
// the board, the enemy, the day's twists, how many played, the best score —
// never anyone's army) and /days (the archive). Plain server HTML in English,
// so search engines see real content; the game itself stays at /daily.
import en from '../client/src/i18n/locales/en.js'

const SITE = 'https://mischess.com'
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const tr = (key, vars = {}) => String(en[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '')
const card = id => tr(`card.${id}.name`)
const cards = ids => (ids ?? []).map(card).join(', ')
const piece = id => tr(`piece.${id}`)

const GLYPH = {
  white: { king: '♔', queen: '♕', rook: '♖', bishop: '♗', knight: '♘', pawn: '♙' },
  black: { king: '♚', queen: '♛', rook: '♜', bishop: '♝', knight: '♞', pawn: '♟' },
}

function modText(m) {
  const vars = { n: m.n, price: m.price, card: m.card && card(m.card), cards: cards(m.cards), piece: m.piece && piece(m.piece) }
  return en[`daily.mod.${m.id}`] ? tr(`daily.mod.${m.id}`, vars) : m.id
}

export function dateLabel(key) {
  return new Intl.DateTimeFormat('en', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(key + 'T12:00:00Z'))
}

function boardHtml(spec) {
  const { rows, cols, blockedCells = [] } = spec.board
  const foe = spec.playerColor === 'white' ? 'black' : 'white'
  const blocked = new Set(blockedCells)
  const placed = spec.enemy?.placed ?? {}
  let html = `<div class="b" style="grid-template-columns:repeat(${cols},1fr)" role="img" aria-label="Day board, ${cols}×${rows}">`
  // from the player's side, like in the game: black sees rank 1 on top
  const ranks = Array.from({ length: rows }, (_, i) => (spec.playerColor === 'black' ? i + 1 : rows - i))
  const files = Array.from({ length: cols }, (_, i) => (spec.playerColor === 'black' ? cols - 1 - i : i))
  for (const r of ranks) {
    for (const f of files) {
      const cell = String.fromCharCode(97 + f) + r
      const cls = blocked.has(cell) ? 'x' : (f + r) % 2 ? 'l' : 'd'
      html += `<i class="${cls}">${placed[cell] ? GLYPH[foe][placed[cell]] ?? '' : ''}</i>`
    }
  }
  return html + '</div>'
}

const STYLE = `
body{margin:0;background:#2A1D19;color:#F4E9DA;font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:760px;margin:0 auto;padding:28px 20px 60px}
a{color:#F2B544}
.logo{font-weight:900;letter-spacing:.02em;font-size:22px;text-decoration:none;color:#FFF6E8}.logo b{color:#F2B544}
h1{font-size:30px;line-height:1.2;margin:22px 0 6px}
.sub{color:#CDBBA6;margin:0 0 22px}
.cta{display:inline-block;margin:6px 0 26px;padding:14px 24px;border-radius:14px;background:#F2B544;color:#16141F;font-weight:800;text-decoration:none;box-shadow:0 4px 0 #6E4B10}
.grid{display:grid;grid-template-columns:minmax(0,320px) 1fr;gap:26px;align-items:start}
@media(max-width:640px){.grid{grid-template-columns:1fr}}
.b{display:grid;gap:3px;background:#16141F;padding:6px;border-radius:12px;aspect-ratio:auto}
.b i{display:grid;place-items:center;aspect-ratio:1;font-style:normal;font-size:clamp(16px,4.2vw,30px);border-radius:4px;color:#16141F}
.b .l{background:#EBDDC8}.b .d{background:#B08A6E}.b .x{background:#3A2C26}
h2{font-size:18px;margin:0 0 8px}
ul{margin:0 0 18px;padding-left:20px}
.facts{display:flex;gap:18px;flex-wrap:wrap;margin:0 0 18px;color:#CDBBA6}.facts b{color:#FFF6E8}
nav.days{display:flex;justify-content:space-between;margin-top:30px}
.list a{display:block;padding:8px 0;border-bottom:1px solid #4A3328;text-decoration:none;color:#F4E9DA}.list a span{color:#CDBBA6}
footer{margin-top:40px;color:#9C8A78;font-size:14px}`

function page({ title, description, canonical, body }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(canonical)}">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<meta property="og:type" content="website"><meta property="og:site_name" content="Mischess">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(canonical)}"><meta property="og:image" content="${SITE}/og-daily.png">
<meta name="twitter:card" content="summary_large_image">
<style>${STYLE}</style></head><body><main>
<a class="logo" href="/"><b>MIS</b>CHESS</a>
${body}
<footer>Mischess is a free daily chess puzzle in the style of Wordle: one board a day, the same for everyone, 5 tries. Recruit your army on a coin budget; cards like meteor, freeze mine and shield bend the rules. <a href="/days">All days</a> · <a href="/">mischess.com</a></footer>
</main></body></html>`
}

// One day. info: { key, number, spec, players, finishers, best, today }
export function dayPage({ key, number, spec, players, finishers, best, today }) {
  const date = dateLabel(key)
  const boardTitle = en[`board.${spec.board.id}`] ?? spec.board.id
  const foe = spec.playerColor === 'white' ? 'black' : 'white'
  const army = Object.values(spec.enemy?.placed ?? {})
  const counts = ['king', 'queen', 'rook', 'bishop', 'knight', 'pawn'].map(p => [p, army.filter(x => x === p).length]).filter(([, n]) => n)
  const isToday = key === today
  const title = `Mischess #${number} — daily chess puzzle for ${date}`
  const description = `Chess wordle #${number} (${date}): beat a ${army.length}-piece ${foe} army on the ${boardTitle} board with a ${spec.budget}-coin budget, 5 tries. ${(spec.mods ?? []).map(modText).join('. ')}.`
  const body = `
<h1>Mischess #${number}: daily chess puzzle</h1>
<p class="sub">${esc(date)} · ${esc(boardTitle)} ${spec.board.cols}×${spec.board.rows} · same board for everyone</p>
<a class="cta" href="/daily?utm_source=day_page">${isToday ? 'Play today’s puzzle' : 'Play today’s puzzle instead'} →</a>
<div class="grid">
  ${boardHtml(spec)}
  <div>
    <div class="facts"><span>Budget <b>${spec.budget}</b> coins</span><span>You play <b>${spec.playerColor}</b></span>${players ? `<span><b>${players}</b> played</span>` : ''}${best != null ? `<span>Best score <b>${best}</b></span>` : ''}</div>
    <h2>The enemy army</h2>
    <ul>${counts.map(([p, n]) => `<li>${n} × ${esc(piece(p))}</li>`).join('')}</ul>
    ${spec.mods?.length ? `<h2>Today’s twists</h2><ul>${spec.mods.map(m => `<li>${esc(modText(m))}</li>`).join('')}</ul>` : ''}
    <h2>How it works</h2>
    <p>Buy pieces and cards with your coins, place them, then capture the enemy king. You get 5 tries; your best win counts. Points: coins left, enemy pieces taken${spec.speedMult ? ', and a speed bonus' : ''}.${finishers ? ` ${finishers} ${finishers === 1 ? 'player' : 'players'} cleared it.` : ''}</p>
  </div>
</div>
<nav class="days">${number > 1 ? `<a href="/day/${number - 1}">← #${number - 1}</a>` : '<span></span>'}${!isToday ? `<a href="/day/${number + 1}">#${number + 1} →</a>` : '<span></span>'}</nav>`
  return page({ title, description, canonical: `${SITE}/day/${number}`, body })
}

// The archive: days: [{ key, number, players, best }] newest first
export function daysPage(days) {
  const body = `
<h1>Mischess daily chess puzzles: all days</h1>
<p class="sub">A new chess puzzle every day since ${esc(dateLabel(days.at(-1)?.key ?? '2026-11-30'))}. Same board for everyone, 5 tries, cards that bend the rules.</p>
<a class="cta" href="/daily?utm_source=days_page">Play today’s puzzle →</a>
<div class="list">${days.map(d => `<a href="/day/${d.number}">#${d.number} · ${esc(dateLabel(d.key))} <span>${d.players ? `· ${d.players} played` : ''}${d.best != null ? ` · best ${d.best}` : ''}</span></a>`).join('')}</div>`
  return page({
    title: 'All Mischess daily chess puzzles — chess wordle archive',
    description: 'Every Mischess daily chess puzzle: the board, the enemy army and the day’s twists. A chess wordle with rule-breaking cards, free in your browser.',
    canonical: `${SITE}/days`,
    body,
  })
}

export function sitemap(numbers) {
  const urls = ['/', '/daily', '/days', ...numbers.map(n => `/day/${n}`)]
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map(u => `  <url><loc>${SITE}${u}</loc></url>`).join('\n')}\n</urlset>\n`
}
