import { useEffect, useState } from 'react'
import { friendlyError, listProjects, onPersistError, resetWithDemoData, takeOverDatabase } from './data'
import { ProjectsScreen } from './screens/ProjectsScreen'
import { ReferentialScreen } from './screens/ReferentialScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { PlanScreen } from './screens/PlanScreen'
import { StaffingScreen } from './screens/StaffingScreen'
import { SynthesesScreen } from './screens/SynthesesScreen'
import { ToastHost } from './ui/components'
import { ConfirmHost } from './ui/confirm'
import { act, confirmAction, showToast } from './ui/actions'
import { navigate, useDbOwnership, useQuery, useRoute } from './ui/hooks'

/** Menu d'un projet, dans l'ordre de travail (SPEC §5). */
const PROJECT_NAV = [
  { slug: 'plan', label: 'Plan de charge', step: 1 },
  { slug: 'staffing', label: 'Staffing', step: 2 },
  { slug: 'syntheses', label: 'Synthèses', step: 3 },
] as const

export default function App() {
  const ownership = useDbOwnership()
  if (ownership === 'elsewhere' || ownership === 'lost') return <OpenElsewhere lost={ownership === 'lost'} />
  return <Workspace />
}

/** Base détenue par un autre onglet : PlanCha ne s'ouvre que dans un onglet à la fois. */
function OpenElsewhere({ lost }: { lost: boolean }) {
  return (
    <main className="page elsewhere">
      <div className="card">
        <h1>
          Plan<span className="cha">Cha</span> est ouvert dans un autre onglet
        </h1>
        <p className="muted">
          {lost
            ? 'Vous avez repris PlanCha dans un autre onglet. Cet onglet ne peut plus modifier les données.'
            : 'Les données sont enregistrées dans ce navigateur et ne peuvent être modifiées que depuis un seul onglet à la fois.'}
        </p>
        <button type="button" className="btn primary" onClick={takeOverDatabase}>
          Utiliser ici
        </button>
        <p className="muted small">L’autre onglet ne pourra plus rien modifier ; ce qui y a déjà été saisi est conservé.</p>
      </div>
    </main>
  )
}

function Workspace() {
  const route = useRoute()
  const parts = route.split('/').filter(Boolean)
  const projectId = parts[0] === 'p' ? parts[1] : undefined
  const section = projectId ? (parts[2] ?? 'plan') : parts[0]
  const sub = projectId ? parts[3] : undefined
  const focusDate = sub && /^\d{4}-\d{2}-\d{2}$/.test(sub) ? sub : undefined

  const { data: projects } = useQuery(listProjects, [])
  const [busy, setBusy] = useState(false)
  // Saisie déjà affichée dont l'enregistrement échoue : l'écran est revenu à ce qui est enregistré.
  useEffect(() => onPersistError((e) => showToast(friendlyError(e), 'error')), [])

  const reset = async () => {
    if (
      !(await confirmAction('Effacer toutes les données locales et charger les données de démo ?', {
        title: 'Données de démo',
        confirmLabel: 'Effacer et charger',
        danger: true,
      }))
    )
      return
    setBusy(true)
    if (await act(resetWithDemoData(), 'Données de démo chargées.')) navigate('/')
    setBusy(false)
  }

  let screen
  if (projectId) {
    screen =
      section === 'parametres' ? (
        <SettingsScreen projectId={projectId} />
      ) : section === 'plan' ? (
        <PlanScreen projectId={projectId} />
      ) : section === 'staffing' || section === 'realise' ? (
        // Le réalisé se saisit dans le Staffing (SPEC 1.6) : les anciens liens « realise » y mènent.
        <StaffingScreen projectId={projectId} focus={focusDate} />
      ) : section === 'syntheses' ? (
        <SynthesesScreen projectId={projectId} view={sub === 'alertes' ? 'alertes' : 'projet'} />
      ) : null
  } else if (section === 'referentiel') {
    screen = <ReferentialScreen />
  } else {
    screen = <ProjectsScreen />
  }

  return (
    <>
      <header className="topbar">
        <a className="brand" href="#/" aria-label="PlanCha : projets">
          <img src="/favicon.svg" alt="" />
          <span className="brand-name">
            Plan<span className="cha">Cha</span>
          </span>
        </a>
        {projectId ? (
          <>
            <span className="crumb-sep" aria-hidden="true">
              /
            </span>
            <select
              className="project-picker"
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
            <nav className="nav" aria-label="Étapes du projet">
              {PROJECT_NAV.map((n) => (
                <a
                  key={n.slug}
                  href={`#/p/${projectId}/${n.slug}`}
                  className={section === n.slug ? 'active' : ''}
                  title={`Étape ${n.step}`}
                  aria-current={section === n.slug ? 'page' : undefined}
                >
                  {n.label}
                </a>
              ))}
            </nav>
            <span className="spacer" />
            <nav className="nav">
              <a
                href={`#/p/${projectId}/parametres`}
                className={section === 'parametres' ? 'active' : ''}
                aria-label="Paramètres"
                title="Paramètres du projet : phases, sprints, rôles et stratégies, CJM, membres"
              >
                <span aria-hidden="true">⚙</span> <span className="hide-md">Paramètres</span>
              </a>
            </nav>
            <span className="topbar-sep" />
            <nav className="nav secondary">
              <a href="#/">Projets</a>
              <a href="#/referentiel">Référentiel</a>
            </nav>
          </>
        ) : (
          <>
            {/* Hors projet : Projets et Référentiel restent à droite, à la même place que dans un projet. */}
            <span className="spacer" />
            <nav className="nav secondary">
              <a href="#/" className={section !== 'referentiel' ? 'active' : ''} aria-current={section !== 'referentiel' ? 'page' : undefined}>
                Projets
              </a>
              <a href="#/referentiel" className={section === 'referentiel' ? 'active' : ''} aria-current={section === 'referentiel' ? 'page' : undefined}>
                Référentiel
              </a>
            </nav>
          </>
        )}
        {/* Données de démo : en développement, et dans le build « perf » (banc de mesure, docs/PERF.md). */}
        {(import.meta.env.DEV || import.meta.env.MODE === 'perf') && (
          <button type="button" className="btn ghost small" onClick={reset} disabled={busy} title="Recharger les données de démo">
            {busy ? '…' : '↺'}
            <span className="hide-md">{busy ? ' Réinitialisation' : ' Données de démo'}</span>
          </button>
        )}
      </header>
      <main className="page">{screen}</main>
      <ToastHost />
      <ConfirmHost />
    </>
  )
}
