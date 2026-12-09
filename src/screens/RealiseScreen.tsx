import { Fragment, useMemo, useState } from 'react'
import {
  addExtraCostActual,
  deleteExtraCostActual,
  getActualWeek,
  getExtraCostActuals,
  getProjectSettings,
  listHolidayOverrides,
  listPrestations,
  listWeekStatuses,
  reopenWeek,
  resetWeekToStaffing,
  setActualCell,
  updateExtraCostActual,
  validateWeek,
  type ActualWeekData,
  type ExtraCostActualRow,
  type Member,
  type PrestationInfo,
  type ProjectSettings,
  type WeekStatus,
} from '../data'
import { personWeek, type WeekState } from '../domain/actuals'
import { addDays, addWeeks, fmtShort, mondayOf, todayIso, type IsoDate } from '../domain/dates'
import { holidaySet } from '../domain/holidays'
import { act, confirmAction, fmtEur, parseNum } from '../ui/actions'
import { fmtNum, weekNumber } from '../ui/calendarUtils'
import { Card, Field, IconButton } from '../ui/components'
import { useQuery } from '../ui/hooks'

const DOW = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven']
const name = (m: Member) => `${m.person.first_name} ${m.person.last_name}`
const validDay = (v: string) => {
  if (v.trim() === '') return null
  const n = parseNum(v)
  return Number.isFinite(n) && n >= 0 && n <= 1 && n * 4 === Math.trunc(n * 4) ? null : 'Charge au pas de 0,25 j, entre 0 et 1.'
}

/** Réalisé (SPEC §3.5, §5) : saisie et validation hebdomadaires par le chef de projet ; coûts hors équipe réels. */
/** `focus` : semaine à ouvrir d'emblée (lien depuis les Alertes). */
export function RealiseScreen({ projectId, focus }: { projectId: string; focus?: IsoDate }) {
  const { data: settings } = useQuery(() => getProjectSettings(projectId), [projectId])
  const { data: prestations } = useQuery(() => listPrestations(projectId), [projectId])
  const { data: overrides } = useQuery(listHolidayOverrides, [])
  const { data: statuses } = useQuery(() => listWeekStatuses(projectId), [projectId])
  if (!settings || !prestations || !overrides || !statuses) return <div className="muted">Chargement…</div>
  return (
    <RealiseView
      key={`${projectId}|${focus ?? ''}`}
      projectId={projectId}
      focus={focus}
      settings={settings}
      prestations={prestations}
      holidays={holidaySet(settings.project.start_date, settings.project.end_date, overrides)}
      statuses={statuses}
    />
  )
}

function RealiseView({
  projectId,
  focus,
  settings,
  prestations,
  holidays,
  statuses,
}: {
  projectId: string
  focus?: IsoDate
  settings: ProjectSettings
  prestations: PrestationInfo[]
  holidays: Set<IsoDate>
  statuses: WeekStatus[]
}) {
  const { project } = settings
  const today = todayIso()
  const thisWeek = mondayOf(today)
  const firstWeek = mondayOf(project.start_date)
  const lastWeek = mondayOf(project.end_date)

  // Semaine proposée : la plus ancienne semaine écoulée encore à valider, sinon la semaine en cours.
  const [week, setWeek] = useState<IsoDate>(() => {
    if (focus) return mondayOf(focus)
    const byWeek = new Map(statuses.map((s) => [s.week_start, s]))
    for (let w = firstWeek; w < thisWeek && w <= lastWeek; w = addWeeks(w, 1)) {
      const s = byWeek.get(w)
      if (s && s.staffed_people > 0 && s.validated < s.staffed_people) return w
    }
    return thisWeek < firstWeek ? firstWeek : thisWeek > lastWeek ? lastWeek : thisWeek
  })
  const { data } = useQuery(() => getActualWeek(projectId, week), [projectId, week])

  return (
    <div className="stack">
      <div className="page-head" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
        <h1>Réalisé</h1>
        <span className="sub">Saisi et validé par le chef de projet, semaine par semaine, à partir du staffing.</span>
        {data?.reference && (
          <span className="muted">
            Référence : plan <strong>V{data.reference.number}</strong>
          </span>
        )}
      </div>
      <WeekStrip
        statuses={statuses}
        first={firstWeek}
        last={lastWeek}
        thisWeek={thisWeek}
        week={week}
        memberCount={settings.members.filter((m) => m.person.active).length}
        onPick={setWeek}
      />
      {data ? (
        <WeekCard
          projectId={projectId}
          settings={settings}
          prestations={prestations}
          holidays={holidays}
          week={week}
          setWeek={setWeek}
          thisWeek={thisWeek}
          data={data}
        />
      ) : (
        <div className="muted">Chargement…</div>
      )}
      <ExtraCostsCard projectId={projectId} prestations={prestations} />
    </div>
  )
}

