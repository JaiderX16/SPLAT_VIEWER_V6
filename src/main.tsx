import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// Inter, served with the app (no render-blocking request to Google Fonts): one variable file per script.
import '@fontsource-variable/inter'
import './index.css'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <div style={{ height: '100dvh' }}>
      <App />
    </div>
  </StrictMode>,
)
