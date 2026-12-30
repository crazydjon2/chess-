// Link previews for /daily. Crawlers (Telegram, Discord, Reddit, X…) don't
// run JS, so the page's own <head> has to carry the daily card: the built
// index.html with its og:/twitter: tags swapped for the challenge's.
const SITE = 'https://mischess.com'

export function dailyMeta(number) {
  const title = `Mischess #${number} — daily chess challenge`
  return {
    title,
    description: 'Today’s chess puzzle: one enemy army, the same for everyone, 5 tries to beat it. Cards bend the rules. New board every day, free in your browser.',
    url: `${SITE}/daily`,
    image: `${SITE}/og/day/${number}.png`, // that day's starting board (ogImage.js dayCard)
    alt: `Mischess daily #${number}: today’s starting board, Rooky the rook asks: your move?`,
  }
}

// A "beat my score" link: the player's own result in the preview.
export function challengeMeta({ number, name, best, log }, code) {
  const who = name || 'A friend'
  const title = best != null
    ? `${who} scored ${best} on Mischess #${number}. Can you beat it?`
    : `${who} couldn't crack Mischess #${number} in ${log.length} ${log.length === 1 ? 'try' : 'tries'}. Can you?`
  return {
    title,
    description: 'A daily chess puzzle where cards bend the rules. Same board for everyone, 5 tries. Free, in your browser.',
    url: `${SITE}/d/${number}/${code}`,
    canonical: `${SITE}/daily`, // one indexed page, however many share links
    image: `${SITE}/og/c/${number}/${code}.png`,
    alt: best != null ? `${who}: ${best} points on Mischess daily #${number}` : `${who} on Mischess daily #${number}`,
  }
}

const esc = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

// Swap the preview tags in index.html; anything missing is left as is.
export function withMeta(html, m) {
  const set = (attr, key, value) => {
    const re = new RegExp(`(<meta\\s+${attr}="${key}"\\s+content=")[^"]*(")`)
    html = html.replace(re, `$1${esc(value)}$2`)
  }
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${esc(m.title)}</title>`)
  set('name', 'description', m.description)
  set('property', 'og:url', m.url)
  html = html.replace(/(<link\s+rel="canonical"\s+href=")[^"]*(")/, `$1${esc(m.canonical ?? m.url)}$2`)
  set('property', 'og:title', m.title)
  set('property', 'og:description', m.description)
  set('property', 'og:image', m.image)
  set('property', 'og:image:alt', m.alt)
  set('name', 'twitter:title', m.title)
  set('name', 'twitter:description', m.description)
  set('name', 'twitter:image', m.image)
  return html
}
