import { useState } from 'react'
import {
  staffedOnLeave,
  clearHolidayOverride,
  createPerson,
  createRole,
  deletePerson,
  deleteRole,
  listHolidayOverrides,
  listPersons,
  listRoles,
  listTimeOff,
  moveRole,
  setHolidayOverride,
  setTimeOffPeriod,
  updatePerson,
  updateRole,
  type Person,
  type TimeOff,
} from '../data'
import { addDays, fmtShort, fmtWeekday, isWeekend, todayIso, type IsoDate } from '../domain/dates'
import { holidaySet, holidaysOfYear } from '../domain/holidays'
import { Card, Field, IconButton } from '../ui/components'
import { act, confirmAction, fmtDays } from '../ui/actions'
import { navigate, useQuery } from '../ui/hooks'

/**
 * Congé ou férié saisi sur des jours déjà staffés : la saisie est acceptée et
 * l'application propose aussitôt d'aller déplacer la charge (SPEC §4.4).
 */
async function proposeMove(personId: string | null, from: IsoDate, to: IsoDate) {
  const hits = await staffedOnLeave(personId, from, to)
  if (hits.length === 0) return
  const total = hits.reduce((t, h) => t + h.days, 0)
  const projects = [...new Set(hits.map((h) => h.project))].join(', ')
  if (
    await confirmAction(
      `${fmtDays(total)} déjà staffé${total > 1 ? 's' : ''} sur ces jours (${projects}). Ouvrir les alertes du projet pour déplacer cette charge ?`,
      { title: 'Charge déjà staffée', confirmLabel: 'Ouvrir les alertes' },
    )
  ) {
    navigate(`/p/${hits[0].project_id}/syntheses/alertes`)
  }
}

/** Référentiel commun à tous les projets : rôles, personnes, congés, jours fériés. */
export function ReferentialScreen() {
  return (
    <div className="stack">
      <div className="page-head">
        <h1>Référentiel</h1>
        <span className="sub">Commun à tous les projets · enregistrement automatique</span>
      </div>
      <div className="grid">
        <RolesCard />
        <PersonsCard />
        <TimeOffCard />
        <HolidaysCard />
      </div>
    </div>
  )
}

const required = (v: string) => (v.trim() ? null : 'Valeur requise.')

// ───────────── Rôles ─────────────

