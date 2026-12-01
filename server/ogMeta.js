// Link previews for /daily. Crawlers (Telegram, Discord, Reddit, X…) don't
// run JS, so the page's own <head> has to carry the daily card: the built
// index.html with its og:/twitter: tags swapped for the challenge's.
const SITE = 'https://mischess.com'

export function dailyMeta(number) {
  const title = `Mischess Daily Challenge #${number}`
  return {
    title,
    description: 'One enemy army, the same for everyone. Beat it with fewer coins and moves — new challenge every day.',
    url: `${SITE}/daily`,
    image: `${SITE}/og-daily.png`,
    alt: 'Today’s enemy army stands on the board — a lone white king, empty slots to recruit, a #1 trophy.',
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
  set('property', 'og:title', m.title)
  set('property', 'og:description', m.description)
  set('property', 'og:image', m.image)
  set('property', 'og:image:alt', m.alt)
  set('name', 'twitter:title', m.title)
  set('name', 'twitter:description', m.description)
  set('name', 'twitter:image', m.image)
  return html
}
