import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { dailyMeta, withMeta } from './ogMeta.js'

describe('daily link preview', () => {
  it('swaps every preview tag of the real index.html', () => {
    const html = readFileSync(new URL('../client/index.html', import.meta.url), 'utf8')
    const out = withMeta(html, dailyMeta(7))
    expect(out).toContain('<title>Mischess #7 — daily chess wordle with a twist</title>')
    expect(out).toContain('<meta property="og:title" content="Mischess #7 — daily chess wordle with a twist" />')
    expect(out).toContain('<meta property="og:url" content="https://mischess.com/daily" />')
    expect(out).toContain('<meta property="og:image" content="https://mischess.com/og-daily.png" />')
    expect(out).toContain('<meta name="twitter:image" content="https://mischess.com/og-daily.png" />')
    expect(out).not.toContain('https://mischess.com/og.png')
    expect(out).not.toContain('chess, but the cards break the rules</title>')
  })
})