/** Frise des semaines du projet : validées, en cours, à valider. */
function WeekStrip({
  statuses,
  first,
  last,
  thisWeek,
  week,
  memberCount,
  onPick,
}: {
  statuses: WeekStatus[]
  first: IsoDate
  last: IsoDate
  thisWeek: IsoDate
  week: IsoDate
  memberCount: number
  onPick: (w: IsoDate) => void
}) {
  const byWeek = new Map(statuses.map((s) => [s.week_start, s]))
  const weeks: IsoDate[] = []
  for (let w = first; w <= last; w = addWeeks(w, 1)) weeks.push(w)
  return (
    <div className="week-strip" role="tablist" aria-label="Semaines">
      {weeks.map((w) => {
        const s = byWeek.get(w)
        const expected = Math.max(s?.staffed_people ?? 0, (s?.validated ?? 0) + (s?.entered ?? 0))
        const future = w > thisWeek
        const state = future
          ? 'future'
          : s && expected > 0 && s.validated >= expected
            ? 'done'
            : s && (s.validated > 0 || s.entered > 0)
              ? 'partial'
              : expected > 0 && w < thisWeek
                ? 'todo'
                : 'empty'
        const title = future
          ? 'Semaine à venir'
          : `${s?.validated ?? 0} validée(s) sur ${expected || memberCount} personne(s)${s?.entered ? ` · ${s.entered} en cours de saisie` : ''}`
        return (
          <button
            key={w}
            type="button"
            role="tab"
            aria-selected={w === week}
            className={`wk ${state} ${w === week ? 'active' : ''} ${w === thisWeek ? 'now' : ''}`}
            title={`Semaine du ${fmtShort(w)} · ${title}`}
            onClick={() => onPick(w)}
          >
            S{weekNumber(w)}
          </button>
        )
      })}
    </div>
  )
}

