import type { MouseEvent } from 'react'
/**
 * Éléments communs aux calendriers (Plan de charge, Staffing) : navigation par
 * semaines et en-têtes mois · phase · sprint · semaine · jour.
 */
import type { ProjectSettings } from '../data'
import { addWeeks, fmtShort, isoDow, mondayOf, todayIso, type IsoDate } from '../domain/dates'
import { dayClass, WEEKS, weekNumber } from './calendarUtils'

const MONTHS = new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const DOW = ['', 'L', 'M', 'M', 'J', 'V']


export function CalendarNav({
  start,
  setStart,
  days,
  phases,
}: {
  start: IsoDate
  setStart: (d: IsoDate) => void
  days: IsoDate[]
  phases: ProjectSettings['phases']
}) {
  return (
    <div className="form-row" style={{ gap: 4 }}>
      <button type="button" className="btn small" onClick={() => setStart(addWeeks(start, -WEEKS))} title="Période précédente">
        «
      </button>
      <button type="button" className="btn small" onClick={() => setStart(addWeeks(start, -1))} title="Semaine précédente">
        ‹
      </button>
      <button type="button" className="btn small" onClick={() => setStart(mondayOf(todayIso()))}>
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
          const p = phases.find((x) => x.id === e.target.value)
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
  )
}

/** En-têtes d'un calendrier au jour : mois, phase, sprint, semaine, jour (avec dates clés). */
export function CalendarHead({
  days,
  settings,
  holidays,
  today,
  onDayClick,
}: {
  days: IsoDate[]
  settings: ProjectSettings
  holidays: Set<IsoDate>
  today: IsoDate
  /** Clic sur l'en-tête d'un jour : sélectionne la colonne. */
  onDayClick?: (d: IsoDate, e: MouseEvent) => void
}) {
  const { phases, sprints, keyDates } = settings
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
  const phaseName = (id: string | undefined) => phases.find((p) => p.id === id)?.name
  return (
    <thead>
      <tr className="h-month">
        <th className="sticky" />
        {segments((d) => d.slice(0, 7)).map((s, i) => (
          <th key={i} colSpan={s.span}>
            {s.span >= 3 ? MONTHS.format(new Date(`${s.value}-01T00:00:00Z`)) : ''}
          </th>
        ))}
      </tr>
      <tr className="h-week">
        <th className="sticky" />
        {segments((d) => mondayOf(d)).map((s, i) => {
          const sprint = s.value ? sprints.find((sp) => sp.start_date <= s.value! && s.value! <= sp.end_date)?.number : undefined
          return (
            <th key={i} colSpan={s.span} className="on" title={s.value ? `Semaine du ${fmtShort(s.value)}` : undefined}>
              {s.value ? `S${weekNumber(s.value)}${sprint ? ` · Sprint ${sprint}` : ''}` : ''}
            </th>
          )
        })}
      </tr>
      <tr className="h-phase">
        <th className="sticky" />
        {segments((d) => phases.find((p) => p.start_date <= d && d <= p.end_date)?.id).map((s, i) => (
          <th key={i} colSpan={s.span} className={s.value ? 'on' : ''} title={phaseName(s.value)}>
            {phaseName(s.value) ?? ''}
          </th>
        ))}
      </tr>
      <tr className="h-kd">
        <th className="sticky" />
        {days.map((d) => {
          const kd = keyDates.filter((k) => k.date === d)
          return (
            <th key={d} className={kd.length ? 'has-kf' : undefined} title={kd.map((k) => `⚑ ${k.label} · ${fmtShort(d)}`).join('\n') || undefined}>
              {kd.length > 0 && (
                <span className={`kf${days.indexOf(d) > days.length - 6 ? ' end' : ''}`}>
                  <i />
                  {kd.map((k) => k.label).join(' · ')}
                </span>
              )}
            </th>
          )
        })}
      </tr>
      <tr className="h-day">
        <th className="sticky" />
        {days.map((d) => {
          const kd = keyDates.filter((k) => k.date === d)
          return (
            <th
              key={d}
              className={`${dayClass(d, holidays, today)}${kd.length ? ' kd' : ''}${onDayClick ? ' selectable' : ''}`}
              title={[fmtShort(d), holidays.has(d) ? 'férié' : '', ...kd.map((k) => `⚑ ${k.label}`)].filter(Boolean).join(' · ')}
              onClick={onDayClick ? (e) => onDayClick(d, e) : undefined}
            >
              <span className="dow">{DOW[isoDow(d)]}</span>
              {Number(d.slice(8))}
            </th>
          )
        })}
      </tr>
    </thead>
  )
}
