// Worker thread: builds one day at a time (see service.js) so the AI
// self-play in validate.js never blocks the game server's event loop.
import { parentPort } from 'worker_threads'
import { buildDay } from './validate.js'

parentPort.on('message', ({ key }) => {
  try {
    parentPort.postMessage({ key, spec: buildDay(key) })
  } catch (e) {
    parentPort.postMessage({ key, error: e?.message ?? String(e) })
  }
})