function RolesCard() {
  const { data: roles } = useQuery(listRoles, [])
  const [code, setCode] = useState('')
  const [label, setLabel] = useState('')
  const add = async () => {
    if (!code.trim() || !label.trim()) return
    if (await act(createRole(code, label))) {
      setCode('')
      setLabel('')
    }
  }
  return (
    <Card title="Rôles" hint="Référentiel unique ; chaque projet choisit les siens et fixe ses CJM.">
      <table className="t">
        <thead>
          <tr>
            <th style={{ width: 90 }}>Court</th>
            <th>Libellé</th>
            <th>Actif</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {roles?.map((r, i) => (
            <tr key={r.id} className={r.active ? '' : 'muted'}>
              <td>
                <Field value={r.code} onCommit={(v) => act(updateRole(r.id, { code: v }))} validate={required} />
              </td>
              <td>
                <Field value={r.label} onCommit={(v) => act(updateRole(r.id, { label: v }))} validate={required} />
              </td>
              <td>
                <input
                  type="checkbox"
                  checked={r.active}
                  onChange={(e) => act(updateRole(r.id, { active: e.target.checked }))}
                  aria-label={`${r.code} actif`}
                />
              </td>
              <td className="actions">
                <IconButton label="Monter" onClick={() => act(moveRole(r.id, -1))} disabled={i === 0}>
                  ↑
                </IconButton>
                <IconButton label="Descendre" onClick={() => act(moveRole(r.id, 1))} disabled={i === roles.length - 1}>
                  ↓
                </IconButton>
                <IconButton
                  label="Supprimer (si utilisé par aucun projet)"
                  danger
                  onClick={async () => {
                    if (await confirmAction(`Supprimer le rôle ${r.code} ?`, { title: 'Supprimer le rôle', confirmLabel: 'Supprimer', danger: true }))
                      void act(deleteRole(r.id))
                  }}
                >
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
        <input className="field boxed" style={{ width: 90 }} placeholder="Court" value={code} onChange={(e) => setCode(e.target.value)} />
        <input className="field boxed" style={{ flex: 1 }} placeholder="Libellé long" value={label} onChange={(e) => setLabel(e.target.value)} />
        <button className="btn small" type="submit" disabled={!code.trim() || !label.trim()}>
          Ajouter
        </button>
      </form>
    </Card>
  )
}

// ───────────── Personnes ─────────────

function PersonsCard() {
  const { data: persons } = useQuery(listPersons, [])
  const [first, setFirst] = useState('')
  const [last, setLast] = useState('')
  const add = async () => {
    if (!first.trim()) return
    if (await act(createPerson(first, last))) {
      setFirst('')
      setLast('')
    }
  }
  return (
    <Card title="Personnes" hint="Annuaire partagé. Une personne inactive n'est plus proposée.">
      <table className="t">
        <thead>
          <tr>
            <th>Prénom</th>
            <th>Nom</th>
            <th>Actif</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {persons?.map((p) => (
            <tr key={p.id} className={p.active ? '' : 'muted'}>
              <td>
                <Field value={p.first_name} onCommit={(v) => act(updatePerson(p.id, { first_name: v }))} validate={required} />
              </td>
              <td>
                <Field value={p.last_name} onCommit={(v) => act(updatePerson(p.id, { last_name: v }))} />
              </td>
              <td>
                <input
                  type="checkbox"
                  checked={p.active}
                  onChange={(e) => act(updatePerson(p.id, { active: e.target.checked }))}
                  aria-label={`${p.first_name} actif`}
                />
              </td>
              <td className="actions">
                <IconButton
                  label="Supprimer (si membre d'aucun projet)"
                  danger
                  onClick={async () => {
                    if (
                      await confirmAction(`Supprimer ${p.first_name} ${p.last_name} et ses congés ?`, {
                        title: 'Supprimer la personne',
                        confirmLabel: 'Supprimer',
                        danger: true,
                      })
                    )
                      void act(deletePerson(p.id))
                  }}
                >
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
        <input className="field boxed" style={{ flex: 1 }} placeholder="Prénom" value={first} onChange={(e) => setFirst(e.target.value)} />
        <input className="field boxed" style={{ flex: 1 }} placeholder="Nom" value={last} onChange={(e) => setLast(e.target.value)} />
        <button className="btn small" type="submit" disabled={!first.trim()}>
          Ajouter
        </button>
      </form>
    </Card>
  )
}

// ───────────── Congés ─────────────

type Period = { person_id: string; from: IsoDate; to: IsoDate; days: number; total: number }

/** Regroupe des jours de congé consécutifs (week-ends et fériés sautés) de même quotité. */
function toPeriods(list: TimeOff[], holidays: Set<IsoDate>): Period[] {
  const byPerson = new Map<string, TimeOff[]>()
  for (const t of list) byPerson.set(t.person_id, [...(byPerson.get(t.person_id) ?? []), t])
  const out: Period[] = []
  for (const [person_id, days] of byPerson) {
    let cur: Period | null = null
    for (const t of days) {
      let gapOk = cur !== null && cur.days === t.days
      // Contigu si tous les jours entre les deux sont week-end ou fériés.
      for (let d = cur ? addDays(cur.to, 1) : t.date; gapOk && d < t.date; d = addDays(d, 1)) {
        if (!isWeekend(d) && !holidays.has(d)) gapOk = false
      }
      if (cur && gapOk) {
        cur.to = t.date
        cur.total += t.days
      } else {
        if (cur) out.push(cur)
        cur = { person_id, from: t.date, to: t.date, days: t.days, total: t.days }
      }
    }
    if (cur) out.push(cur)
  }
  return out.sort((a, b) => a.from.localeCompare(b.from))
}

const QUOTITIES = [1, 0.75, 0.5, 0.25]

function TimeOffCard() {
  const today = todayIso()
  const [showPast, setShowPast] = useState(false)
  const from = showPast ? undefined : addDays(today, -31)
  const { data: timeOff } = useQuery(() => listTimeOff(from), [from])
  const { data: persons } = useQuery(listPersons, [])
  const { data: overrides } = useQuery(listHolidayOverrides, [])
  const [personId, setPersonId] = useState('')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [days, setDays] = useState(1)

  const holidays = holidaySet('2000-01-01', '2100-12-31', overrides ?? [])
  const personName = (id: string) => {
    const p = persons?.find((x: Person) => x.id === id)
    return p ? `${p.first_name} ${p.last_name}` : '?'
  }
  const periods = timeOff ? toPeriods(timeOff, holidays) : []

  const save = async (d: number) => {
    if (!personId || !start) return
    const to = end || start
    if (to < start) return
    if (await act(setTimeOffPeriod(personId, start, to, d, holidays), d > 0 ? 'Congé enregistré.' : 'Congé effacé.')) {
      setStart('')
      setEnd('')
      if (d > 0) await proposeMove(personId, start, to)
    }
  }

  return (
    <Card
      title="Congés"
      hint="Saisie par période ; week-ends et fériés ignorés."
      actions={
        <label className="inline">
          <input type="checkbox" checked={showPast} onChange={(e) => setShowPast(e.target.checked)} /> Afficher l'historique
        </label>
      }
    >
      <form
        className="form-row"
        onSubmit={(e) => {
          e.preventDefault()
          void save(days)
        }}
      >
        <select className="field boxed" style={{ width: 170 }} value={personId} onChange={(e) => setPersonId(e.target.value)} aria-label="Personne">
          <option value="">Personne…</option>
          {persons
            ?.filter((p) => p.active)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.first_name} {p.last_name}
              </option>
            ))}
        </select>
        <input className="field boxed date" type="date" value={start} onChange={(e) => setStart(e.target.value)} aria-label="Du" />
        <input className="field boxed date" type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} aria-label="Au" />
        <select className="field boxed" style={{ width: 80 }} value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Jours par jour">
          {QUOTITIES.map((q) => (
            <option key={q} value={q}>
              {fmtDays(q)}/j
            </option>
          ))}
        </select>
        <button className="btn small primary" type="submit" disabled={!personId || !start}>
          Poser
        </button>
        <button className="btn small ghost" type="button" disabled={!personId || !start} onClick={() => save(0)}>
          Effacer la période
        </button>
      </form>
      <table className="t" style={{ marginTop: 10 }}>
        <thead>
          <tr>
            <th>Personne</th>
            <th>Période</th>
            <th className="num">Quotité</th>
            <th className="num">Total</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {periods.map((p) => (
            <tr key={`${p.person_id}-${p.from}`} className={p.to < today ? 'muted' : ''}>
              <td>{personName(p.person_id)}</td>
              <td>
                {p.from === p.to
                  ? `${fmtWeekday(p.from)} ${fmtShort(p.from)}`
                  : `${fmtShort(p.from)} → ${fmtShort(p.to)}`}{' '}
                <span className="muted">{p.from.slice(0, 4)}</span>
              </td>
              <td className="num">{fmtDays(p.days)}/j</td>
              <td className="num">{fmtDays(p.total)}</td>
              <td className="actions">
                <IconButton
                  label="Effacer"
                  danger
                  onClick={() => act(setTimeOffPeriod(p.person_id, p.from, p.to, 0, holidays))}
                >
                  ✕
                </IconButton>
              </td>
            </tr>
          ))}
          {periods.length === 0 && (
            <tr>
              <td colSpan={5} className="empty">
                Aucun congé.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </Card>
  )
}

// ───────────── Jours fériés ─────────────

function HolidaysCard() {
  const [year, setYear] = useState(Number(todayIso().slice(0, 4)))
  const { data: overrides } = useQuery(listHolidayOverrides, [])
  const [date, setDate] = useState('')
  const [label, setLabel] = useState('')
  const list = holidaysOfYear(year, overrides ?? [])

  const add = async () => {
    if (!date) return
    if (await act(setHolidayOverride(date, 'added', label.trim() || 'Jour férié'))) {
      setDate('')
      setLabel('')
      await proposeMove(null, date, date)
    }
  }

  return (
    <Card
      title="Jours fériés"
      hint="Fériés français calculés ; ajouts et retraits manuels."
      actions={
        <div className="form-row" style={{ gap: 2 }}>
          <IconButton label="Année précédente" onClick={() => setYear(year - 1)}>
            ‹
          </IconButton>
          <strong>{year}</strong>
          <IconButton label="Année suivante" onClick={() => setYear(year + 1)}>
            ›
          </IconButton>
        </div>
      }
    >
      <div className="holidays">
        {list.map((h) => (
          <div key={h.date} className={`holiday ${h.kind}`}>
            <span className="d">
              {fmtWeekday(h.date)} {fmtShort(h.date)}
            </span>
            <span className="label">{h.label}</span>
            {h.kind === 'added' && <span className="chip accent">ajouté</span>}
            {h.kind === 'computed' && (
              <IconButton label="Retirer ce férié (jour travaillé)" danger onClick={() => act(setHolidayOverride(h.date, 'removed'))}>
                ✕
              </IconButton>
            )}
            {h.kind === 'removed' && (
              <button type="button" className="btn ghost small" onClick={() => act(clearHolidayOverride(h.date))}>
                Rétablir
              </button>
            )}
            {h.kind === 'added' && (
              <IconButton label="Supprimer" danger onClick={() => act(clearHolidayOverride(h.date))}>
                ✕
              </IconButton>
            )}
          </div>
        ))}
      </div>
      <form
        className="form-row"
        style={{ marginTop: 10 }}
        onSubmit={(e) => {
          e.preventDefault()
          void add()
        }}
      >
        <input className="field boxed date" type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Date" />
        <input className="field boxed" style={{ flex: 1 }} placeholder="Libellé (ex. pont)" value={label} onChange={(e) => setLabel(e.target.value)} />
        <button className="btn small" type="submit" disabled={!date}>
          Ajouter un férié
        </button>
      </form>
      <p className="muted" style={{ marginBottom: 0 }}>
        Le lundi de Pentecôte est compté comme férié ; retirez-le si c'est votre journée de solidarité.
      </p>
    </Card>
  )
}
