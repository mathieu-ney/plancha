import { Fragment, useMemo, useState, type MouseEvent } from 'react'
import {
  assignGeneric,
  getProjectSettings,
  getStaffing,
  listHolidayOverrides,
  listPrestations,
  pasteStaffedCells,
  restoreStaffedCells,
  setStaffedCell,
  staffPeriod,
  type Member,
  type PrestationInfo,
  type ProjectSettings,
  type StaffedSnapshot,
  type StaffingData,
} from '../data'
import { fmtShort, mondayOf, type IsoDate } from '../domain/dates'
import { holidaySet, workingDays } from '../domain/holidays'
import { bucketsOf, type Scale } from '../domain/staffing'
import { parseNum, showToast } from '../ui/actions'
import { CalendarHead, CalendarNav } from '../ui/calendar'
import { dayClass as dayClassOf, defaultRepeatUntil, fmtNum, useCalendarWindow } from '../ui/calendarUtils'
import { SelectionBar } from '../ui/grid'
import { Modal } from '../ui/modal'
import { StatusPill } from '../ui/statusPill'
import { useGridClipboard, useGridSelection } from '../ui/gridSelection'
import { friendlyError } from '../data'
import { useQuery } from '../ui/hooks'

const SCALES: { value: Scale; label: string }[] = [
  { value: 'day', label: 'Jour' },
  { value: 'sprint', label: 'Sprint' },
  { value: 'month', label: 'Mois' },
  { value: 'phase', label: 'Phases' },
]

const name = (m: Member) => `${m.person.first_name} ${m.person.last_name}`

/** Staffing (SPEC §3.4, §5) : personnes nommées par rôle, comparées à la version de référence du plan. */
/** `focus` : date à afficher d'emblée (lien depuis les Alertes). */
export function StaffingScreen({ projectId, focus }: { projectId: string; focus?: IsoDate }) {
  const { data: settings } = useQuery(() => getProjectSettings(projectId), [projectId])
  const { data: prestations } = useQuery(() => listPrestations(projectId), [projectId])
  const { data: overrides } = useQuery(listHolidayOverrides, [])
  const { data: staffing } = useQuery(() => getStaffing(projectId), [projectId])
  if (!settings || !prestations || !overrides || !staffing) return <div className="muted">Chargement…</div>
  const holidays = holidaySet(settings.project.start_date, settings.project.end_date, overrides)
  return (
    <StaffingView
      key={`${projectId}|${focus ?? ''}`}
      projectId={projectId}
      focus={focus}
      settings={settings}
      prestations={prestations}
      staffing={staffing}
      holidays={holidays}
    />
  )
}

type ViewProps = {
  projectId: string
  focus?: IsoDate
  settings: ProjectSettings
  prestations: PrestationInfo[]
  staffing: StaffingData
  holidays: Set<IsoDate>
}

type Assigning = { genericId: string; personId: string; from: IsoDate; to: IsoDate }
type PeriodForm = { personId: string; prestationId: string; from: IsoDate; to: IsoDate; perDay: string }

