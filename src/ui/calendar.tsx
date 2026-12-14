import { useEffect, useRef, type MouseEvent } from 'react'
/**
 * Éléments communs aux calendriers (Plan de charge, Staffing) : navigation par
 * semaines et en-têtes mois · phase · sprint · semaine · jour.
 */
import type { ProjectSettings } from '../data'
import { addWeeks, fmtShort, isoDow, mondayOf, todayIso, type IsoDate } from '../domain/dates'
import { dayClass, weekNumber, type Grouping } from './calendarUtils'

const MONTHS = new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const DOW = ['', 'L', 'M', 'M', 'J', 'V']


export function CalendarNav({
  start,
  setStart,
  days,
  phases,
  arrowKeys = true,
}: {
  start: IsoDate
  setStart: (d: IsoDate) => void
  days: IsoDate[]
  phases: ProjectSettings['phases']
  /** Flèches gauche / droite du clavier : semaine précédente / suivante (quand aucune cellule n'est sélectionnée). */
  arrowKeys?: boolean
}) {
  // Une fenêtre = les semaines visibles (leur nombre suit la largeur disponible).
  const weeks = Math.max(1, Math.round(days.length / 5))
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
      <button type="button" className="btn small" onClick={() => setStart(addWeeks(start, -weeks))} title="Période précédente">
        «
      </button>
      <button type="button" className="btn small" onClick={() => setStart(addWeeks(start, -1))} title="Semaine précédente (flèche gauche)">
        ‹
      </button>
      <button type="button" className="btn small" onClick={() => setStart(mondayOf(todayIso()))}>
        Aujourd'hui
      </button>
      <button type="button" className="btn small" onClick={() => setStart(addWeeks(start, 1))} title="Semaine suivante (flèche droite)">
        ›
      </button>
      <button type="button" className="btn small" onClick={() => setStart(addWeeks(start, weeks))} title="Période suivante">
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

/** En-têtes d'un calendrier au jour : mois, semaine · sprint, phase, dates clés, jour. */
export function CalendarHead({
  days,
  settings,
  holidays,
  today,
  onDayClick,
  onRangeClick,
}: {
  days: IsoDate[]
  settings: ProjectSettings
  holidays: Set<IsoDate>
  today: IsoDate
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
  return (
    <thead>
      <tr className="h-month">
        <th className="sticky" />
        {segments((d) => d.slice(0, 7)).map((s, i) => {
          const label = s.value ? MONTHS.format(new Date(`${s.value}-01T00:00:00Z`)) : ''
          return (
            <th key={i} colSpan={s.span} className={sel.trim() || undefined} title={onRangeClick ? `Sélectionner ${label}` : undefined} {...pick(s.days, label)}>
              {s.span >= 3 ? label : ''}
            </th>
          )
        })}
      </tr>
      <tr className="h-week">
        <th className="sticky" />
        {segments((d) => mondayOf(d)).map((s, i) => {
          const sp = s.value ? sprints.find((x) => x.start_date <= s.value! && s.value! <= x.end_date) : undefined
          const week = s.value ? `S${weekNumber(s.value)}` : ''
          return (
            <th key={i} colSpan={s.span} className={`on${sel}`} title={s.value ? `Semaine du ${fmtShort(s.value)}${onRangeClick ? ' · cliquer pour la sélectionner' : ''}` : undefined} {...pick(s.days, `la semaine ${week}`)}>
              {week}
              {sp && (
                <>
                  {' · '}
                  <span
                    className={`sprint-link${sel}`}
                    title={onRangeClick ? `Sprint ${sp.number} : ${fmtShort(sp.start_date)} → ${fmtShort(sp.end_date)} · cliquer pour le sélectionner` : undefined}
                    {...pick(
                      days.filter((d) => sp.start_date <= d && d <= sp.end_date),
                      `le sprint ${sp.number}`,
                    )}
                  >
                    Sprint {sp.number}
                  </span>
                </>
              )}
            </th>
          )
        })}
      </tr>
      <tr className="h-phase">
        <th className="sticky" />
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
