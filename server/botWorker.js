// Worker thread: the bot's thinking (see bot.js), so a long think never
// stalls the other games on the server.
import { parentPort } from 'worker_threads'
import { withRandom, seededRandom } from '../client/src/game/random.js'
import { decide, searchMoves, STRENGTHS } from '../tools/balance/lib/ai/search.js'

parentPort.on('message', ({ id, job, worlds, color, mem, strength, seed }) => {
  try {
    const think = job === 'decide' ? decide : searchMoves
    const rng = seed ? seededRandom(seed) : Math.random
    const res = withRandom(rng, () => think(worlds, color, mem, STRENGTHS[strength], rng))
    parentPort.postMessage({ id, res })
  } catch (e) {
    parentPort.postMessage({ id, error: e?.message ?? String(e) })
  }
})
