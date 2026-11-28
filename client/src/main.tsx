import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

// Screens are loaded on demand. If a tab was opened before a new version was
// deployed, its old screen files no longer exist on the server — reload once
// to pick up the new version instead of showing a broken screen.
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault()
  try {
    const last = Number(sessionStorage.getItem('chunkReloadAt') || 0)
    if (Date.now() - last < 30_000) return // avoid a reload loop
    sessionStorage.setItem('chunkReloadAt', String(Date.now()))
  } catch { /* storage unavailable — still reload */ }
  window.location.reload()
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
