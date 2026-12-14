import { useState } from 'react'
import {
  addCjm,
  addKeyDate,
  addMember,
  addPhase,
  addProjectRole,
  appendSprint,
  deleteCjm,
  deleteKeyDate,
  deletePhase,
  deleteProject,
  deleteSprint,
  getProjectSettings,
  listHolidayOverrides,
  listPersons,
  listRolesNotInProject,
  movePhase,
  regenerateSprints,
  removeMember,
  removeProjectRole,
  setMemberRole,
  setRoleStrategy,
  STRATEGIES,
  updateCjm,
  updateKeyDate,
  updatePhase,
  updateProject,
  updateSprint,
  type ProjectSettings,
  type Strategy,
} from '../data'
import { addDays, diffDays, fmtShort, todayIso, type IsoDate } from '../domain/dates'
import { holidaySet, workingDays } from '../domain/holidays'
import { checkPhases } from '../domain/planning'
import { Card, Field, IconButton } from '../ui/components'
import { act, confirmAction, fmtEur, parseNum } from '../ui/actions'
import { navigate, useQuery } from '../ui/hooks'

const PHASE_COLORS = ['#e8e6fb', '#ded2fc', '#cdbdfa', '#bcaaf7', '#a99af0', '#d9d4f7', '#c4bbf4']

/** ⚙ Paramètres : une seule page en cartes, enregistrement automatique (SPEC §5). */
export function SettingsScreen({ projectId }: { projectId: string }) {
  const { data: s, error } = useQuery(() => getProjectSettings(projectId), [projectId])
  const { data: overrides } = useQuery(listHolidayOverrides, [])

  if (error) return <div className="notice warn">Erreur : {error}</div>
  if (!s || !overrides) return <div className="muted">Chargement…</div>

  const holidays = holidaySet(s.project.start_date, s.project.end_date, overrides)

  return (
    <div className="stack">
      <div className="page-head">
        <h1>⚙ Paramètres</h1>
        <span className="sub">Enregistrement automatique · non versionné</span>
      </div>
      <div className="grid">
        <ProjectCard s={s} />
        <KeyDatesCard s={s} />
        <PhasesCard s={s} holidays={holidays} />
        <SprintsCard s={s} />
        <RolesCard s={s} />
        <MembersCard s={s} />
      </div>
    </div>
  )
}

// ───────────── Projet ─────────────

function ProjectCard({ s }: { s: ProjectSettings }) {
  const p = s.project
  const remove = async () => {
    if (
      !(await confirmAction(`Supprimer définitivement le projet « ${p.name} » et toutes ses données ?`, {
        title: 'Supprimer le projet',
        confirmLabel: 'Supprimer définitivement',
        danger: true,
      }))
    )
      return
    if (await act(deleteProject(p.id), 'Projet supprimé.')) navigate('/')
  }
  return (
    <Card
      title="Projet"
      actions={
        <button type="button" className="btn ghost small" onClick={remove}>
          Supprimer le projet
        </button>
      }
    >
      <table className="t">
        <tbody>
          <tr>
            <td style={{ width: 160 }}>Nom</td>
            <td>
              <Field value={p.name} onCommit={(v) => act(updateProject(p.id, { name: v }))} validate={required} />
            </td>
          </tr>
          <tr>
            <td>Période</td>
            <td>
              <div className="form-row">
                <Field
                  type="date"
                  value={p.start_date}
                  onCommit={(v) => act(updateProject(p.id, { start_date: v }))}
                  validate={(v) => (v > p.end_date ? 'Le début doit précéder la fin.' : null)}
                  ariaLabel="Début du projet"
                />
                →
                <Field
                  type="date"
                  value={p.end_date}
                  onCommit={(v) => act(updateProject(p.id, { end_date: v }))}
                  validate={(v) => (v < p.start_date ? 'La fin doit suivre le début.' : null)}
                  ariaLabel="Fin du projet"
                />
              </div>
            </td>
          </tr>
          <tr>
            <td>Seuil de marge</td>
            <td>
              <div className="form-row">
                <Field
                  type="number"
                  width={70}
                  value={Math.round(p.margin_threshold * 1000) / 10}
                  onCommit={(v) => act(updateProject(p.id, { margin_threshold: parseNum(v) / 100 }))}
                  validate={(v) => (parseNum(v) >= 0 && parseNum(v) <= 100 ? null : 'Entre 0 et 100 %.')}
                  ariaLabel="Seuil de marge"
                />
                <span className="muted">% — une marge en dessous s'affiche en orange.</span>
              </div>
            </td>
          </tr>
          <tr>
            <td>Taux de congés</td>
            <td>
              <div className="form-row">
                <Field
                  type="number"
                  width={70}
                  value={Math.round(p.leave_rate * 1000) / 10}
                  onCommit={(v) => act(updateProject(p.id, { leave_rate: Math.round(parseNum(v) * 10) / 1000 }))}
                  validate={(v) => (parseNum(v) >= 0 && parseNum(v) <= 100 ? null : 'Entre 0 et 100 %.')}
                  ariaLabel="Taux de congés"
                />
                <span className="muted">
                  % des jours ouvrés de chaque phase où une ressource générique est absente. Proposé par défaut à chaque répartition, rôle
                  par rôle ; les répartitions déjà faites gardent leur taux.
                </span>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </Card>
  )
}

