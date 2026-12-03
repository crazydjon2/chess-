// Worker thread: the bot's thinking (see bot.js), so a long think never
// stalls the other games on the server.
import { parentPort } from 'worker_threads'
import { decide, searchMoves, STRENGTHS } from '../tools/balance/lib/ai/search.js'

parentPort.on('message', ({ id, job, worlds, color, mem, strength }) => {
  try {
    const think = job === 'decide' ? decide : searchMoves
    const res = think(worlds, color, mem, STRENGTHS[strength], Math.random)
    parentPort.postMessage({ id, res })
  } catch (e) {
    parentPort.postMessage({ id, error: e?.message ?? String(e) })
  }
})
