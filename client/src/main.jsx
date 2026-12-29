import { createRoot } from 'react-dom/client'
import { BrowserRouter, HashRouter } from 'react-router'
import './theme/tokens.css'
import './theme/base.css'
import App from './App.jsx'
import { SkinProvider } from './skins/SkinContext'
import { applyTheme, savedThemeId } from './theme/themes'
import { installInteractions } from './theme/interactions'
import { trackVisit } from './analytics'
import { initTelegram } from './telegram'
import { getLang, langReady } from './i18n'

applyTheme(savedThemeId())
installInteractions()
initTelegram()
trackVisit(getLang())

// No StrictMode wrapper — its dev-mode double-render/double-effect pass
// made every screen switch do its mount work twice (including OnlineApp's
// socket connect→disconnect→connect churn), which is exactly the moment
// the page-transition animations start; the doubled long task ate their
// first frames and the card entrances visibly stuttered. Production
// builds never ran the doubles anyway, so this only changes (improves)
// how dev feels.
// the first render waits for the language file (one small fetch) so the UI
// never flashes in the fallback language
// The portal build is served from a portal's file host (no server routes):
// the screen lives in the #hash instead of the path.
const Router = import.meta.env.MODE === 'portal' ? HashRouter : BrowserRouter

langReady.then(() => createRoot(document.getElementById('root')).render(
  <Router>
    <SkinProvider>
      <App />
    </SkinProvider>
  </Router>,
))