const required = (v: string) => (v.trim() ? null : 'Valeur requise.')

// ───────────── Frise ─────────────

function Timeline({ s }: { s: ProjectSettings }) {
  const from = s.project.start_date
  const span = Math.max(1, diffDays(from, s.project.end_date) + 1)
  const pos = (d: IsoDate) => `${Math.min(100, Math.max(0, (diffDays(from, d) / span) * 100))}%`
  const width = (a: IsoDate, b: IsoDate) => `${Math.max(0.3, ((diffDays(a, b) + 1) / span) * 100)}%`
  const today = todayIso()
  return (
    <div className="timeline" aria-label="Frise du projet">
      {s.phases.map((ph, i) => (
        <div
          key={ph.id}
          className="tl-phase"
          title={`${ph.name} : ${fmtShort(ph.start_date)} → ${fmtShort(ph.end_date)}`}
          style={{ left: pos(ph.start_date), width: width(ph.start_date, ph.end_date), background: PHASE_COLORS[i % PHASE_COLORS.length] }}
        >
          {ph.name}
        </div>
      ))}
      {s.sprints.map((sp) => (
        <div
          key={sp.id}
          className="tl-sprint"
          title={`Sprint ${sp.number} : ${fmtShort(sp.start_date)} → ${fmtShort(sp.end_date)}`}
          style={{ left: pos(sp.start_date), width: width(sp.start_date, sp.end_date) }}
        >
          {sp.number}
        </div>
      ))}
      {s.keyDates.map((k) => (
        <div key={k.id} className="tl-key" style={{ left: pos(k.date), top: 38 }} title={`${fmtShort(k.date)} · ${k.label}`}>
          <span>⚑</span>
        </div>
      ))}
      {today >= from && today <= s.project.end_date && (
        <div className="tl-today" style={{ left: pos(today) }} title="Aujourd'hui" />
      )}
    </div>
  )
}

// ───────────── Phases ─────────────

