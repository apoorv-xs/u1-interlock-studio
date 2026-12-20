import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import './styles.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary
      fallback={(error, reset) => (
        <div
          style={{
            minHeight: '100vh',
            background: '#0e1116',
            color: '#eaedf2',
            display: 'grid',
            placeItems: 'center',
            padding: 24,
            fontFamily: 'Inter, system-ui, sans-serif',
          }}
        >
          <div style={{ maxWidth: 480, textAlign: 'center' }}>
            <h1 style={{ fontSize: 20, marginBottom: 8 }}>U1 Interlock Studio recovered from an error</h1>
            <p style={{ color: '#98a5b5', fontSize: 13 }}>{error?.message || 'Unexpected rendering issue.'}</p>
            <button
              onClick={reset}
              style={{
                marginTop: 12,
                padding: '8px 16px',
                borderRadius: 8,
                border: '1px solid #d97a3a',
                background: '#d97a3a',
                color: '#140d07',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Reload Studio
            </button>
          </div>
        </div>
      )}
    >
      <App />
    </ErrorBoundary>
  </StrictMode>
)