function StaffingView({ projectId, focus, settings, prestations, staffing, holidays }: ViewProps) {
  const { project, phases, sprints, members } = settings
  const { start, setStart, days, today } = useCalendarWindow(project, focus)
  const [scale, setScale] = useState<Scale>('day')
  const [filter, setFilter] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [editInit, setEditInit] = useState<string | undefined>(undefined)
  const [saving, setSaving] = useState(0)
  const [lastImputation, setLastImputation] = useState<Map<string, string>>(new Map())
  const [assigning, setAssigning] = useState<Assigning | null>(null)
  const [period, setPeriod] = useState<PeriodForm | null>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const toggleRole = (id: string) =>
    setCollapsed((c) => {
      const n = new Set(c)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  const ref = staffing.reference
  const inRef = useMemo(() => new Set(staffing.prestationIds), [staffing.prestationIds])
  const prestaById = useMemo(() => new Map(prestations.map((p) => [p.id, p])), [prestations])
  const resById = useMemo(() => new Map(staffing.resources.map((r) => [r.id, r])), [staffing.resources])
  const roleOfPerson = useMemo(() => new Map(members.map((m) => [m.person.id, m.role_id])), [members])
  const keep = (pid: string) => !filter || pid === filter

  // ── Agrégats par jour ──
  const model = useMemo(() => {
    const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v)
    const staffedParts = new Map<string, Map<string, number>>() // personne|date → prestation → j
    const covered = new Map<string, number>() // générique|date|prestation → j
    const covers = new Map<string, Set<string>>() // personne|date → ressources couvertes
    const roleStaffed = new Map<string, number>() // rôle|date
    const rolePhaseStaffed = new Map<string, number>() // rôle|phase
    for (const s of staffing.staffed) {
      if (s.generic_resource_id) {
        add(covered, `${s.generic_resource_id}|${s.date}|${s.prestation_id}`, s.days)
        const k = `${s.person_id}|${s.date}`
        covers.set(k, (covers.get(k) ?? new Set()).add(s.generic_resource_id))
      }
      const role = roleOfPerson.get(s.person_id)
      if (role) add(rolePhaseStaffed, `${role}|${prestaById.get(s.prestation_id)?.phase_id}`, s.days)
      if (!keep(s.prestation_id)) continue
      const k = `${s.person_id}|${s.date}`
      const parts = staffedParts.get(k) ?? new Map<string, number>()
      parts.set(s.prestation_id, (parts.get(s.prestation_id) ?? 0) + s.days)
      staffedParts.set(k, parts)
      if (role) add(roleStaffed, `${role}|${s.date}`, s.days)
    }
    const rolePlan = new Map<string, number>() // rôle|date
    const remaining = new Map<string, number>() // générique|date
    const remainingTotal = new Map<string, number>() // générique
    const span = new Map<string, { first: IsoDate; last: IsoDate }>() // générique : arrivée, sortie
    for (const p of staffing.planned) {
      const g = resById.get(p.generic_resource_id)
      if (!g) continue
      const sp = span.get(g.id)
      span.set(g.id, { first: !sp || p.date < sp.first ? p.date : sp.first, last: !sp || p.date > sp.last ? p.date : sp.last })
      if (!keep(p.prestation_id)) continue
      add(rolePlan, `${g.role_id}|${p.date}`, p.days)
      const left = p.days - (covered.get(`${g.id}|${p.date}|${p.prestation_id}`) ?? 0)
      if (left > 0.001) {
        add(remaining, `${g.id}|${p.date}`, left)
        add(remainingTotal, g.id, left)
      }
    }
    const rolePhasePlan = new Map<string, number>()
    for (const l of staffing.lines) {
      if (!inRef.has(l.prestation_id)) continue
      add(rolePhasePlan, `${l.role_id}|${prestaById.get(l.prestation_id)?.phase_id}`, l.days)
    }
    const timeOff = new Map(staffing.timeOff.map((t) => [`${t.person_id}|${t.date}`, t.days]))
    const elsewhere = new Map(staffing.elsewhere.map((t) => [`${t.person_id}|${t.date}`, t.days]))
    return {
      staffedParts,
      covers,
      roleStaffed,
      rolePlan,
      remaining,
      remainingTotal,
      span,
      rolePhasePlan,
      rolePhaseStaffed,
      timeOff,
      elsewhere,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staffing, filter, prestaById, resById, roleOfPerson, inRef])

  const staffedOn = (personId: string, d: IsoDate) =>
    [...(model.staffedParts.get(`${personId}|${d}`)?.values() ?? [])].reduce((a, b) => a + b, 0)

  // ── Colonnes ──
  const projectDays = useMemo(
    () => workingDays(project.start_date, project.end_date, holidays),
    [project.start_date, project.end_date, holidays],
  )
  const buckets = useMemo(
    () => (scale === 'day' ? null : bucketsOf(scale, projectDays, sprints, phases)),
    [scale, projectDays, sprints, phases],
  )
  /** Somme d'une valeur journalière sur une colonne agrégée. */
  const sumOver = (key: string, value: (d: IsoDate) => number) =>
    projectDays.filter((d) => buckets!.keyOf(d) === key).reduce((s, d) => s + value(d), 0)

  // ── Lignes ──
  const roles = settings.roles.filter(
    (r) =>
      members.some((m) => m.role_id === r.role.id) ||
      staffing.lines.some((l) => l.role_id === r.role.id && inRef.has(l.prestation_id)),
  )
  const genericsOf = (roleId: string) =>
    staffing.resources.filter((g) => g.role_id === roleId && (model.remainingTotal.get(g.id) ?? 0) > 0.001)

  const write = async (p: Promise<string>, onDone?: (msg: string) => void) => {
    setSaving((n) => n + 1)
    try {
      const msg = await p
      onDone?.(msg)
      return true
    } catch (e) {
      showToast(friendlyError(e), 'error')
      return false
    } finally {
      setSaving((n) => n - 1)
    }
  }

  const commit = (m: Member, d: IsoDate, raw: string) => {
    setEditing(null)
    setEditInit(undefined)
    setTimeout(() => sel.wrapRef.current?.focus({ preventScroll: true }))
    const v = raw.trim() === '' ? 0 : parseNum(raw)
    if (!Number.isFinite(v) || v < 0 || v > 1 || v * 4 !== Math.trunc(v * 4)) {
      showToast('Charge au pas de 0,25 j, entre 0 et 1.', 'error')
      return
    }
    const parts = model.staffedParts.get(`${m.person.id}|${d}`)
    const current = filter ? (parts?.get(filter) ?? 0) : staffedOn(m.person.id, d)
    if (Math.abs(current - v) < 0.001) return
    void write(setStaffedCell(projectId, m.person.id, d, v, filter || null), (msg) => {
      if (!msg) return
      setLastImputation(new Map(lastImputation).set(`${m.person.id}|${d}`, msg))
      showToast(`${name(m)}, ${fmtShort(d)} : ${msg}`)
    })
  }

  const openAssign = (genericId: string) => {
    const sp = model.span.get(genericId)
    const role = resById.get(genericId)?.role_id
    const first = members.find((m) => m.role_id === role && m.person.active)
    // Premier jour encore à pourvoir.
    let from = sp?.first ?? project.start_date
    for (const d of projectDays) if ((model.remaining.get(`${genericId}|${d}`) ?? 0) > 0) { from = d; break }
    setAssigning({ genericId, personId: first?.person.id ?? '', from, to: sp?.last ?? project.end_date })
    setPeriod(null)
  }

  // ── Sélection, copier-coller, semaine type (SPEC §4.6) ──
  const rowKeys: string[] = []
  for (const { role } of roles) {
    if (collapsed.has(role.id)) continue
    for (const m of members.filter((x) => x.role_id === role.id)) rowKeys.push(`p:${m.person.id}`)
    for (const g of genericsOf(role.id)) rowKeys.push(`g:${g.id}`)
  }
  const colKeys = scale === 'day' ? days : (buckets?.periods.map((p) => p.key) ?? [])
  const sel = useGridSelection(rowKeys, colKeys)
  const dayValue = (row: string, d: IsoDate) => {
    const id = row.slice(2)
    if (row.startsWith('r:')) return model.rolePlan.get(`${id}|${d}`) ?? 0
    if (row.startsWith('p:')) return staffedOn(id, d)
    return model.remaining.get(`${id}|${d}`) ?? 0
  }
  const personById = new Map(members.map((m) => [m.person.id, m]))
  const personLabel = (id: string) => (personById.get(id) ? name(personById.get(id)!) : '?')
  const clip = useGridClipboard<StaffedSnapshot>(sel, {
    rows: rowKeys,
    canPaste: scale === 'day' && !!ref,
    valueOf: (row, col) => (scale === 'day' ? dayValue(row, col) : sumOver(col, (d) => dayValue(row, d))),
    parentOf: (row) => {
      if (row.startsWith('p:')) return `r:${roleOfPerson.get(row.slice(2))}`
      if (row.startsWith('g:')) return `r:${resById.get(row.slice(2))?.role_id}`
      return undefined
    },
    targetOf: (row) => (row.startsWith('p:') && scale === 'day' && ref ? row.slice(2) : null),
    labelOf: personLabel,
    paste: (cells, dryRun) =>
      pasteStaffedCells(
        projectId,
        cells.map((c) => ({ personId: c.target, date: c.date, days: c.days })),
        filter || null,
        dryRun,
      ),
    restore: (snap) => restoreStaffedCells(projectId, snap),
    edit: (row, col, initial) => {
      if (!row.startsWith('p:') || scale !== 'day' || !ref || holidays.has(col)) return
      setEditInit(initial)
      setEditing(`${row.slice(2)}|${col}`)
    },
    track: async (p) => {
      setSaving((n) => n + 1)
      try {
        return await p
      } finally {
        setSaving((n) => n - 1)
      }
    },
  })
  const cellSel = (row: string, col: string) =>
    `${sel.isSelected(row, col) ? ' sel' + sel.edges(row, col) : ''}${sel.isActive(row, col) ? ' active-cell' : ''}`
  const cellEvents = (row: string, col: string) => ({
    onMouseDown: (e: MouseEvent) => sel.cellDown({ row, col }, e),
    onMouseEnter: () => sel.cellEnter({ row, col }),
    'data-row': row,
    'data-col': col,
  })

  const label = filter ? prestaById.get(filter)?.label : undefined
  const dayClass = (d: IsoDate) => dayClassOf(d, holidays, today)
  const colCount = scale === 'day' ? days.length : (buckets?.periods.length ?? 0)

  return (
    <div className="stack">
      <div className="page-head" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
        <h1>Staffing</h1>
        <div className="seg" role="tablist" aria-label="Échelle">
          {SCALES.map((s) => (
            <button key={s.value} type="button" className={scale === s.value ? 'active' : ''} onClick={() => setScale(s.value)}>
              {s.label}
            </button>
          ))}
        </div>
        <span className="muted">
          {ref ? (
            <>
              Comparé au plan <strong>V{ref.number}</strong>
              {ref.label ? ` · ${ref.label}` : ''} (version de référence, enregistrée le {fmtShort(ref.saved_at!.slice(0, 10))})
            </>
          ) : (
            'Aucune version du plan enregistrée'
          )}
        </span>
        <span className="actions">
          <span className={`chip ${saving ? 'warn' : 'ok'}`} title="Le staffing n'est pas versionné : chaque modification est enregistrée aussitôt.">
            {saving ? 'Enregistrement…' : '✓ Enregistré automatiquement'}
          </span>
        </span>
      </div>

      {!ref && (
        <div className="notice warn">
          ⚠ Le staffing se compare à la dernière version enregistrée du plan de charge. Enregistrez une version dans{' '}
          <a href={`#/p/${projectId}/plan`}>Plan de charge</a> pour savoir quoi staffer.
        </div>
      )}

      <div className="cal-toolbar">
        {scale === 'day' ? (
          <CalendarNav start={start} setStart={setStart} days={days} phases={phases} />
        ) : (
          <span className="muted">Lecture seule : totaux de jours par {scale === 'phase' ? 'phase' : scale}. Cliquer une colonne l'ouvre au jour.</span>
        )}
        <div className="form-row" style={{ gap: 6 }}>
          <label className="inline">
            Prestation
            <select className="field boxed" style={{ width: 240 }} value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="">Toutes</option>
              {phases.map((ph) => (
                <optgroup key={ph.id} label={ph.name}>
                  {prestations
                    .filter((p) => p.phase_id === ph.id && inRef.has(p.id))
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          </label>
          {scale === 'day' && (
            <button
              type="button"
              className="btn small"
              disabled={members.length === 0}
              onClick={() => {
                setAssigning(null)
                setPeriod({ personId: members[0]?.person.id ?? '', prestationId: filter, from: days[0], to: days[4], perDay: '1' })
              }}
            >
              Saisir une période…
            </button>
          )}
        </div>
      </div>

      {filter && (
        <div className="notice ok">
          Filtre « {label} » : les cellules ne montrent que la part de cette prestation, et toute saisie lui est imputée.
        </div>
      )}

      {assigning && (
        <AssignForm
          value={assigning}
          onChange={setAssigning}
          generic={resById.get(assigning.genericId)!.label}
          candidates={members.filter((m) => m.role_id === resById.get(assigning.genericId)?.role_id && m.person.active)}
          onCancel={() => setAssigning(null)}
          onSubmit={async () => {
            const ok = await write(
              assignGeneric(projectId, assigning.genericId, assigning.personId, assigning.from, assigning.to),
              (msg) => showToast(msg),
            )
            if (ok) setAssigning(null)
          }}
        />
      )}
      {period && (
        <PeriodFormCard
          value={period}
          onChange={setPeriod}
          members={members.filter((m) => m.person.active)}
          prestations={prestations.filter((p) => inRef.has(p.id))}
          phases={phases}
          onCancel={() => setPeriod(null)}
          onSubmit={async () => {
            const v = parseNum(period.perDay)
            const ok = await write(
              staffPeriod(projectId, period.personId, period.from, period.to, v, period.prestationId || null),
              (msg) => showToast(msg),
            )
            if (ok) setPeriod(null)
          }}
        />
      )}

      <div className="card cal-wrap" ref={sel.wrapRef} tabIndex={0} onKeyDown={clip.onKeyDown}>
        <table className={`cal ${scale === 'day' ? '' : 'agg'}`}>
          {scale === 'day' ? (
            <CalendarHead days={days} settings={settings} holidays={holidays} today={today} onDayClick={(d, e) => sel.selectCol(d, e)}
            onRangeClick={(period, e) => sel.selectCols(period, e)}
          />
          ) : (
            <thead>
              <tr className="h-period">
                <th className="sticky" />
                {buckets!.periods.map((p) => (
                  <th
                    key={p.key}
                    className={p.start <= today && today <= p.end ? 'today' : ''}
                    title={p.key === 'hors' ? `${p.days} jours ouvrés hors ${scale === 'sprint' ? 'sprints' : 'phases'} · ouvrir au jour` : `${fmtShort(p.start)} → ${fmtShort(p.end)} · ouvrir au jour`}
                    onClick={() => {
                      setScale('day')
                      setStart(mondayOf(p.start))
                    }}
                  >
                    <span className="p-label">{p.label}</span>
                    <span className="p-dates">
                      {p.key === 'hors' ? `${p.days} j ouvrés` : `${fmtShort(p.start)} → ${fmtShort(p.end)}`}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {roles.map(({ role }) => {
              const allPeople = members.filter((m) => m.role_id === role.id)
              const folded = collapsed.has(role.id)
              const people = folded ? [] : allPeople
              const generics = folded ? [] : genericsOf(role.id)
              const rolePhases = phases.filter(
                (ph) => model.rolePhasePlan.has(`${role.id}|${ph.id}`) || model.rolePhaseStaffed.has(`${role.id}|${ph.id}`),
              )
              return (
                <Fragment key={role.id}>
                  <tr className="role-row">
                    <th
                      className="sticky"
                      title="Plan de charge de la version de référence (lecture seule ; il se modifie dans Plan de charge)"
                    >
                      <span className="role-head">
                      <button
                        type="button"
                        className={`role-fold${folded ? ' folded' : ''}`}
                        title={folded ? 'Déplier' : 'Replier'}
                        aria-expanded={!folded}
                        onClick={(e) => {
                          e.stopPropagation()
                          toggleRole(role.id)
                        }}
                      >
                        ▾
                      </button>
                      <span className="role-name" title={`${role.label} · ${allPeople.length} personne${allPeople.length > 1 ? 's' : ''}`}>
                        <strong>{role.code}</strong> <span className="muted">{role.label}</span>
                      </span>
                      <small className="role-count">{allPeople.length ? `${allPeople.length} pers.` : 'Personne'}</small>
                      <PhaseStatus
                        phases={rolePhases.map((ph) => ({
                          phase: ph,
                          plan: model.rolePhasePlan.get(`${role.id}|${ph.id}`) ?? 0,
                          staffed: model.rolePhaseStaffed.get(`${role.id}|${ph.id}`) ?? 0,
                        }))}
                        onGo={(ph) => {
                          setScale('day')
                          setStart(mondayOf(ph.start_date))
                        }}
                      />
                      </span>
                    </th>
                    {scale === 'day'
                      ? weeksOf(days).map((w) => {
                          const plan = w.days.reduce((t, d) => t + (model.rolePlan.get(`${role.id}|${d}`) ?? 0), 0)
                          const st = w.days.reduce((t, d) => t + (model.roleStaffed.get(`${role.id}|${d}`) ?? 0), 0)
                          const gap = st - plan
                          const off = w.days.every((d) => holidays.has(d))
                          return (
                            <td
                              key={w.monday}
                              colSpan={w.days.length}
                              onMouseDown={sel.startFree}
                              className={`role-week${off ? ' holiday' : ''}${Math.abs(gap) > 0.001 ? ' bad' : ''}`}
                              title={`Semaine du ${fmtShort(w.monday)} · prévu ${fmtNum(plan)} j · staffé ${fmtNum(st)} j`}
                            >
                              {plan || st ? <span className="pv">{fmtNum(plan)} j</span> : ''}
                              {Math.abs(gap) > 0.001 ? (
                                <span className={`dv ${gap > 0 ? 'up' : 'dn'}`}>
                                  {gap > 0 ? '+' : '−'}
                                  {fmtNum(Math.abs(gap))} j
                                </span>
                              ) : (
                                plan > 0 && (
                                  <span className="peq" title="Prévu = jours staffés">
                                    =
                                  </span>
                                )
                              )}
                            </td>
                          )
                        })
                      : buckets!.periods.map((p) => {
                          const plan = sumOver(p.key, (d) => model.rolePlan.get(`${role.id}|${d}`) ?? 0)
                          const st = sumOver(p.key, (d) => model.roleStaffed.get(`${role.id}|${d}`) ?? 0)
                          const gap = st - plan
                          return (
                            <td
                              key={p.key}
                              className="role-total agg-cell"
                              title={`Plan ${fmtNum(plan)} j · staffé ${fmtNum(st)} j`}
                            >
                              {plan || st ? fmtNum(plan) : ''}
                              {Math.abs(gap) > 0.001 && (
                                <span className={`gap ${gap > 0 ? 'over' : 'under'}`}>
                                  {gap > 0 ? '+' : '−'}
                                  {fmtNum(Math.abs(gap))}
                                </span>
                              )}
                            </td>
                          )
                        })}
                  </tr>
                  {people.map((m) => (
                    <tr key={m.person.id} className="res-row person-row">
                      <th
                        className="sticky selectable"
                        title={m.other_projects.length ? `Aussi sur : ${m.other_projects.join(', ')}` : undefined}
                        onClick={(e) => sel.selectRow(`p:${m.person.id}`, e)}
                      >
                        <span className="res-label">{name(m)}</span>
                        {!m.person.active && <span className="chip">inactif</span>}
                        {m.other_projects.length > 0 && <span className="elsewhere-tag">+{m.other_projects.length} projet</span>}
                      </th>
                      {scale === 'day'
                        ? days.map((d) => {
                            const k = `${m.person.id}|${d}`
                            const parts = model.staffedParts.get(k)
                            const v = staffedOn(m.person.id, d)
                            const off = model.timeOff.get(k) ?? 0
                            const other = model.elsewhere.get(k) ?? 0
                            const blocked = holidays.has(d) || off >= 1
                            const editable = !!ref && !holidays.has(d)
                            const tip = [
                              `${name(m)} · ${fmtShort(d)}`,
                              ...[...(parts ?? [])].map(([pid, x]) => `${prestaById.get(pid)?.label ?? '?'} : ${fmtNum(x)} j`),
                              model.covers.get(k)?.size
                                ? `Remplace : ${[...model.covers.get(k)!].map((g) => resById.get(g)?.label).join(', ')}`
                                : '',
                              off ? `Congé : ${fmtNum(off)} j` : '',
                              other ? `Autres projets : ${fmtNum(other)} j${v + other > 1 ? ' (surcharge)' : ''}` : '',
                              lastImputation.get(k) ? `Dernière saisie : ${lastImputation.get(k)}` : '',
                            ]
                              .filter(Boolean)
                              .join('\n')
                            const cls = [
                              'cell',
                              dayClass(d),
                              v >= 1 ? 'full' : v > 0 ? `part q${Math.round(v * 4)}` : 'empty',
                              off ? 'absent' : '',
                              other ? 'elsewhere' : '',
                              v + other > 1 ? 'over' : '',
                              editable && !blocked ? 'editable' : '',
                            ]
                              .filter(Boolean)
                              .join(' ')
                            if (editing === k) {
                              return (
                                <td key={d} className={cls}>
                                  <input
                                    autoFocus
                                    className="cell-input"
                                    defaultValue={
                                      editInit ?? ((filter ? parts?.get(filter) : v) ? fmtNum(filter ? (parts?.get(filter) ?? 0) : v) : '')
                                    }
                                    aria-label={`${name(m)} ${fmtShort(d)}`}
                                    onBlur={(e) => e.currentTarget.dataset.done || commit(m, d, e.target.value)}
                                    onKeyDown={(e) => {
                                      e.stopPropagation()
                                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                                      // Flèche : enregistre la saisie et passe à la cellule voisine (comme dans un tableur).
                                      if (e.key.startsWith('Arrow')) {
                                        e.preventDefault()
                                        e.currentTarget.dataset.done = '1'
                                    commit(m, d, e.currentTarget.value)
                                        sel.navKey(e)
                                      }
                                      if (e.key === 'Escape') {
                                        setEditing(null)
                                        setEditInit(undefined)
                                        sel.wrapRef.current?.focus({ preventScroll: true })
                                      }
                                    }}
                                    onFocus={(e) =>
                                      editInit ? e.target.setSelectionRange(e.target.value.length, e.target.value.length) : e.target.select()
                                    }
                                  />
                                </td>
                              )
                            }
                            return (
                              <td
                                key={d}
                                className={`${cls}${cellSel(`p:${m.person.id}`, d)}`}
                                title={tip}
                                {...cellEvents(`p:${m.person.id}`, d)}
                                onDoubleClick={() => editable && !blocked && setEditing(k)}
                              >
                                {v > 0 ? fmtNum(v) : holidays.has(d) ? '' : <span className="dot">·</span>}
                              </td>
                            )
                          })
                        : buckets!.periods.map((p) => {
                            const v = sumOver(p.key, (d) => staffedOn(m.person.id, d))
                            return (
                              <td
                                key={p.key}
                                className={`cell agg-cell${cellSel(`p:${m.person.id}`, p.key)}`}
                                {...cellEvents(`p:${m.person.id}`, p.key)}
                              >
                                {v ? fmtNum(v) : ''}
                              </td>
                            )
                          })}
                    </tr>
                  ))}
                  {generics.map((g) => {
                    const sp = model.span.get(g.id)
                    return (
                      <tr key={g.id} className="res-row generic-row">
                        <th
                          className="sticky selectable"
                          onClick={(e) => (e.target as HTMLElement).tagName !== 'BUTTON' && sel.selectRow(`g:${g.id}`, e)}
                          title={sp ? `Arrivée ${fmtShort(sp.first)} · sortie ${fmtShort(sp.last)} (plan V${ref?.number})` : undefined}
                        >
                          <span className="res-label">{g.label}</span>
                          <span className="muted"> à pourvoir {fmtNum(model.remainingTotal.get(g.id) ?? 0)} j</span>{' '}
                          {people.some((m) => m.person.active) && (
                            <button type="button" className="btn ghost small" onClick={() => openAssign(g.id)}>
                              Affecter…
                            </button>
                          )}
                        </th>
                        {scale === 'day'
                          ? days.map((d) => {
                              const v = model.remaining.get(`${g.id}|${d}`) ?? 0
                              return (
                                <td
                                  key={d}
                                  className={`cell todo ${dayClass(d)}${cellSel(`g:${g.id}`, d)}`}
                                  {...cellEvents(`g:${g.id}`, d)}
                                  title={v ? `${g.label} · ${fmtShort(d)} : ${fmtNum(v)} j à pourvoir` : undefined}
                                >
                                  {v > 0 ? fmtNum(v) : ''}
                                </td>
                              )
                            })
                          : buckets!.periods.map((p) => {
                              const v = sumOver(p.key, (d) => model.remaining.get(`${g.id}|${d}`) ?? 0)
                              return (
                                <td
                                  key={p.key}
                                  className={`cell todo agg-cell${cellSel(`g:${g.id}`, p.key)}`}
                                  {...cellEvents(`g:${g.id}`, p.key)}
                                >
                                  {v ? fmtNum(v) : ''}
                                </td>
                              )
                            })}
                      </tr>
                    )
                  })}
                  {!folded && people.length === 0 && (
                    <tr className="res-row">
                      <th className="sticky muted">Aucun membre de ce rôle</th>
                      <td colSpan={colCount} className="muted">
                        Ajoutez des membres dans <a href={`#/p/${projectId}/parametres`}>⚙ Paramètres</a>.
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
      <SelectionBar sel={sel} clip={clip} labelOf={personLabel} defaultUntil={defaultRepeatUntil(days[days.length - 1], phases)} />
      <div className="legend">
        <span>
          <i className="sw full" /> 1 j
        </span>
        <span>
          <i className="sw part q2" /> partiel
        </span>
        <span>
          <i className="sw todo" /> à pourvoir
        </span>
        <span>
          <i className="sw holiday" /> férié
        </span>
        <span>
          <i className="sw absent" /> congé
        </span>
        <span>
          <i className="sw elsewhere" /> chargé sur un autre projet
        </span>
        <span className="muted">
          {scale === 'day'
            ? 'Cliquer-glisser pour sélectionner ; double-clic, Entrée ou un chiffre pour saisir (0,25 → 1). Une saisie reprend d’abord ce qui reste à pourvoir ce jour-là, puis la prestation qui manque le plus.'
            : 'Écart au plan : + staffé en trop, − manquant.'}
        </span>
      </div>
    </div>
  )
}

function AssignForm({
  value,
  onChange,
  generic,
  candidates,
  onCancel,
  onSubmit,
}: {
  value: Assigning
  onChange: (v: Assigning) => void
  generic: string
  candidates: Member[]
  onCancel: () => void
  onSubmit: () => void
}) {
  const valid = !!value.personId && value.from <= value.to
  return (
    <Modal
      title={`Affecter ${generic}`}
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onCancel}>
            Annuler
          </button>
          <button type="submit" form="assign-form" className="btn primary" disabled={!valid}>
            Affecter
          </button>
        </>
      }
    >
      <form
        id="assign-form"
        className="modal-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (valid) onSubmit()
        }}
      >
        <label>
          Personne
          <select className="field boxed" value={value.personId} onChange={(e) => onChange({ ...value, personId: e.target.value })}>
            {candidates.length === 0 && <option value="">Aucune personne active pour ce rôle</option>}
            {candidates.map((m) => (
              <option key={m.person.id} value={m.person.id}>
                {name(m)}
              </option>
            ))}
          </select>
        </label>
        <div className="modal-row">
          <label>
            Du
            <input className="field boxed" type="date" value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} />
          </label>
          <label>
            Au
            <input className="field boxed" type="date" value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} />
          </label>
        </div>
        {value.from > value.to && <p className="modal-error">La date de fin précède la date de début.</p>}
        <p className="muted small">
          La personne reprend jour par jour ce qui reste à pourvoir, dans la limite de ses disponibilités (congés, fériés, charge déjà
          staffée). Ce qui ne peut pas être placé reste à pourvoir.
        </p>
      </form>
    </Modal>
  )
}

function PeriodFormCard({
  value,
  onChange,
  members,
  prestations,
  phases,
  onCancel,
  onSubmit,
}: {
  phases: ProjectSettings['phases']
  value: PeriodForm
  onChange: (v: PeriodForm) => void
  members: Member[]
  prestations: PrestationInfo[]
  onCancel: () => void
  onSubmit: () => void
}) {
  const valid = !!value.personId && value.from <= value.to
  return (
    <Modal
      title="Saisir une période"
      width={520}
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onCancel}>
            Annuler
          </button>
          <button type="submit" form="period-form" className="btn primary" disabled={!valid}>
            Appliquer
          </button>
        </>
      }
    >
      <form
        id="period-form"
        className="modal-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (valid) onSubmit()
        }}
      >
        <label>
          Personne
          <select className="field boxed" value={value.personId} onChange={(e) => onChange({ ...value, personId: e.target.value })}>
            {members.map((m) => (
              <option key={m.person.id} value={m.person.id}>
                {name(m)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Prestation
          <select className="field boxed" value={value.prestationId} onChange={(e) => onChange({ ...value, prestationId: e.target.value })}>
            <option value="">Automatique</option>
            {phases.map((ph) => (
              <optgroup key={ph.id} label={ph.name}>
                {prestations
                  .filter((p) => p.phase_id === ph.id)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
        <div className="modal-row three">
          <label>
            Du
            <input className="field boxed" type="date" value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} />
          </label>
          <label>
            Au
            <input className="field boxed" type="date" value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} />
          </label>
          <label>
            Charge par jour
            <select className="field boxed" value={value.perDay} onChange={(e) => onChange({ ...value, perDay: e.target.value })}>
              <option value="1">1 j</option>
              <option value="0.75">0,75 j</option>
              <option value="0.5">0,5 j</option>
              <option value="0.25">0,25 j</option>
              <option value="0">0 (effacer)</option>
            </select>
          </label>
        </div>
        {value.from > value.to && <p className="modal-error">La date de fin précède la date de début.</p>}
        <p className="muted small">
          Jours ouvrés uniquement. Les fériés et congés ne reçoivent pas la charge (elle n’est pas reportée) ; les jours non placés
          sont signalés.
        </p>
      </form>
    </Modal>
  )
}

type Phase = ProjectSettings['phases'][number]

/**
 * Bilan staffé / plan par phase d'un rôle, dans l'en-tête du rôle : « ✓ » si tout est
 * staffé, sinon la phase en écart (ou « N phases à compléter », détail au survol et au clic).
 */
function PhaseStatus({
  phases,
  onGo,
}: {
  phases: { phase: Phase; plan: number; staffed: number }[]
  onGo: (ph: Phase) => void
}) {
  if (phases.length === 0) return null
  const gaps = phases.filter((p) => Math.abs(p.staffed - p.plan) > 0.001)
  const line = (p: (typeof phases)[number]) => `${p.phase.name} : ${fmtNum(p.staffed)} / ${fmtNum(p.plan)} j staffés`
  const gapText = (p: (typeof phases)[number]) => `${p.staffed > p.plan ? '+' : '−'}${fmtNum(Math.abs(p.staffed - p.plan))} j`
  if (gaps.length === 0)
    return <StatusPill tone="ok" label="✓" title={`Toutes les phases sont staffées comme au plan\n${phases.map(line).join('\n')}`} />
  if (gaps.length === 1)
    return (
      <StatusPill
        tone="off"
        label={`${gaps[0].phase.name} ${gapText(gaps[0])}`}
        title={`${line(gaps[0])} · cliquer pour afficher la phase`}
        onClick={() => onGo(gaps[0].phase)}
      />
    )
  return (
    <StatusPill
      tone="off"
      label={`${gaps.length} phases à compléter`}
      title={gaps.map(line).join('\n')}
      menu={(close) =>
        gaps.map((p) => (
          <button
            key={p.phase.id}
            type="button"
            role="menuitem"
            className="phase-menu-item"
            onClick={() => {
              close()
              onGo(p.phase)
            }}
          >
            <span>{p.phase.name}</span>
            <span className="muted">
              {fmtNum(p.staffed)} / {fmtNum(p.plan)} j
            </span>
            <span className={`gap-pill ${p.staffed > p.plan ? 'up' : 'dn'}`}>{gapText(p)}</span>
          </button>
        ))
      }
    />
  )
}

/** Jours de la fenêtre regroupés par semaine (lundi). */
function weeksOf(days: IsoDate[]) {
  const out: { monday: IsoDate; days: IsoDate[] }[] = []
  for (const d of days) {
    const m = mondayOf(d)
    const last = out[out.length - 1]
    if (last && last.monday === m) last.days.push(d)
    else out.push({ monday: m, days: [d] })
  }
  return out
}