function PhasesCard({ s, holidays }: { s: ProjectSettings; holidays: Set<IsoDate> }) {
  const issues = checkPhases(s.project, s.phases)
  const last = s.phases[s.phases.length - 1]
  const add = () => {
    const start = last ? addDays(last.end_date, 1) : s.project.start_date
    const end = start > s.project.end_date ? start : s.project.end_date
    void act(addPhase(s.project.id, `Phase ${s.phases.length + 1}`, start, end))
  }
  const remove = async (id: string, name: string) => {
    if (await confirmAction(`Supprimer la phase « ${name} » ?`, { title: 'Supprimer la phase', confirmLabel: 'Supprimer', danger: true }))
      void act(deletePhase(id))
  }
  return (
    <Card
      spanAll
      title="Phases"
      hint="Contiguës, sans chevauchement, couvrant tout le projet. Modifier des dates marque la répartition des rôles « à refaire » ; le staffing n'est jamais modifié."
      actions={
        <button type="button" className="btn small" onClick={add}>
          + Phase
        </button>
      }
    >
      <Timeline s={s} />
      {issues.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          {issues.map((i, k) => (
            <div key={k} className="notice warn">
              ⚠ {i.message}
            </div>
          ))}
        </div>
      )}
      {issues.length === 0 && s.phases.length > 0 && (
        <div className="notice ok" style={{ marginBottom: 8 }}>
          ✓ Phases contiguës, couvrant tout le projet.
        </div>
      )}
      <table className="t">
        <thead>
          <tr>
            <th style={{ width: 30 }}>#</th>
            <th>Nom</th>
            <th>Début</th>
            <th>Fin</th>
            <th className="num">Jours ouvrés</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {s.phases.map((ph, i) => (
            <tr key={ph.id} className={issues.some((x) => x.phaseIndex === i) ? 'issue' : ''}>
              <td className="muted" style={{ whiteSpace: 'nowrap' }}>
                <span
                  style={{
                    display: 'inline-block',
                    width: 10,
                    height: 10,
                    borderRadius: 2,
                    background: PHASE_COLORS[i % PHASE_COLORS.length],
                    marginRight: 6,
                  }}
                />
                {i + 1}
              </td>
              <td>
                <Field value={ph.name} onCommit={(v) => act(updatePhase(ph.id, { name: v }))} validate={required} />
              </td>
              <td>
                <Field
                  type="date"
                  value={ph.start_date}
                  onCommit={(v) => act(updatePhase(ph.id, { start_date: v }))}
                  validate={(v) => (v > ph.end_date ? 'Le début doit précéder la fin.' : null)}
                  ariaLabel={`Début de ${ph.name}`}
                />
              </td>
              <td>
                <Field
                  type="date"
                  value={ph.end_date}
                  onCommit={(v) => act(updatePhase(ph.id, { end_date: v }))}
                  validate={(v) => (v < ph.start_date ? 'La fin doit suivre le début.' : null)}
                  ariaLabel={`Fin de ${ph.name}`}
                />
              </td>
              <td className="num">{workingDays(ph.start_date, ph.end_date, holidays).length}</td>
              <td className="actions">
                <IconButton label="Monter" onClick={() => act(movePhase(s.project.id, ph.id, -1))} disabled={i === 0}>
                  ↑
                </IconButton>
                <IconButton
                  label="Descendre"
                  onClick={() => act(movePhase(s.project.id, ph.id, 1))}
                  disabled={i === s.phases.length - 1}
                >
                  ↓
                </IconButton>
                <IconButton label="Supprimer" danger onClick={() => remove(ph.id, ph.name)}>
                  ✕
                </IconButton>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  )
}

// ───────────── Sprints ─────────────

function SprintsCard({ s }: { s: ProjectSettings }) {
  const first = s.sprints[0]
  const defaultWeeks = first ? Math.max(1, Math.ceil((diffDays(first.start_date, first.end_date) + 1) / 7)) : 3
  const [start, setStart] = useState<string>(first?.start_date ?? '')
  const [weeks, setWeeks] = useState(defaultWeeks)
  const [until, setUntil] = useState<string>(s.sprints[s.sprints.length - 1]?.end_date ?? s.project.end_date)

  const generate = async () => {
    if (!start || weeks < 1 || !until) return
    if (
      s.sprints.length > 0 &&
      !(await confirmAction(`Remplacer les ${s.sprints.length} sprints existants par une nouvelle génération ?`, {
        title: 'Générer les sprints',
        confirmLabel: 'Remplacer',
        danger: true,
      }))
    )
      return
    void act(regenerateSprints(s.project.id, start, weeks, until), 'Sprints générés.')
  }

  return (
    <Card title="Sprints" hint="Pas de Sprint 0 : avant le Sprint 1, seules les phases s'appliquent.">
      <div className="form-row" style={{ marginBottom: 10 }}>
        <label className="inline">
          Sprint 1 le
          <input className="field boxed date" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
        </label>
        <label className="inline">
          durée
          <input
            className="field boxed num"
            style={{ width: 50 }}
            type="number"
            min={1}
            value={weeks}
            onChange={(e) => setWeeks(Number(e.target.value))}
          />
          sem.
        </label>
        <label className="inline">
          jusqu'au
          <input className="field boxed date" type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
        </label>
        <button type="button" className="btn small" onClick={generate} disabled={!start || weeks < 1 || !until}>
          Générer
        </button>
      </div>
      {s.sprints.length === 0 ? (
        <div className="empty">Aucun sprint.</div>
      ) : (
        <table className="t">
          <thead>
            <tr>
              <th>Sprint</th>
              <th>Début</th>
              <th>Fin</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {s.sprints.map((sp) => (
              <tr key={sp.id}>
                <td>Sprint {sp.number}</td>
                <td>
                  <Field
                    type="date"
                    value={sp.start_date}
                    onCommit={(v) => act(updateSprint(sp.id, { start_date: v }))}
                    validate={(v) => (v > sp.end_date ? 'Le début doit précéder la fin.' : null)}
                    ariaLabel={`Début du sprint ${sp.number}`}
                  />
                </td>
                <td>
                  <Field
                    type="date"
                    value={sp.end_date}
                    onCommit={(v) => act(updateSprint(sp.id, { end_date: v }))}
                    validate={(v) => (v < sp.start_date ? 'La fin doit suivre le début.' : null)}
                    ariaLabel={`Fin du sprint ${sp.number}`}
                  />
                </td>
                <td className="actions">
                  <IconButton label="Supprimer" danger onClick={() => act(deleteSprint(s.project.id, sp.id))}>
                    ✕
                  </IconButton>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {s.sprints.length > 0 && (
        <button type="button" className="btn ghost small" style={{ marginTop: 6 }} onClick={() => act(appendSprint(s.project.id))}>
          + Sprint à la suite
        </button>
      )}
    </Card>
  )
}

// ───────────── Dates clés ─────────────

function KeyDatesCard({ s }: { s: ProjectSettings }) {
  const [date, setDate] = useState('')
  const [label, setLabel] = useState('')
  const add = async () => {
    if (!date || !label.trim()) return
    if (await act(addKeyDate(s.project.id, date, label))) {
      setDate('')
      setLabel('')
    }
  }
  return (
    <Card title="Dates clés" hint="Jalons affichés dans les calendriers.">
      <table className="t">
        <tbody>
          {s.keyDates.map((k) => (
            <tr key={k.id}>
              <td style={{ width: 140 }}>
                <Field type="date" value={k.date} onCommit={(v) => act(updateKeyDate(k.id, { date: v }))} ariaLabel="Date" />
              </td>
              <td>
                <Field value={k.label} onCommit={(v) => act(updateKeyDate(k.id, { label: v }))} validate={required} />
              </td>
              <td className="actions">
                <IconButton label="Supprimer" danger onClick={() => act(deleteKeyDate(k.id))}>
                  ✕
                </IconButton>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form
        className="form-row"
        style={{ marginTop: 8 }}
        onSubmit={(e) => {
          e.preventDefault()
          void add()
        }}
      >
        <input className="field boxed date" type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Date" />
        <input
          className="field boxed"
          style={{ flex: 1 }}
          placeholder="Libellé (ex. MEP)"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
        <button className="btn small" type="submit" disabled={!date || !label.trim()}>
          Ajouter
        </button>
      </form>
    </Card>
  )
}

// ───────────── Rôles et CJM ─────────────

function RolesCard({ s }: { s: ProjectSettings }) {
  const { data: available } = useQuery(() => listRolesNotInProject(s.project.id), [s.project.id, s.roles.length])
  const [newCjm, setNewCjm] = useState<Record<string, { amount: string; date: string }>>({})

  const addRole = (roleId: string) => roleId && act(addProjectRole(s.project.id, roleId))
  const remove = async (roleId: string, code: string) => {
    if (
      await confirmAction(`Retirer le rôle ${code} du projet (et son historique de CJM) ?`, {
        title: 'Retirer le rôle',
        confirmLabel: 'Retirer',
        danger: true,
      })
    )
      void act(removeProjectRole(s.project.id, roleId))
  }
  const submitCjm = async (roleId: string) => {
    const v = newCjm[roleId]
    if (!v?.amount || !v.date) return
    if (await act(addCjm(s.project.id, roleId, parseNum(v.amount), v.date)))
      setNewCjm({ ...newCjm, [roleId]: { amount: '', date: '' } })
  }

  return (
    <Card
      spanAll
      title="Rôles et CJM"
      hint="Stratégie de répartition automatique et coût journalier moyen, historisé par date d'effet."
      actions={
        available && available.length > 0 ? (
          <select className="field boxed" style={{ width: 200 }} value="" onChange={(e) => addRole(e.target.value)} aria-label="Ajouter un rôle">
            <option value="">+ Rôle du référentiel…</option>
            {available.map((r) => (
              <option key={r.id} value={r.id}>
                {r.code} — {r.label}
              </option>
            ))}
          </select>
        ) : undefined
      }
    >
      {s.roles.length === 0 ? (
        <div className="empty">Aucun rôle : ajoutez les rôles du référentiel utilisés par le projet.</div>
      ) : (
        <table className="t">
          <thead>
            <tr>
              <th>Rôle</th>
              <th>Stratégie de répartition</th>
              <th>CJM (date d'effet → montant)</th>
              <th className="num">Membres</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {s.roles.map(({ role, strategy, cjm }) => {
              const nc = newCjm[role.id] ?? { amount: '', date: '' }
              const memberCount = s.members.filter((m) => m.role_id === role.id).length
              return (
                <tr key={role.id}>
                  <td style={{ verticalAlign: 'top', paddingTop: 8 }}>
                    <strong>{role.code}</strong> <span className="muted">{role.label}</span>
                  </td>
                  <td style={{ verticalAlign: 'top' }}>
                    <select
                      className="field"
                      value={strategy}
                      onChange={(e) => act(setRoleStrategy(s.project.id, role.id, e.target.value as Strategy))}
                      title={STRATEGIES.find((x) => x.value === strategy)?.hint}
                      aria-label={`Stratégie ${role.code}`}
                    >
                      {STRATEGIES.map((x) => (
                        <option key={x.value} value={x.value}>
                          {x.label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    {cjm.length === 0 && <div className="chip warn">CJM manquant</div>}
                    {cjm.map((c) => (
                      <div className="form-row" key={c.id} style={{ gap: 4 }}>
                        <Field
                          type="date"
                          value={c.effective_date}
                          onCommit={(v) => act(updateCjm(c.id, { effective_date: v }))}
                          ariaLabel="Date d'effet"
                        />
                        <Field
                          type="number"
                          width={90}
                          value={c.amount}
                          onCommit={(v) => act(updateCjm(c.id, { amount: parseNum(v) }))}
                          validate={(v) => (parseNum(v) >= 0 ? null : 'Montant invalide.')}
                          ariaLabel="CJM"
                        />
                        <span className="muted" style={{ width: 70 }}>
                          {fmtEur(c.amount)}
                        </span>
                        <IconButton label="Supprimer ce CJM" danger onClick={() => act(deleteCjm(c.id))}>
                          ✕
                        </IconButton>
                      </div>
                    ))}
                    <form
                      className="form-row"
                      style={{ gap: 4, marginTop: 2 }}
                      onSubmit={(e) => {
                        e.preventDefault()
                        void submitCjm(role.id)
                      }}
                    >
                      <input
                        className="field date"
                        type="date"
                        value={nc.date}
                        aria-label="Nouvelle date d'effet"
                        onChange={(e) => setNewCjm({ ...newCjm, [role.id]: { ...nc, date: e.target.value } })}
                      />
                      <input
                        className="field num"
                        style={{ width: 90 }}
                        placeholder="€ / jour"
                        value={nc.amount}
                        onChange={(e) => setNewCjm({ ...newCjm, [role.id]: { ...nc, amount: e.target.value } })}
                      />
                      <button className="btn ghost small" type="submit" disabled={!nc.amount || !nc.date}>
                        + CJM
                      </button>
                    </form>
                  </td>
                  <td className="num" style={{ verticalAlign: 'top', paddingTop: 8 }}>
                    {memberCount}
                  </td>
                  <td className="actions" style={{ verticalAlign: 'top' }}>
                    <IconButton label="Retirer le rôle du projet" danger onClick={() => remove(role.id, role.code)}>
                      ✕
                    </IconButton>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </Card>
  )
}

// ───────────── Membres ─────────────

function MembersCard({ s }: { s: ProjectSettings }) {
  const { data: persons } = useQuery(listPersons, [])
  const [personId, setPersonId] = useState('')
  const [roleId, setRoleId] = useState('')
  const memberIds = new Set(s.members.map((m) => m.person.id))
  const candidates = persons?.filter((p) => p.active && !memberIds.has(p.id)) ?? []
  const roleCode = (id: string) => s.roles.find((r) => r.role.id === id)?.role.code ?? '?'

  const add = async () => {
    if (!personId || !roleId) return
    if (await act(addMember(s.project.id, personId, roleId))) setPersonId('')
  }

  return (
    <Card
      spanAll
      title="Membres"
      hint="Un rôle par personne sur le projet. Personnes et congés se gèrent dans le Référentiel."
    >
      {s.members.length === 0 ? (
        <div className="empty">Aucun membre.</div>
      ) : (
        <table className="t">
          <thead>
            <tr>
              <th>Personne</th>
              <th>Rôle sur le projet</th>
              <th>Autres projets</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {s.members.map((m) => (
              <tr key={m.person.id} className={m.person.active ? '' : 'muted'}>
                <td>
                  {m.person.first_name} {m.person.last_name}
                  {!m.person.active && <span className="chip" style={{ marginLeft: 6 }}>inactif</span>}
                </td>
                <td style={{ width: 240 }}>
                  <select
                    className="field"
                    value={m.role_id}
                    onChange={(e) => act(setMemberRole(s.project.id, m.person.id, e.target.value))}
                    aria-label={`Rôle de ${m.person.first_name}`}
                  >
                    {s.roles.map((r) => (
                      <option key={r.role.id} value={r.role.id}>
                        {r.role.code} — {r.role.label}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  {m.other_projects.length > 0 ? (
                    <span className="chip accent" title={m.other_projects.join(', ')}>
                      Aussi sur {m.other_projects.length} autre{m.other_projects.length > 1 ? 's' : ''} projet
                      {m.other_projects.length > 1 ? 's' : ''}
                    </span>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
                <td className="actions">
                  <IconButton
                    label="Retirer du projet"
                    danger
                    onClick={async () => {
                      if (
                        await confirmAction(`Retirer ${m.person.first_name} du projet ?`, {
                          title: 'Retirer du projet',
                          confirmLabel: 'Retirer',
                          danger: true,
                        })
                      )
                        void act(removeMember(s.project.id, m.person.id))
                    }}
                  >
                    ✕
                  </IconButton>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {s.roles.length === 0 ? (
        <p className="muted">Ajoutez d'abord les rôles du projet.</p>
      ) : (
        <form
          className="form-row"
          style={{ marginTop: 8 }}
          onSubmit={(e) => {
            e.preventDefault()
            void add()
          }}
        >
          <select className="field boxed" style={{ width: 220 }} value={personId} onChange={(e) => setPersonId(e.target.value)} aria-label="Personne">
            <option value="">Personne…</option>
            {candidates.map((p) => (
              <option key={p.id} value={p.id}>
                {p.first_name} {p.last_name}
              </option>
            ))}
          </select>
          <select className="field boxed" style={{ width: 220 }} value={roleId} onChange={(e) => setRoleId(e.target.value)} aria-label="Rôle">
            <option value="">Rôle…</option>
            {s.roles.map((r) => (
              <option key={r.role.id} value={r.role.id}>
                {roleCode(r.role.id)} — {r.role.label}
              </option>
            ))}
          </select>
          <button className="btn small" type="submit" disabled={!personId || !roleId}>
            Ajouter au projet
          </button>
        </form>
      )}
    </Card>
  )
}
