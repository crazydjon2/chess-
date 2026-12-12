// Serving the built client fast:
//   - text assets (js / css / svg / json) go out brotli- or gzip-compressed
//     (whichever the browser takes), each compressed ONCE (async, off the
//     event loop) and kept in memory — express.static alone sends them raw,
//     and the host doesn't compress for us;
//   - /assets/* are content-hashed by vite, so they never change under the
//     same name: browsers may keep them for a year without asking again;
//   - index.html must never be cached (it names the current asset hashes).
import { readFile } from 'fs/promises'
import path from 'path'
import zlib from 'zlib'
import { promisify } from 'util'

const brotli = promisify(zlib.brotliCompress)
const gzip = promisify(zlib.gzip)
const COMPRESSIBLE = /\.(js|css|svg|json|txt|map)$/i
const YEAR = 'public, max-age=31536000, immutable'

export function cacheHeaders(rel) {
  if (rel.startsWith('/assets/')) return YEAR
  // index.html — also every SPA route (/play, /room/AB12C …) that serves it
  if (!path.extname(rel) || /\.html?$/i.test(rel)) return 'no-cache'
  return 'public, max-age=86400' // sounds, icons, og images: a day
}

export function pickEncoding(acceptEncoding = '') {
  if (/\bbr\b/.test(acceptEncoding)) return 'br'
  if (/\bgzip\b/.test(acceptEncoding)) return 'gzip'
  return null
}

export function compressedStatic(root) {
  const base = path.resolve(root)
  const packed = new Map() // file -> Promise<{ br, gzip }>
  const pack = file => {
    let p = packed.get(file)
    if (!p) {
      p = readFile(file).then(async raw => ({
        br: await brotli(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }),
        gzip: await gzip(raw, { level: 9 }),
      }))
      p.catch(() => packed.delete(file))
      packed.set(file, p)
    }
    return p
  }
  return async (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next()
    let rel
    try { rel = decodeURIComponent(req.path) } catch { return next() }
    res.setHeader('Cache-Control', cacheHeaders(rel))
    if (!COMPRESSIBLE.test(rel)) return next()
    const enc = pickEncoding(req.headers['accept-encoding'])
    if (!enc) return next()
    const file = path.join(base, rel)
    if (!file.startsWith(base + path.sep)) return next()
    let body
    try { body = (await pack(file))[enc] } catch { return next() } // missing file → static / SPA fallback
    res.setHeader('Content-Encoding', enc)
    res.setHeader('Vary', 'Accept-Encoding')
    res.type(path.extname(file))
    res.setHeader('Content-Length', body.length)
    if (req.method === 'HEAD') return res.end()
    res.end(body)
  }
}
