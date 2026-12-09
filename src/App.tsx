import { useState } from 'react'
import { listProjects, resetWithDemoData } from './data'
import { ProjectsScreen } from './screens/ProjectsScreen'
import { ReferentialScreen } from './screens/ReferentialScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { PlaceholderScreen } from './screens/PlaceholderScreen'
import { PlanScreen } from './screens/PlanScreen'
import { ToastHost } from './ui/components'
import { act, confirmAction } from './ui/actions'
import { navigate, useQuery, useRoute } from './ui/hooks'

/** Menu d'un projet, dans l'ordre de travail (SPEC §5). */
const PROJECT_NAV = [
  { slug: 'plan', label: 'Plan de charge', step: 1 },
  { slug: 'staffing', label: 'Staffing', step: 2 },
  { slug: 'realise', label: 'Réalisé', step: 3 },
  { slug: 'syntheses', label: 'Synthèses', step: 4 },
] as const

export default function App() {
  const route = useRoute()
  const parts = route.split('/').filter(Boolean)
  const projectId = parts[0] === 'p' ? parts[1] : undefined
  const section = projectId ? (parts[2] ?? 'plan') : parts[0]

  const { data: projects } = useQuery(listProjects, [])
  const [busy, setBusy] = useState(false)

  const reset = async () => {
    if (!confirmAction('Effacer toutes les données locales et charger les données de démo ?')) return
    setBusy(true)
    if (await act(resetWithDemoData(), 'Données de démo chargées.')) navigate('/')
    setBusy(false)
  }

  let screen
  if (projectId) {
    const nav = PROJECT_NAV.find((n) => n.slug === section)
    screen =
      section === 'parametres' ? (
        <SettingsScreen projectId={projectId} />
      ) : section === 'plan' ? (
        <PlanScreen projectId={projectId} />
      ) : nav ? (
        <PlaceholderScreen title={nav.label} projectId={projectId} />
      ) : null
  } else if (section === 'referentiel') {
    screen = <ReferentialScreen />
  } else {
    screen = <ProjectsScreen />
  }

  return (
    <>
      <header className="topbar">
        <a className="brand" href="#/">
          <img src="/favicon.svg" alt="" />
          <span>
            Plan<span className="cha">Cha</span>
          </span>
        </a>
        {projectId && (
          <>
            <span className="sep" />
            <select
              className="field project-picker"
              aria-label="Projet"
              value={projectId}
              onChange={(e) => navigate(`/p/${e.target.value}/${section}`)}
            >
              {projects?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <nav className="nav">
              {PROJECT_NAV.map((n) => (
                <a key={n.slug} href={`#/p/${projectId}/${n.slug}`} className={section === n.slug ? 'active' : ''}>
                  <span className="step">{n.step}</span>
                  {n.label}
                </a>
              ))}
              <a href={`#/p/${projectId}/parametres`} className={section === 'parametres' ? 'active' : ''}>
                ⚙ Paramètres
              </a>
            </nav>
          </>
        )}
        <span className="spacer" />
        <nav className="nav">
          <a href="#/" className={!projectId && section !== 'referentiel' ? 'active' : ''}>
            Projets
          </a>
          <a href="#/referentiel" className={section === 'referentiel' ? 'active' : ''}>
            Référentiel
          </a>
        </nav>
        {import.meta.env.DEV && (
          <button type="button" className="btn ghost small" onClick={reset} disabled={busy}>
            {busy ? 'Réinitialisation…' : '↺ Données de démo'}
          </button>
        )}
      </header>
      <main className="page">{screen}</main>
      <ToastHost />
    </>
  )
}
