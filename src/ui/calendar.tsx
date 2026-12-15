import { useEffect, useRef, type MouseEvent } from 'react'
/**
 * Éléments communs aux calendriers (Plan de charge, Staffing) : navigation par
 * semaines et en-têtes mois · phase · sprint · semaine · jalon · jour.
 */
import type { ProjectSettings } from '../data'
import { monthsOf, nextStart, prevStart, type Span } from '../domain/calendarNav'
import { addWeeks, fmtShort, isoDow, mondayOf, todayIso, type IsoDate } from '../domain/dates'
import { dayClass, weekNumber, type Grouping } from './calendarUtils'

const MONTHS = new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const DOW = ['', 'L', 'M', 'M', 'J', 'V']


export function CalendarNav({
  start,
  setStart,
  days,
  arrowKeys = true,
}: {
  start: IsoDate
  setStart: (d: IsoDate) => void
  days: IsoDate[]
  /** Flèches gauche / droite du clavier : semaine précédente / suivante (quand aucune cellule n'est sélectionnée). */
  arrowKeys?: boolean
}) {
  const latest = useRef({ start, setStart })
  latest.current = { start, setStart }
  useEffect(() => {
    if (!arrowKeys) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return
      if (document.querySelector('.modal-backdrop')) return
      e.preventDefault()
      // Appuis rapprochés (touche maintenue) : chacun compte, même avant le rendu suivant.
      const next = addWeeks(latest.current.start, e.key === 'ArrowLeft' ? -1 : 1)
      latest.current.start = next
      latest.current.setStart(next)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [arrowKeys])
  return (
    <div className="form-row" style={{ gap: 4 }}>
      <button type="button" className="btn small" onClick={() => setStart(mondayOf(todayIso()))} title="Flèches du clavier : semaine précédente / suivante">
        Aujourd'hui
      </button>
      <span className="muted">
        {fmtShort(days[0])} → {fmtShort(days[days.length - 1])}
      </span>
    </div>
  )
}

/** En-têtes d'un calendrier au jour : mois, phase, sprint, n° de semaine, jalons (dates clés), jour. */
export function CalendarHead({
  days,
  settings,
  holidays,
  today,
  onDayClick,
  onRangeClick,
  nav,
}: {
  days: IsoDate[]
  settings: ProjectSettings
  holidays: Set<IsoDate>
  today: IsoDate
  /** Flèches de navigation au bout des lignes mois, phase, sprint, semaine et jour. */
  nav?: { start: IsoDate; setStart: (d: IsoDate) => void }
  /** Clic sur l'en-tête d'un jour : sélectionne la colonne. */
  onDayClick?: (d: IsoDate, e: MouseEvent) => void
  /** Clic sur un mois, une semaine, un sprint ou une phase : sélectionne ses jours affichés. */
  onRangeClick?: (period: IsoDate[], e: MouseEvent) => void
}) {
  const { phases, sprints, keyDates } = settings
  const segments = <T,>(key: (d: IsoDate) => T | undefined) => {
    const out: { value: T | undefined; span: number; days: IsoDate[] }[] = []
    for (const d of days) {
      const v = key(d)
      const last = out[out.length - 1]
      if (last && last.value === v) {
        last.span++
        last.days.push(d)
      } else out.push({ value: v, span: 1, days: [d] })
    }
    return out
  }
  const phaseName = (id: string | undefined) => phases.find((p) => p.id === id)?.name
  const pick = (period: IsoDate[], label: string) =>
    onRangeClick
      ? {
          onClick: (e: MouseEvent) => {
            e.stopPropagation()
            onRangeClick(period, e)
          },
          role: 'button' as const,
          'aria-label': `Sélectionner ${label}`,
        }
      : {}
  const sel = onRangeClick ? ' selectable' : ''

  // ── Navigation : ‹ au bord de la colonne des libellés, › après le dernier jour ──
  type NavRow = 'month' | 'sprint' | 'phase' | 'week' | 'day'
  const toSpans = (xs: { start_date: IsoDate; end_date: IsoDate }[]): Span[] => xs.map((x) => ({ start: x.start_date, end: x.end_date }))
  const targets = (row: NavRow): { prev: IsoDate | null; next: IsoDate | null; noun: [string, string] } => {
    if (!nav) return { prev: null, next: null, noun: ['', ''] }
    const weeks = Math.max(1, Math.round(days.length / 5))
    const last = days[days.length - 1]
    if (row === 'day' || row === 'week') return { prev: addWeeks(nav.start, -1), next: addWeeks(nav.start, 1), noun: ['Semaine précédente', 'Semaine suivante'] }
    if (row === 'phase') {
      const spans = toSpans(phases)
      return {
        prev: prevStart(spans, nav.start),
        next: nextStart(spans, nav.start, last, weeks, 21),
        noun: ['Phase précédente', 'Phase suivante (3 semaines au moins)'],
      }
    }
    const spans = row === 'sprint' ? toSpans(sprints) : monthsOf(settings.project.start_date, settings.project.end_date)
    return {
      prev: prevStart(spans, nav.start),
      next: nextStart(spans, nav.start, last, weeks),
      noun: row === 'sprint' ? ['Sprint précédent', 'Sprint suivant'] : ['Mois précédent', 'Mois suivant'],
    }
  }
  const arrow = (row: NavRow, side: 'prev' | 'next') => {
    const t = targets(row)
    const to = t[side]
    const label = t.noun[side === 'prev' ? 0 : 1]
    return (
      <button
        type="button"
        className="cal-nav"
        disabled={!to}
        aria-label={label}
        title={to ? `${label} · semaine du ${fmtShort(to)}` : `${label} : aucun`}
        onClick={(e) => {
          e.stopPropagation()
          if (to) nav?.setStart(to)
        }}
      >
        {side === 'prev' ? '‹' : '›'}
      </button>
    )
  }
  const labelCell = (row?: NavRow) => <th className="sticky">{nav && row && arrow(row, 'prev')}</th>
  const endCell = (row?: NavRow) => (nav ? <th className="nav-end">{row && arrow(row, 'next')}</th> : null)

  return (
    <thead className={sprints.length ? undefined : 'no-sprint'}>
      <tr className="h-month">
        {labelCell('month')}
        {segments((d) => d.slice(0, 7)).map((s, i) => {
          const label = s.value ? MONTHS.format(new Date(`${s.value}-01T00:00:00Z`)) : ''
          return (
            <th key={i} colSpan={s.span} className={sel.trim() || undefined} title={onRangeClick ? `Sélectionner ${label}` : undefined} {...pick(s.days, label)}>
              {s.span >= 3 ? label : ''}
            </th>
          )
        })}
        {endCell('month')}
      </tr>
      <tr className="h-phase">
        {labelCell('phase')}
        {segments((d) => phases.find((p) => p.start_date <= d && d <= p.end_date)?.id).map((s, i) => (
          <th
            key={i}
            colSpan={s.span}
            className={`${s.value ? 'on' : ''}${s.value ? sel : ''}`.trim() || undefined}
            title={s.value ? `${phaseName(s.value)}${onRangeClick ? ' · cliquer pour la sélectionner' : ''}` : undefined}
            {...(s.value ? pick(s.days, `la phase ${phaseName(s.value)}`) : {})}
          >
            {phaseName(s.value) ?? ''}
          </th>
        ))}
        {endCell('phase')}
      </tr>
      {/* Sans sprint dans le projet : ni la ligne ni ses flèches. */}
      {sprints.length > 0 && (
        <tr className="h-sprint">
          {labelCell('sprint')}
          {segments((d) => sprints.find((x) => x.start_date <= d && d <= x.end_date)).map((s, i) => {
            const sp = s.value
            return (
              <th
                key={i}
                colSpan={s.span}
                className={`${sp ? 'on' : ''}${sp ? sel : ''}`.trim() || undefined}
                title={sp ? `Sprint ${sp.number} : ${fmtShort(sp.start_date)} → ${fmtShort(sp.end_date)}${onRangeClick ? ' · cliquer pour le sélectionner' : ''}` : undefined}
                {...(sp ? pick(s.days, `le sprint ${sp.number}`) : {})}
              >
                {sp ? `Sprint ${sp.number}` : ''}
              </th>
            )
          })}
          {endCell('sprint')}
        </tr>
      )}
      <tr className="h-week">
        {labelCell('week')}
        {segments((d) => mondayOf(d)).map((s, i) => {
          const week = s.value ? `S${weekNumber(s.value)}` : ''
          return (
            <th key={i} colSpan={s.span} className={`on${sel}`} title={s.value ? `Semaine du ${fmtShort(s.value)}${onRangeClick ? ' · cliquer pour la sélectionner' : ''}` : undefined} {...pick(s.days, `la semaine ${week}`)}>
              {week}
            </th>
          )
        })}
        {endCell('week')}
      </tr>
      <tr className="h-kd">
        {labelCell()}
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
        {endCell()}
      </tr>
      <tr className="h-day">
        {labelCell('day')}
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
        {endCell('day')}
      </tr>
    </thead>
  )
}

/** Sélecteur de regroupement des lignes : par rôle ou par prestation. */
export function GroupingToggle({ value, onChange }: { value: Grouping; onChange: (g: Grouping) => void }) {
  return (
    <div className="seg" role="tablist" aria-label="Regrouper les lignes">
      <button type="button" className={value === 'role' ? 'active' : ''} onClick={() => onChange('role')} title="Un groupe par rôle ; la prestation s'affiche au survol">
        Par rôle
      </button>
      <button type="button" className={value === 'prestation' ? 'active' : ''} onClick={() => onChange('prestation')} title="Un groupe par prestation ; une ligne par personne, précédée de son rôle">
        Par prestation
      </button>
    </div>
  )
}
