import { describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import zlib from 'zlib'
import { cacheHeaders, pickEncoding, compressedStatic } from './staticFiles.js'

describe('static client files', () => {
  it('caches hashed assets for a year, pages never', () => {
    expect(cacheHeaders('/assets/index-abc.js')).toMatch(/immutable/)
    expect(cacheHeaders('/')).toBe('no-cache')
    expect(cacheHeaders('/play')).toBe('no-cache')
    expect(cacheHeaders('/room/AB12C')).toBe('no-cache')
    expect(cacheHeaders('/index.html')).toBe('no-cache')
    expect(cacheHeaders('/sounds/move.wav')).toMatch(/max-age=86400/)
  })
  it('prefers brotli, then gzip', () => {
    expect(pickEncoding('gzip, deflate, br')).toBe('br')
    expect(pickEncoding('gzip')).toBe('gzip')
    expect(pickEncoding('')).toBe(null)
  })
  it('sends a compressed asset that decodes to the file', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cs-'))
    mkdirSync(path.join(root, 'assets'))
    const text = 'console.log("hi");'.repeat(200)
    writeFileSync(path.join(root, 'assets', 'a.js'), text)
    const mw = compressedStatic(root)
    const headers = {}
    let body = null
    const res = { setHeader: (k, v) => { headers[k] = v }, type: () => {}, end: b => { body = b } }
    let nexted = false
    await mw({ method: 'GET', path: '/assets/a.js', headers: { 'accept-encoding': 'br' } }, res, () => { nexted = true })
    expect(nexted).toBe(false)
    expect(headers['Content-Encoding']).toBe('br')
    expect(zlib.brotliDecompressSync(body).toString()).toBe(text)
    // a missing file and a path escaping the root fall through
    for (const p of ['/assets/nope.js', '/../secret.js']) {
      nexted = false
      await mw({ method: 'GET', path: p, headers: { 'accept-encoding': 'gzip' } }, res, () => { nexted = true })
      expect(nexted).toBe(true)
    }
  })
})