function WeekCard({
  projectId,
  settings,
  prestations,
  holidays,
  week,
  setWeek,
  thisWeek,
  data,
}: {
  projectId: string
  settings: ProjectSettings
  prestations: PrestationInfo[]
  holidays: Set<IsoDate>
  week: IsoDate
  setWeek: (w: IsoDate) => void
  thisWeek: IsoDate
  data: ActualWeekData
}) {
  const days = [0, 1, 2, 3, 4].map((i) => addDays(week, i))
  const future = week > thisWeek
  const prestaById = useMemo(() => new Map(prestations.map((p) => [p.id, p])), [prestations])
  const phaseName = (pid: string) => settings.phases.find((ph) => ph.id === prestaById.get(pid)?.phase_id)?.name
  const roleCode = (id: string) => settings.roles.find((r) => r.role.id === id)?.role.code
  const [extras, setExtras] = useState<Map<string, string[]>>(new Map())

  // Personnes : membres actifs, plus toute personne ayant du staffing ou du réalisé cette semaine.
  const people = settings.members.filter(
    (m) =>
      m.person.active ||
      data.staffed.some((s) => s.person_id === m.person.id) ||
      data.actual.some((a) => a.person_id === m.person.id),
  )
  const stateOf = (pid: string): WeekState => data.state.get(pid) ?? 'suggested'
  const timeOff = new Map(data.timeOff.map((t) => [`${t.person_id}|${t.date}`, t.days]))
  const toValidate = people.filter((m) => stateOf(m.person.id) !== 'validated')
  const validatedCount = people.length - toValidate.length

  const teamTotal = { actual: 0, staffed: 0 }

  return (
    <Card
      title={
        <span className="week-title">
          <button type="button" className="btn small" onClick={() => setWeek(addWeeks(week, -1))} aria-label="Semaine précédente">
            ‹
          </button>
          Semaine {weekNumber(week)} · du {fmtShort(week)} au {fmtShort(days[4])}
          <button type="button" className="btn small" onClick={() => setWeek(addWeeks(week, 1))} aria-label="Semaine suivante">
            ›
          </button>
          {week !== thisWeek && (
            <button type="button" className="btn ghost small" onClick={() => setWeek(thisWeek)}>
              Cette semaine
            </button>
          )}
        </span>
      }
      hint={future ? 'Semaine à venir : rien à saisir.' : `${validatedCount} / ${people.length} validée(s)`}
      actions={
        !future &&
        toValidate.length > 0 && (
          <button
            type="button"
            className="btn primary small"
            onClick={() =>
              act(
                validateWeek(
                  projectId,
                  week,
                  toValidate.map((m) => m.person.id),
                ),
                `Semaine ${weekNumber(week)} validée pour ${toValidate.length} personne(s).`,
              )
            }
          >
            Valider la semaine ({toValidate.length})
          </button>
        )
      }
      flush
    >
      {!data.reference && (
        <div className="notice warn" style={{ margin: 10 }}>
          ⚠ Aucune version du plan n’est enregistrée : pas de staffing à proposer.
        </div>
      )}
      <table className="t realise">
        <thead>
          <tr>
            <th style={{ minWidth: 260 }}>Personne · prestation</th>
            {days.map((d, i) => (
              <th key={d} className={`num day ${holidays.has(d) ? 'holiday' : ''}`} title={holidays.has(d) ? 'Férié' : undefined}>
                {DOW[i]} {Number(d.slice(8))}
              </th>
            ))}
            <th className="num">Réalisé</th>
            <th className="num" title="Staffé sur la semaine (repère)">
              Staffé
            </th>
            <th>État</th>
          </tr>
        </thead>
        <tbody>
          {people.map((m) => {
            const pid = m.person.id
            const state = stateOf(pid)
            const lines = personWeek(
              state,
              data.staffed.filter((s) => s.person_id === pid).map((s) => ({ prestationId: s.prestation_id, date: s.date, days: s.days })),
              data.actual.filter((a) => a.person_id === pid).map((a) => ({ prestationId: a.prestation_id, date: a.date, days: a.days })),
              extras.get(pid) ?? [],
            )
            const editable = !future && state !== 'validated'
            const dayTotal = (d: IsoDate) => lines.reduce((s, l) => s + (l.days.get(d) ?? 0), 0)
            const total = lines.reduce((s, l) => s + l.total, 0)
            const staffed = lines.reduce((s, l) => s + l.staffed, 0)
            teamTotal.actual += total
            teamTotal.staffed += staffed
            const free = data.prestationIds.filter((p) => !lines.some((l) => l.prestationId === p))
            return (
              <Fragment key={pid}>
                <tr className={`person-head ${state}`}>
                  <td>
                    <strong>{name(m)}</strong> <span className="muted">{roleCode(m.role_id)}</span>
                  </td>
                  {days.map((d) => {
                    const off = timeOff.get(`${pid}|${d}`) ?? 0
                    return (
                      <td
                        key={d}
                        className={`num day ${holidays.has(d) ? 'holiday' : ''} ${off ? 'absent' : ''}`}
                        title={off ? `Congé : ${fmtNum(off)} j` : undefined}
                      >
                        {dayTotal(d) ? fmtNum(dayTotal(d)) : ''}
                      </td>
                    )
                  })}
                  <td className="num">
                    <strong>{fmtNum(total)}</strong>
                  </td>
                  <td className={`num ${Math.abs(total - staffed) > 0.001 ? 'warn-text' : 'muted'}`}>{fmtNum(staffed)}</td>
                  <td className="state-cell">
                    {state === 'validated' ? (
                      <>
                        <span className="chip ok">✓ Validée</span>
                        <button
                          type="button"
                          className="btn ghost small"
                          onClick={() =>
                            confirmAction(`Rouvrir la semaine ${weekNumber(week)} de ${name(m)} ? Elle ne comptera plus dans le consommé tant qu’elle n’est pas revalidée.`) &&
                            act(reopenWeek(projectId, pid, week))
                          }
                        >
                          Rouvrir
                        </button>
                      </>
                    ) : future ? (
                      <span className="muted">à venir</span>
                    ) : (
                      <>
                        <span className={`chip ${state === 'entered' ? 'warn' : ''}`}>
                          {state === 'entered' ? 'Saisie en cours' : 'Proposé par le staffing'}
                        </span>
                        <button type="button" className="btn small" onClick={() => act(validateWeek(projectId, week, [pid]))}>
                          Valider
                        </button>
                        {state === 'entered' && (
                          <button
                            type="button"
                            className="btn ghost small"
                            title="Abandonner la saisie et reprendre la proposition du staffing"
                            onClick={() =>
                              confirmAction(`Abandonner la saisie de ${name(m)} pour cette semaine et reprendre le staffing ?`) &&
                              act(resetWeekToStaffing(projectId, pid, week))
                            }
                          >
                            Reprendre le staffing
                          </button>
                        )}
                      </>
                    )}
                  </td>
                </tr>
                {lines.map((l) => (
                  <tr key={l.prestationId} className={`presta-line ${state}`}>
                    <td className="indent">
                      {prestaById.get(l.prestationId)?.label ?? '?'}{' '}
                      <span className="muted small">{phaseName(l.prestationId)}</span>
                      {l.staffed === 0 && <span className="chip" title="Réalisé hors staffing (décision 6)">hors staffing</span>}
                    </td>
                    {days.map((d) => {
                      const v = l.days.get(d) ?? 0
                      const blocked = holidays.has(d)
                      return (
                        <td key={d} className={`num day ${blocked ? 'holiday' : ''}`}>
                          {editable && !blocked ? (
                            <Field
                              value={v ? fmtNum(v) : ''}
                              placeholder="·"
                              width={44}
                              className={`num ${state === 'suggested' ? 'suggested' : ''}`}
                              ariaLabel={`${name(m)} ${prestaById.get(l.prestationId)?.label} ${fmtShort(d)}`}
                              validate={validDay}
                              onCommit={(raw) =>
                                act(setActualCell(projectId, pid, l.prestationId, d, raw.trim() ? parseNum(raw) : 0))
                              }
                            />
                          ) : v ? (
                            fmtNum(v)
                          ) : (
                            ''
                          )}
                        </td>
                      )
                    })}
                    <td className="num">{fmtNum(l.total)}</td>
                    <td className="num muted">{l.staffed ? fmtNum(l.staffed) : ''}</td>
                    <td />
                  </tr>
                ))}
                {editable && free.length > 0 && (
                  <tr className="presta-line add-line">
                    <td className="indent" colSpan={days.length + 4}>
                      <select
                        className="field boxed"
                        value=""
                        aria-label={`Ajouter une prestation pour ${name(m)}`}
                        onChange={(e) => {
                          if (!e.target.value) return
                          setExtras(new Map(extras).set(pid, [...(extras.get(pid) ?? []), e.target.value]))
                        }}
                      >
                        <option value="">+ Prestation hors staffing…</option>
                        {settings.phases.map((ph) => (
                          <optgroup key={ph.id} label={ph.name}>
                            {free
                              .filter((p) => prestaById.get(p)?.phase_id === ph.id)
                              .map((p) => (
                                <option key={p} value={p}>
                                  {prestaById.get(p)?.label}
                                </option>
                              ))}
                          </optgroup>
                        ))}
                      </select>
                    </td>
                  </tr>
                )}
              </Fragment>
            )
          })}
          <tr className="total-row">
            <td>Équipe</td>
            {days.map((d) => (
              <td key={d} />
            ))}
            <td className="num">
              <strong>{fmtNum(teamTotal.actual)}</strong>
            </td>
            <td className="num">{fmtNum(teamTotal.staffed)}</td>
            <td />
          </tr>
        </tbody>
      </table>
      <p className="muted small legend-line">
        Les valeurs en italique sont proposées par le staffing : elles ne deviennent du réalisé qu’à la validation. Une
        modification passe la semaine de la personne en « saisie en cours ». Seules les semaines validées comptent dans le
        consommé.
      </p>
    </Card>
  )
}

