import { Fragment, useMemo, useState } from 'react'
import {
  resetPhaseRole,
  setGenericAbsence,
  setPlannedCell,
  spreadPending,
  spreadPhaseRole,
  STRATEGIES,
  type GenericResource,
  type PlanCalendarData,
  type PlanVersion,
  type PrestationInfo,
  type ProjectSettings,
} from '../data'
import { spreadAbsence } from '../domain/allocation'
import { addDays, addWeeks, fmtShort, isoDow, mondayOf, todayIso, type IsoDate } from '../domain/dates'
import { workingDays } from '../domain/holidays'
import type { VersionContent } from '../domain/planTable'
import { act, confirmAction, parseNum, showToast } from '../ui/actions'
import { Field } from '../ui/components'

const WEEKS = 7
const fmtNum = (n: number) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(n)
const MONTHS = new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const DOW = ['', 'L', 'M', 'M', 'J', 'V']

/** ISO 8601 : numéro de semaine. */
function weekNumber(d: IsoDate): number {
  const t = new Date(`${addDays(mondayOf(d), 3)}T00:00:00Z`)
  const jan4 = new Date(Date.UTC(t.getUTCFullYear(), 0, 4))
  return 1 + Math.round((t.getTime() - jan4.getTime()) / 86_400_000 / 7 - ((jan4.getUTCDay() + 6) % 7) / 7 + 3 / 7)
}

type Props = {
  settings: ProjectSettings
  version: PlanVersion
  prestations: PrestationInfo[]
  content: VersionContent
  cal: PlanCalendarData
  holidays: Set<IsoDate>
}

