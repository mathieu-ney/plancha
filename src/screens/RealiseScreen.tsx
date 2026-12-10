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
      <WeekStrip
        statuses={statuses}
        first={firstWeek}
        last={lastWeek}
        thisWeek={thisWeek}
        week={week}
        memberCount={settings.members.filter((m) => m.person.active).length}
        onPick={setWeek}
        reference={data?.reference?.number}
      />
      {data ? (
        <WeekCard
          projectId={projectId}
          settings={settings}
          prestations={prestations}
          holidays={holidays}
          week={week}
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

/** Nombre de semaines affichées dans la frise. */
const STRIP = 8

/** Frise des semaines du projet (fenêtre autour de la semaine choisie) : validées, en cours, à valider. */
function WeekStrip({
  statuses,
  first,
  last,
  thisWeek,
  week,
  memberCount,
  onPick,
  reference,
}: {
  statuses: WeekStatus[]
  first: IsoDate
  last: IsoDate
  thisWeek: IsoDate
  week: IsoDate
  memberCount: number
  onPick: (w: IsoDate) => void
  reference: number | undefined
}) {
  const byWeek = new Map(statuses.map((s) => [s.week_start, s]))
  const all: IsoDate[] = []
  for (let w = first; w <= last; w = addWeeks(w, 1)) all.push(w)
  const at = Math.max(0, all.indexOf(week))
  const from = Math.max(0, Math.min(at - Math.floor(STRIP / 2) + 1, all.length - STRIP))
  const weeks = all.slice(from, from + STRIP)
  return (
    <div className="week-strip-bar">
      <button
        type="button"
        className="btn"
        aria-label="Semaine précédente"
        disabled={week <= first}
        onClick={() => onPick(addWeeks(week, -1))}
      >
        ‹
      </button>
      <div className="week-strip" role="tablist" aria-label="Semaines">
        {weeks.map((w) => {
          const s = byWeek.get(w)
          const expected = Math.max(s?.staffed_people ?? 0, (s?.validated ?? 0) + (s?.entered ?? 0))
          const future = w > thisWeek
          const done = !!s && expected > 0 && s.validated >= expected
          const state = future
            ? 'future'
            : done
              ? 'done'
              : w === thisWeek
                ? 'now'
                : s && (s.validated > 0 || s.entered > 0)
                  ? 'partial'
                  : expected > 0
                    ? 'todo'
                    : 'empty'
          const status = future
            ? 'À venir'
            : done
              ? `✓ ${s.validated}/${expected}`
              : state === 'now'
                ? 'En cours'
                : expected > 0
                  ? `${s?.validated ?? 0}/${expected}`
                  : '—'
          const title = future
            ? 'Semaine à venir'
            : `${s?.validated ?? 0} validée(s) sur ${expected || memberCount} personne(s)${s?.entered ? ` · ${s.entered} en cours de saisie` : ''}`
          return (
            <button
              key={w}
              type="button"
              role="tab"
              aria-selected={w === week}
              className={`wk ${state} ${w === week ? 'active' : ''}`}
              title={`Semaine du ${fmtShort(w)} · ${title}`}
              onClick={() => onPick(w)}
            >
              <b>S{weekNumber(w)}</b>
              <small>{fmtShort(w).slice(0, 5)}</small>
              <i>{status}</i>
            </button>
          )
        })}
      </div>
      <button
        type="button"
        className="btn"
        aria-label="Semaine suivante"
        disabled={week >= last}
        onClick={() => onPick(addWeeks(week, 1))}
      >
        ›
      </button>
      {week !== thisWeek && thisWeek >= first && thisWeek <= last && (
        <button type="button" className="btn ghost" onClick={() => onPick(thisWeek)}>
          Cette semaine
        </button>
      )}
      <span className="spacer" />
      <span className="muted small-12">
        Saisi et validé par le chef de projet, à partir du staffing{reference ? ` · référence plan V${reference}` : ''}
      </span>
    </div>
  )
}

const FMT_DAY = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', timeZone: 'UTC' })
const dayLabel = (d: IsoDate) => FMT_DAY.format(new Date(`${d}T00:00:00Z`))

function GapPill({ value }: { value: number }) {
  if (Math.abs(value) < 0.001) return <span className="gap-pill eq">=</span>
  return <span className={`gap-pill ${value > 0 ? 'up' : 'dn'}`}>{`${value > 0 ? '+' : '−'}${fmtNum(Math.abs(value))}`}</span>
}

function WeekCard({
  projectId,
  settings,
  prestations,
  holidays,
  week,
  thisWeek,
  data,
}: {
  projectId: string
  settings: ProjectSettings
  prestations: PrestationInfo[]
  holidays: Set<IsoDate>
  week: IsoDate
  thisWeek: IsoDate
  data: ActualWeekData
}) {
  const days = [0, 1, 2, 3, 4].map((i) => addDays(week, i))
  const future = week > thisWeek
  const prestaById = useMemo(() => new Map(prestations.map((p) => [p.id, p])), [prestations])
  const phaseName = (pid: string) => settings.phases.find((ph) => ph.id === prestaById.get(pid)?.phase_id)?.name
  const roleLabel = (id: string) => settings.roles.find((r) => r.role.id === id)?.role.label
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
  const staffedDay = new Map(data.staffed.map((s) => [`${s.person_id}|${s.prestation_id}|${s.date}`, s.days]))
  const keyDates = (d: IsoDate) => settings.keyDates.filter((k) => k.date === d)

  const rows = people.map((m) => {
    const pid = m.person.id
    const state = stateOf(pid)
    const lines = personWeek(
      state,
      data.staffed.filter((s) => s.person_id === pid).map((s) => ({ prestationId: s.prestation_id, date: s.date, days: s.days })),
      data.actual.filter((a) => a.person_id === pid).map((a) => ({ prestationId: a.prestation_id, date: a.date, days: a.days })),
      extras.get(pid) ?? [],
    )
    return { m, pid, state, lines }
  })
  const toValidate = rows.filter((r) => r.state !== 'validated')
  const validatedCount = rows.length - toValidate.length
  const team = rows.reduce(
    (t, r) => ({
      actual: t.actual + r.lines.reduce((s, l) => s + l.total, 0),
      staffed: t.staffed + r.lines.reduce((s, l) => s + l.staffed, 0),
    }),
    { actual: 0, staffed: 0 },
  )
  const validateAll = () =>
    act(
      validateWeek(
        projectId,
        week,
        toValidate.map((r) => r.pid),
      ),
      `Semaine ${weekNumber(week)} validée pour ${toValidate.length} personne(s).`,
    )

  return (
    <>
      <div className="card kpis">
        <div className="kpi">
          <small>
            Semaine {weekNumber(week)} · {dayLabel(week)} – {dayLabel(days[4])}
          </small>
          <b className="kpi-week">{future ? 'À venir' : `${validatedCount} / ${rows.length} validées`}</b>
        </div>
        <div className="kpi">
          <small>Réalisé (validé + pré-rempli)</small>
          <b>{fmtNum(team.actual)} j</b>
        </div>
        <div className="kpi">
          <small>Staffé</small>
          <b>
            {fmtNum(team.staffed)} j
            {Math.abs(team.actual - team.staffed) > 0.001 && (
              <em className={team.actual < team.staffed ? 'dn' : 'up'}>
                {team.actual > team.staffed ? '+' : '−'}
                {fmtNum(Math.abs(team.actual - team.staffed))} j
              </em>
            )}
          </b>
        </div>
        <span className="spacer" />
        {future ? (
          <span className="muted">Semaine à venir : rien à saisir.</span>
        ) : toValidate.length > 0 ? (
          <button type="button" className="btn primary" onClick={validateAll}>
            {toValidate.length === rows.length ? 'Valider la semaine' : `Valider ${toValidate.length === 1 ? 'la restante' : `les ${toValidate.length} restantes`}`}
          </button>
        ) : (
          <span className="chip ok">✓ Semaine entièrement validée</span>
        )}
      </div>

      <div className="card realise-card">
        {!data.reference && (
          <div className="notice warn" style={{ margin: 10 }}>
            ⚠ Aucune version du plan n’est enregistrée : pas de staffing à proposer.
          </div>
        )}
        <table className="t realise">
          <thead>
            <tr>
              <th style={{ width: 190 }}>Personne</th>
              <th style={{ minWidth: 230 }}>Prestation</th>
              {days.map((d, i) => (
                <th key={d} className={`day ${holidays.has(d) ? 'holiday' : ''}`} title={holidays.has(d) ? 'Férié' : undefined}>
                  <span className="dh">
                    {DOW[i]} {fmtShort(d).slice(0, 5)}
                  </span>
                  {keyDates(d).map((k) => (
                    <span key={k.id} className="kd-flag" title={k.label}>
                      <i />
                      {k.label}
                    </span>
                  ))}
                </th>
              ))}
              <th className="num">Réalisé</th>
              <th className="num" title="Staffé sur la semaine (repère)">
                Staffé
              </th>
              <th className="num">Écart</th>
              <th>Validation</th>
            </tr>
          </thead>
          {rows.map(({ m, pid, state, lines }) => {
            const editable = !future && state !== 'validated'
            const free = data.prestationIds.filter((p) => !lines.some((l) => l.prestationId === p))
            const validation =
              state === 'validated' ? (
                <span className="state-cell">
                  <span className="chip ok">✓ Validée</span>
                  <button
                    type="button"
                    className="link"
                    onClick={async () => {
                      if (
                        await confirmAction(
                          `Rouvrir la semaine ${weekNumber(week)} de ${name(m)} ? Elle ne comptera plus dans le consommé tant qu’elle n’est pas revalidée.`,
                          { title: 'Rouvrir la semaine', confirmLabel: 'Rouvrir' },
                        )
                      )
                        void act(reopenWeek(projectId, pid, week))
                    }}
                  >
                    Rouvrir
                  </button>
                </span>
              ) : future ? (
                <span className="muted">à venir</span>
              ) : (
                <span className="state-cell">
                  <button type="button" className="btn primary small" onClick={() => act(validateWeek(projectId, week, [pid]))}>
                    Valider la semaine
                  </button>
                  <small className="muted">{state === 'entered' ? 'Modifiée, non validée' : 'Pré-remplie depuis le staffing'}</small>
                  {state === 'entered' && (
                    <button
                      type="button"
                      className="link"
                      title="Abandonner la saisie et reprendre la proposition du staffing"
                      onClick={async () => {
                        if (
                          await confirmAction(`Abandonner la saisie de ${name(m)} pour cette semaine et reprendre le staffing ?`, {
                            title: 'Abandonner la saisie',
                            confirmLabel: 'Abandonner',
                            danger: true,
                          })
                        )
                          void act(resetWeekToStaffing(projectId, pid, week))
                      }}
                    >
                      Reprendre le staffing
                    </button>
                  )}
                </span>
              )
            const who = (
              <td className="who">
                <b>{name(m)}</b>
                <small>{roleLabel(m.role_id)}</small>
              </td>
            )
            return (
              <tbody key={pid} className={`person ${state}`}>
                {lines.length === 0 && (
                  <tr>
                    {who}
                    <td colSpan={days.length + 4} className="muted small-12">
                      Aucun staffing cette semaine.
                    </td>
                    <td>{validation}</td>
                  </tr>
                )}
                {lines.map((l, i) => (
                  <tr key={l.prestationId}>
                    {i === 0 ? who : <td />}
                    <td className="presta" title={phaseName(l.prestationId)}>
                      {prestaById.get(l.prestationId)?.label ?? '?'}
                      {l.staffed === 0 && (
                        <span className="hs-chip" title="Réalisé hors staffing">
                          Hors staffing
                        </span>
                      )}
                    </td>
                    {days.map((d) => {
                      const v = l.days.get(d) ?? 0
                      const sd = staffedDay.get(`${pid}|${l.prestationId}|${d}`) ?? 0
                      const off = timeOff.get(`${pid}|${d}`) ?? 0
                      const differs = Math.abs(v - sd) > 0.001
                      if (holidays.has(d)) return <td key={d} className="day holiday" title="Férié" />
                      const look = state === 'validated' || future ? 'v' : state === 'suggested' ? 'sg' : differs ? 'ed' : 'plain'
                      return (
                        <td
                          key={d}
                          className={`day ${off ? 'absent' : ''}`}
                          title={[off ? `Congé : ${fmtNum(off)} j` : '', differs ? `Staffé : ${fmtNum(sd)} j` : ''].filter(Boolean).join(' · ') || undefined}
                        >
                          {editable ? (
                            <Field
                              value={v ? fmtNum(v) : ''}
                              placeholder="·"
                              className={`rin ${look}`}
                              ariaLabel={`${name(m)} ${prestaById.get(l.prestationId)?.label} ${fmtShort(d)}`}
                              validate={validDay}
                              onCommit={(raw) =>
                                act(setActualCell(projectId, pid, l.prestationId, d, raw.trim() ? parseNum(raw) : 0))
                              }
                            />
                          ) : (
                            <span className={`rin ${v ? 'v' : 'z'} ${v && differs ? 'dif' : ''}`}>{v ? fmtNum(v) : ''}</span>
                          )}
                        </td>
                      )
                    })}
                    <td className="num">
                      <strong>{fmtNum(l.total)}</strong>
                    </td>
                    <td className="num muted">{fmtNum(l.staffed)}</td>
                    <td className="num">{!future && <GapPill value={l.total - l.staffed} />}</td>
                    <td>{i === 0 && validation}</td>
                  </tr>
                ))}
                {editable && free.length > 0 && (
                  <tr className="add-line">
                    <td />
                    <td colSpan={days.length + 5}>
                      <select
                        className="add-select"
                        value=""
                        aria-label={`Ajouter une prestation pour ${name(m)}`}
                        onChange={(e) => {
                          if (!e.target.value) return
                          setExtras(new Map(extras).set(pid, [...(extras.get(pid) ?? []), e.target.value]))
                        }}
                      >
                        <option value="">+ Réalisé hors staffing</option>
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
              </tbody>
            )
          })}
          <tbody>
            <tr className="total-row">
              <td colSpan={2}>Équipe</td>
              {days.map((d) => (
                <td key={d} />
              ))}
              <td className="num">
                <strong>{fmtNum(team.actual)}</strong>
              </td>
              <td className="num">{fmtNum(team.staffed)}</td>
              <td className="num">{!future && <GapPill value={team.actual - team.staffed} />}</td>
              <td />
            </tr>
          </tbody>
        </table>
        <div className="legend realise-legend">
          <span>
            <i className="rin v sw-r">0,5</i> Validé
          </span>
          <span>
            <i className="rin sg sw-r">0,5</i> Pré-rempli depuis le staffing
          </span>
          <span>
            <i className="rin ed sw-r">0,5</i> Modifié
          </span>
          <span>
            <i className="rin v dif sw-r">0,25</i> Écart avec le staffé
          </span>
          <span>
            <span className="hs-chip">Hors staffing</span> Prestation choisie à la saisie
          </span>
          <span className="spacer" />
          <span>Seules les semaines validées comptent dans le consommé · une semaine validée peut être rouverte</span>
        </div>
      </div>
    </>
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
                      <strong>{c.label}</strong> <span className="muted">{label(c)}</span>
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