/** Coûts hors équipe réels, en regard du montant budgété de la version de référence. */
function ExtraCostsCard({ projectId, prestations }: { projectId: string; prestations: PrestationInfo[] }) {
  const { data: costs } = useQuery(() => getExtraCostActuals(projectId), [projectId])
  const [adding, setAdding] = useState<{ id: string; date: IsoDate; amount: string; label: string } | null>(null)
  if (!costs) return null
  const label = (c: ExtraCostActualRow) => prestations.find((p) => p.id === c.prestation_id)?.label ?? '?'
  const totals = costs.reduce(
    (t, c) => ({ budget: t.budget + (c.budget ?? 0), actual: t.actual + c.entries.reduce((s, e) => s + e.amount, 0) }),
    { budget: 0, actual: 0 },
  )
  return (
    <Card title="Coûts hors équipe réels" hint="Montants engagés, en regard du budget de la version de référence." flush>
      {costs.length === 0 ? (
        <p className="muted" style={{ padding: 12 }}>
          Aucun coût hors équipe dans la version de référence (ils se budgètent dans le Plan de charge).
        </p>
      ) : (
        <table className="t">
          <thead>
            <tr>
              <th>Coût · prestation</th>
              <th>Date</th>
              <th>Libellé</th>
              <th className="num">Montant</th>
              <th className="num">Budgété</th>
              <th className="num" title="Budget − réel ; en rouge, un dépassement">Reste</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {costs.map((c) => {
              const actual = c.entries.reduce((s, e) => s + e.amount, 0)
              const left = (c.budget ?? 0) - actual
              return (
                <Fragment key={c.id}>
                  <tr className="phase-row">
                    <td colSpan={3}>
                      <strong>{c.label}</strong> <span className="muted">{c.category ? `${c.category} · ` : ''}{label(c)}</span>
                    </td>
                    <td className="num">
                      <strong>{fmtEur(actual)}</strong>
                    </td>
                    <td className="num">{c.budget === null ? <span className="muted">hors version</span> : fmtEur(c.budget)}</td>
                    <td className={`num ${left < 0 ? 'neg' : ''}`}>{c.budget === null ? '' : fmtEur(left)}</td>
                    <td className="actions">
                      <button
                        type="button"
                        className="btn ghost small"
                        onClick={() => setAdding({ id: c.id, date: todayIso(), amount: '', label: '' })}
                      >
                        + Montant
                      </button>
                    </td>
                  </tr>
                  {c.entries.map((e) => (
                    <tr key={e.id}>
                      <td />
                      <td>
                        <Field type="date" value={e.date} boxed ariaLabel="Date" onCommit={(v) => act(updateExtraCostActual(e.id, { date: v }))} />
                      </td>
                      <td>
                        <Field value={e.label} boxed placeholder="Libellé" onCommit={(v) => act(updateExtraCostActual(e.id, { label: v }))} />
                      </td>
                      <td className="num">
                        <Field
                          value={String(e.amount)}
                          boxed
                          width={100}
                          className="num"
                          ariaLabel="Montant"
                          validate={(v) => (Number.isFinite(parseNum(v)) && parseNum(v) >= 0 ? null : 'Montant invalide.')}
                          onCommit={(v) => act(updateExtraCostActual(e.id, { amount: parseNum(v) }))}
                        />
                      </td>
                      <td colSpan={2} />
                      <td className="actions">
                        <IconButton label="Supprimer ce montant" danger onClick={() => act(deleteExtraCostActual(e.id))}>
                          ✕
                        </IconButton>
                      </td>
                    </tr>
                  ))}
                  {adding?.id === c.id && (
                    <tr>
                      <td />
                      <td>
                        <input
                          className="field boxed"
                          type="date"
                          aria-label="Date"
                          value={adding.date}
                          onChange={(ev) => setAdding({ ...adding, date: ev.target.value })}
                        />
                      </td>
                      <td>
                        <input
                          className="field boxed"
                          placeholder="Libellé (facture, commande…)"
                          value={adding.label}
                          onChange={(ev) => setAdding({ ...adding, label: ev.target.value })}
                        />
                      </td>
                      <td className="num">
                        <input
                          className="field boxed num"
                          style={{ width: 100 }}
                          placeholder="Montant €"
                          aria-label="Montant"
                          value={adding.amount}
                          onChange={(ev) => setAdding({ ...adding, amount: ev.target.value })}
                        />
                      </td>
                      <td colSpan={3} className="actions">
                        <button
                          type="button"
                          className="btn primary small"
                          disabled={!adding.date || !(parseNum(adding.amount) > 0)}
                          onClick={async () => {
                            if (await act(addExtraCostActual(c.id, adding.date, parseNum(adding.amount), adding.label))) setAdding(null)
                          }}
                        >
                          Ajouter
                        </button>
                        <button type="button" className="btn ghost small" onClick={() => setAdding(null)}>
                          Annuler
                        </button>
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
            <tr className="total-row">
              <td colSpan={3}>Total</td>
              <td className="num">
                <strong>{fmtEur(totals.actual)}</strong>
              </td>
              <td className="num">{fmtEur(totals.budget)}</td>
              <td className={`num ${totals.actual > totals.budget ? 'neg' : ''}`}>{fmtEur(totals.budget - totals.actual)}</td>
              <td />
            </tr>
          </tbody>
        </table>
      )}
    </Card>
  )
}
