import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

// Banc de mesure des calendriers (docs/PERF.md) : en développement et dans le build « perf », jamais en production.
if (import.meta.env.DEV || import.meta.env.MODE === 'perf') void import('./dev/perf')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