/** Plan de charge — vue Calendrier : ressources génériques par rôle, jour par jour (SPEC §4.2, §5). */
export function PlanCalendar({ settings, version, prestations, content, cal, holidays }: Props) {
  const editable = version.status === 'draft'
  const { project, phases, sprints, keyDates } = settings
  const today = todayIso()
  const [start, setStart] = useState<IsoDate>(() =>
    mondayOf(today >= project.start_date && today <= project.end_date ? today : project.start_date),
  )
  const [filter, setFilter] = useState<string>('')
  const [lastImputation, setLastImputation] = useState<Map<string, string>>(new Map())
  const [editing, setEditing] = useState<string | null>(null)

  const days = useMemo(() => {
    const out: IsoDate[] = []
    for (let d = start; out.length < WEEKS * 5; d = addDays(d, 1)) if (isoDow(d) <= 5) out.push(d)
    return out
  }, [start])

  const prestaById = useMemo(() => new Map(prestations.map((p) => [p.id, p])), [prestations])
  const phaseById = useMemo(() => new Map(phases.map((p) => [p.id, p])), [phases])
  const resById = useMemo(() => new Map(cal.resources.map((r) => [r.id, r])), [cal.resources])

  // Charge par cellule : ressource|date → prestation → jours.
  const cells = useMemo(() => {
    const m = new Map<string, Map<string, number>>()
    for (const l of cal.loads) {
      if (filter && l.prestation_id !== filter) continue
      const k = `${l.generic_resource_id}|${l.date}`
      const c = m.get(k) ?? new Map<string, number>()
      c.set(l.prestation_id, l.days)
      m.set(k, c)
    }
    return m
  }, [cal.loads, filter])

  // Planifié par (phase, rôle), toutes dates, et lignes par (phase, rôle).
  const pairs = useMemo(() => {
    const planned = new Map<string, number>()
    for (const l of cal.loads) {
      const p = prestaById.get(l.prestation_id)
      const r = resById.get(l.generic_resource_id)
      if (!p || !r) continue
      const k = `${p.phase_id}|${r.role_id}`
      planned.set(k, (planned.get(k) ?? 0) + l.days)
    }
    const lines = new Map<string, number>()
    for (const [key, d] of content.lines) {
      const [pid, rid] = key.split('|')
      const p = prestaById.get(pid)
      if (!p || !content.budgets.has(pid)) continue
      const k = `${p.phase_id}|${rid}`
      lines.set(k, (lines.get(k) ?? 0) + d)
    }
    return { planned, lines }
  }, [cal.loads, content, prestaById, resById])

  // Absences des ressources génériques (réparties sur la période du projet).
  const absences = useMemo(() => {
    const period = workingDays(project.start_date, project.end_date, holidays)
    return new Map(cal.resources.map((r) => [r.id, spreadAbsence(r.absence_days, period)]))
  }, [cal.resources, project, holidays])

  const status = (phaseId: string, roleId: string) =>
    cal.allocations.find((a) => a.phase_id === phaseId && a.role_id === roleId)

  const pendingCount = [...pairs.lines.keys()].filter((k) => {
    const [ph, r] = k.split('|')
    const s = status(ph, r)?.status
    return !s || s === 'stale'
  }).length

  const visibleResources = (roleId: string) =>
    cal.resources.filter(
      (r) => r.role_id === roleId && cal.loads.some((l) => l.generic_resource_id === r.id && (!filter || l.prestation_id === filter)),
    )

  const roles = settings.roles.filter(
    (r) => [...pairs.lines.keys()].some((k) => k.endsWith(`|${r.role.id}`)) || visibleResources(r.role.id).length > 0,
  )

  const commit = async (res: GenericResource, date: IsoDate, raw: string) => {
    setEditing(null)
    const v = raw.trim() === '' ? 0 : parseNum(raw)
    if (!Number.isFinite(v) || v < 0 || v > 1 || v * 4 !== Math.trunc(v * 4)) {
      showToast('Charge au pas de 0,25 j, entre 0 et 1.', 'error')
      return
    }
    try {
      const msg = await setPlannedCell(version.id, res.id, date, v, filter || null)
      if (msg) {
        setLastImputation(new Map(lastImputation).set(`${res.id}|${date}`, msg))
        showToast(`${res.label}, ${fmtShort(date)} : ${msg}`)
      }
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), 'error')
    }
  }

  const spreadAll = async () => {
    const p = spreadPending(version.id)
    if (await act(p)) {
      const r = await p
      showToast(
        r.errors.length ? `${r.done} couple(s) répartis ; ${r.errors.join(' ')}` : `${r.done} couple(s) phase × rôle répartis.`,
        r.errors.length ? 'error' : 'info',
      )
    }
  }

  // ── En-têtes ──
  const segments = <T,>(key: (d: IsoDate) => T | undefined) => {
    const out: { value: T | undefined; span: number }[] = []
    for (const d of days) {
      const v = key(d)
      const last = out[out.length - 1]
      if (last && last.value === v) last.span++
      else out.push({ value: v, span: 1 })
    }
    return out
  }
  const monthSegs = segments((d) => d.slice(0, 7))
  const phaseSegs = segments((d) => phases.find((p) => p.start_date <= d && d <= p.end_date)?.id)
  const sprintSegs = segments((d) => sprints.find((s) => s.start_date <= d && d <= s.end_date)?.number)
  const weekSegs = segments((d) => mondayOf(d))
  const keyDateOn = (d: IsoDate) => keyDates.filter((k) => k.date === d)
  const dayClass = (d: IsoDate) =>
    [holidays.has(d) ? 'holiday' : '', d === today ? 'today' : '', d < today ? 'past' : '', isoDow(d) === 1 ? 'week-start' : '']
      .filter(Boolean)
      .join(' ')

  const label = filter ? prestaById.get(filter)?.label : undefined

  return (
    <div className="stack">
      <div className="cal-toolbar">
        <div className="form-row" style={{ gap: 4 }}>
          <button type="button" className="btn small" onClick={() => setStart(addWeeks(start, -WEEKS))} title="Période précédente">
            «
          </button>
          <button type="button" className="btn small" onClick={() => setStart(addWeeks(start, -1))} title="Semaine précédente">
            ‹
          </button>
          <button type="button" className="btn small" onClick={() => setStart(mondayOf(today))}>
            Aujourd'hui
          </button>
          <button type="button" className="btn small" onClick={() => setStart(addWeeks(start, 1))} title="Semaine suivante">
            ›
          </button>
          <button type="button" className="btn small" onClick={() => setStart(addWeeks(start, WEEKS))} title="Période suivante">
            »
          </button>
          <select
            className="field boxed"
            style={{ width: 200 }}
            value=""
            aria-label="Aller à une phase"
            onChange={(e) => {
              const p = phaseById.get(e.target.value)
              if (p) setStart(mondayOf(p.start_date))
            }}
          >
            <option value="">Aller à une phase…</option>
            {phases.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({fmtShort(p.start_date)})
              </option>
            ))}
          </select>
          <span className="muted">
            {fmtShort(days[0])} → {fmtShort(days[days.length - 1])}
          </span>
        </div>
        <div className="form-row" style={{ gap: 6 }}>
          <label className="inline">
            Prestation
            <select className="field boxed" style={{ width: 240 }} value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="">Toutes</option>
              {phases.map((ph) => (
                <optgroup key={ph.id} label={ph.name}>
                  {prestations
                    .filter((p) => p.phase_id === ph.id && content.budgets.has(p.id))
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          </label>
          {editable && (
            <button type="button" className="btn primary small" disabled={pendingCount === 0} onClick={spreadAll}>
              Répartir ce qui est à faire{pendingCount ? ` (${pendingCount})` : ''}
            </button>
          )}
        </div>
      </div>
      {filter && (
        <div className="notice ok">
          Filtre « {label} » : les cellules ne montrent que la part de cette prestation, et toute retouche lui est imputée.
        </div>
      )}

      <div className="card cal-wrap">
        <table className="cal">
          <thead>
            <tr className="h-month">
              <th className="sticky" />
              {monthSegs.map((s, i) => (
                <th key={i} colSpan={s.span}>
                  {s.span >= 3 ? MONTHS.format(new Date(`${s.value}-01T00:00:00Z`)) : ''}
                </th>
              ))}
            </tr>
            <tr className="h-phase">
              <th className="sticky">Phase</th>
              {phaseSegs.map((s, i) => (
                <th key={i} colSpan={s.span} className={s.value ? 'on' : ''} title={s.value ? phaseById.get(s.value)?.name : undefined}>
                  {s.value ? phaseById.get(s.value)?.name : ''}
                </th>
              ))}
            </tr>
            <tr className="h-sprint">
              <th className="sticky">Sprint</th>
              {sprintSegs.map((s, i) => (
                <th key={i} colSpan={s.span} className={s.value ? 'on' : ''}>
                  {s.value ? `S${s.value}` : ''}
                </th>
              ))}
            </tr>
            <tr className="h-week">
              <th className="sticky">Semaine</th>
              {weekSegs.map((s, i) => (
                <th key={i} colSpan={s.span}>
                  {s.value ? `S${weekNumber(s.value)}` : ''}
                </th>
              ))}
            </tr>
            <tr className="h-day">
              <th className="sticky" />
              {days.map((d) => {
                const kd = keyDateOn(d)
                return (
                  <th
                    key={d}
                    className={dayClass(d)}
                    title={[fmtShort(d), holidays.has(d) ? 'férié' : '', ...kd.map((k) => `⚑ ${k.label}`)].filter(Boolean).join(' · ')}
                  >
                    <span className="dow">{DOW[isoDow(d)]}</span>
                    {Number(d.slice(8))}
                    {kd.length > 0 && <span className="flag">⚑</span>}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {roles.map(({ role, strategy }) => {
              const resources = visibleResources(role.id)
              const rolePhases = phases.filter((ph) => pairs.lines.has(`${ph.id}|${role.id}`))
              return (
                <Fragment key={role.id}>
                  <tr className="role-row">
                    <th className="sticky">
                      <strong>{role.code}</strong> <span className="muted">{role.label}</span>
                      <span className="strategy" title={STRATEGIES.find((s) => s.value === strategy)?.hint}>
                        {STRATEGIES.find((s) => s.value === strategy)?.label}
                      </span>
                    </th>
                    {days.map((d) => {
                      let t = 0
                      for (const r of resources) for (const v of cells.get(`${r.id}|${d}`)?.values() ?? []) t += v
                      return (
                        <td key={d} className={`role-total ${dayClass(d)}`}>
                          {t ? fmtNum(t) : ''}
                        </td>
                      )
                    })}
                  </tr>
                  <tr className="pair-row">
                    <td colSpan={days.length + 1}>
                      <div className="pairs">
                        {rolePhases.map((ph) => {
                          const k = `${ph.id}|${role.id}`
                          const st = status(ph.id, role.id)?.status
                          const line = pairs.lines.get(k) ?? 0
                          const planned = pairs.planned.get(k) ?? 0
                          const off = Math.abs(planned - line) > 0.001
                          const chip =
                            st === 'auto'
                              ? { cls: 'ok', txt: 'réparti' }
                              : st === 'manual'
                                ? { cls: 'accent', txt: 'retouché à la main' }
                                : st === 'stale'
                                  ? { cls: 'warn', txt: 'à refaire' }
                                  : { cls: 'warn', txt: 'à répartir' }
                          return (
                            <span key={ph.id} className="pair">
                              <button type="button" className="link" onClick={() => setStart(mondayOf(ph.start_date))}>
                                {ph.name}
                              </button>
                              <span className={off ? 'off' : ''} title={`Planifié ${fmtNum(planned)} j / lignes de charge ${fmtNum(line)} j`}>
                                {fmtNum(planned)} / {fmtNum(line)} j
                              </span>
                              <span className={`chip ${chip.cls}`}>{chip.txt}</span>
                              {editable && (
                                <>
                                  <button
                                    type="button"
                                    className="btn ghost small"
                                    onClick={() => {
                                      if (
                                        st &&
                                        planned > 0 &&
                                        !confirmAction(
                                          `Répartir ${role.code} sur ${ph.name} ? Les charges planifiées de ce couple (retouches comprises) seront remplacées.`,
                                        )
                                      )
                                        return
                                      void act(spreadPhaseRole(version.id, ph.id, role.id).then(() => undefined), `${role.code} · ${ph.name} réparti.`)
                                    }}
                                  >
                                    Répartir
                                  </button>
                                  <button
                                    type="button"
                                    className="btn ghost small"
                                    disabled={planned === 0}
                                    onClick={() =>
                                      confirmAction(`Effacer la charge planifiée de ${role.code} sur ${ph.name} pour la saisir à la main ?`) &&
                                      act(resetPhaseRole(version.id, ph.id, role.id))
                                    }
                                  >
                                    Réinitialiser
                                  </button>
                                </>
                              )}
                            </span>
                          )
                        })}
                      </div>
                    </td>
                  </tr>
                  {resources.map((res) => (
                    <tr key={res.id} className="res-row">
                      <th className="sticky">
                        <span className="res-label">{res.label}</span>
                        {editable ? (
                          <span className="absence" title="Jours d'absence de la ressource générique, répartis sur la période du projet">
                            abs.
                            <Field
                              value={res.absence_days ? fmtNum(res.absence_days) : ''}
                              placeholder="0"
                              width={42}
                              className="num"
                              ariaLabel={`Absences ${res.label}`}
                              validate={(v) =>
                                v.trim() === '' || (parseNum(v) >= 0 && parseNum(v) * 4 === Math.trunc(parseNum(v) * 4))
                                  ? null
                                  : 'Jours au pas de 0,25 j.'
                              }
                              onCommit={(v) => act(setGenericAbsence(res.id, v.trim() ? parseNum(v) : 0))}
                            />
                            j
                          </span>
                        ) : (
                          res.absence_days > 0 && <span className="muted"> · abs. {fmtNum(res.absence_days)} j</span>
                        )}
                      </th>
                      {days.map((d) => {
                        const k = `${res.id}|${d}`
                        const parts = cells.get(k)
                        let v = 0
                        for (const x of parts?.values() ?? []) v += x
                        const absent = absences.get(res.id)?.get(d)
                        const tip = [
                          `${res.label} · ${fmtShort(d)}`,
                          ...[...(parts ?? [])].map(([pid, x]) => `${prestaById.get(pid)?.label ?? '?'} : ${fmtNum(x)} j`),
                          absent ? `Absence : ${fmtNum(absent)} j` : '',
                          lastImputation.get(k) ? `Dernière retouche : ${lastImputation.get(k)}` : '',
                        ]
                          .filter(Boolean)
                          .join('\n')
                        const blocked = holidays.has(d)
                        const cls = [
                          'cell',
                          dayClass(d),
                          v >= 1 ? 'full' : v > 0 ? `part q${Math.round(v * 4)}` : 'empty',
                          absent ? 'absent' : '',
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
                                defaultValue={v ? fmtNum(v) : ''}
                                aria-label={`${res.label} ${fmtShort(d)}`}
                                onBlur={(e) => commit(res, d, e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                                  if (e.key === 'Escape') setEditing(null)
                                }}
                                onFocus={(e) => e.target.select()}
                              />
                            </td>
                          )
                        }
                        return (
                          <td
                            key={d}
                            className={cls}
                            title={tip}
                            onClick={() => editable && !blocked && setEditing(k)}
                          >
                            {v > 0 ? fmtNum(v) : blocked ? '' : <span className="dot">·</span>}
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                  {resources.length === 0 && (
                    <tr className="res-row">
                      <th className="sticky muted">Aucune ressource générique</th>
                      <td colSpan={days.length} className="muted">
                        {editable ? '« Répartir » crée les ressources génériques du rôle.' : ''}
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="legend">
        <span>
          <i className="sw full" /> 1 j
        </span>
        <span>
          <i className="sw part q2" /> partiel
        </span>
        <span>
          <i className="sw holiday" /> férié
        </span>
        <span>
          <i className="sw absent" /> absence
        </span>
        <span className="muted">
          {editable
            ? 'Cliquer une cellule pour saisir (0,25 → 1) ; Entrée valide, Échap annule. Sans filtre, une retouche est imputée à la prestation qui en manque le plus.'
            : 'Version enregistrée : lecture seule.'}
        </span>
      </div>
    </div>
  )
}

