import { useEffect, useState } from 'react'
import { getDatabaseStatus, resetWithDemoData, type DatabaseStatus } from './data'

function App() {
  const [status, setStatus] = useState<DatabaseStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = () =>
    getDatabaseStatus()
      .then((s) => {
        setStatus(s)
        setError(null)
      })
      .catch((e: unknown) => setError(String(e)))

  useEffect(() => {
    void refresh()
  }, [])

  const reset = async () => {
    if (!confirm('Effacer toutes les données locales et charger les données de démo ?')) return
    setBusy(true)
    try {
      await resetWithDemoData()
      await refresh()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main style={{ padding: '2rem', fontFamily: 'system-ui, sans-serif' }}>
      <h1>PlanCha</h1>
      <p>Gestion du plan de charge et calcul de rentabilité.</p>

      <section>
        <h2>Base locale</h2>
        {error && <p style={{ color: '#B42318' }}>Erreur : {error}</p>}
        {!error && !status && <p>Démarrage de la base…</p>}
        {status && (
          <p>
            PostgreSQL {status.postgresVersion} (PGlite, stockée dans ce navigateur) ·{' '}
            {status.appliedMigrations.length} migration(s) appliquée(s)
          </p>
        )}
        {import.meta.env.DEV && (
          <button type="button" onClick={reset} disabled={busy || !status}>
            {busy ? 'Réinitialisation…' : 'Réinitialiser avec les données de démo'}
          </button>
        )}
      </section>
    </main>
  )
}

export default App
