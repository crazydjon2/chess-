// Link previews for /daily. Crawlers (Telegram, Discord, Reddit, X…) don't
// run JS, so the page's own <head> has to carry the daily card: the built
// index.html with its og:/twitter: tags swapped for the challenge's.
const SITE = 'https://mischess.com'

export function dailyMeta(number) {
  const title = `Mischess #${number} — daily chess wordle with a twist`
  return {
    title,
    description: 'Today’s chess puzzle: one enemy army, the same for everyone, 5 tries to beat it. Cards bend the rules. New board every day, free in your browser.',
    url: `${SITE}/daily`,
    image: `${SITE}/og-daily.png`,
    alt: 'Today’s board is up: a tilted chess board with a hidden card, Rooky the rook asks: your move?',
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
  html = html.replace(/(<link\s+rel="canonical"\s+href=")[^"]*(")/, `$1${esc(m.url)}$2`)
  set('property', 'og:title', m.title)
  set('property', 'og:description', m.description)
  set('property', 'og:image', m.image)
  set('property', 'og:image:alt', m.alt)
  set('name', 'twitter:title', m.title)
  set('name', 'twitter:description', m.description)
  set('name', 'twitter:image', m.image)
  return html
}
