import { useState } from 'react'
import { createProject, listProjects } from '../data'
import { fmtLong } from '../domain/dates'
import { Card } from '../ui/components'
import { act } from '../ui/actions'
import { navigate, useQuery } from '../ui/hooks'

/** Liste des espaces projet et création d'un projet. */
export function ProjectsScreen() {
  const { data: projects, error } = useQuery(listProjects, [])
  const [name, setName] = useState('')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')

  const create = async () => {
    if (!name.trim() || !start || !end || end < start) return
    const p = createProject(name, start, end)
    if (await act(p)) navigate(`/p/${await p}/parametres`)
  }

  return (
    <div className="stack">
      <div className="page-head">
        <h1>Projets</h1>
        <span className="sub">Un espace par projet.</span>
      </div>
      {error && <div className="notice warn">Erreur : {error}</div>}
      {!projects && !error && <div className="muted">Démarrage de la base locale…</div>}
      {projects?.length === 0 && (
        <div className="empty">
          Aucun projet. Créez-en un ci-dessous
          {import.meta.env.DEV && ' ou chargez les données de démo (bouton en haut à droite)'}.
        </div>
      )}
      <div className="project-list">
        {projects?.map((p) => (
          <a key={p.id} className="card project-card" href={`#/p/${p.id}/parametres`}>
            <h2>{p.name}</h2>
            <div className="meta">
              {fmtLong(p.start_date)} → {fmtLong(p.end_date)}
            </div>
            <div className="meta">
              {p.phase_count} phase{p.phase_count > 1 ? 's' : ''} · {p.member_count} membre
              {p.member_count > 1 ? 's' : ''}
            </div>
          </a>
        ))}
      </div>
      <Card title="Nouveau projet" hint="Une première phase couvrant toute la période est créée ; découpez-la ensuite dans Paramètres.">
        <form
          className="form-row"
          onSubmit={(e) => {
            e.preventDefault()
            void create()
          }}
        >
          <input
            className="field boxed"
            style={{ width: 280 }}
            placeholder="Nom du projet"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <label className="inline">
            Du
            <input className="field boxed date" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
          <label className="inline">
            au
            <input className="field boxed date" type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
          </label>
          <button className="btn primary" type="submit" disabled={!name.trim() || !start || !end || end < start}>
            Créer le projet
          </button>
        </form>
      </Card>
    </div>
  )
}
