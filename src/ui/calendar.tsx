import { useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
/**
 * Éléments communs aux calendriers (Plan de charge, Staffing) : navigation par
 * semaines et en-têtes mois · phase · sprint · semaine · jalon · jour.
 */
import type { ProjectSettings } from '../data'
import { monthsOf, nextStart, prevStart, type Span } from '../domain/calendarNav'
import { addWeeks, fmtShort, isoDow, mondayOf, todayIso, type IsoDate } from '../domain/dates'
import { dayClass, weekNumber, type Grouping } from './calendarUtils'

/**
 * Une couleur par phase, dans l'ordre des phases (puis on recommence), distinctes des
 * autres repères : indigo (aujourd'hui), ardoise (jalon), vert (réalisé vérifié), gris (staffing).
 */
export const PHASE_COLORS = ['#0891b2', '#d97706', '#7c3aed', '#0d9488', '#b45309', '#2563eb']
const phaseColor = (i: number) => PHASE_COLORS[i % PHASE_COLORS.length]
/** Trait de début de phase : la couleur de la phase éclaircie, proche de la teinte de son bandeau, pour rester discret. */
const phaseLine = (i: number) => `color-mix(in srgb, ${phaseColor(i)} 45%, #fff)`

const MONTHS = new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const DOW = ['', 'L', 'M', 'M', 'J', 'V']

/** En-têtes d'un calendrier au jour : mois, phase, sprint, n° de semaine, jalons (dates clés), jour. */
export function CalendarHead({
  days,
  settings,
  holidays,
  today,
  onDayClick,
  onRangeClick,
  nav,
  frontier,
  checkedUntil,
}: {
  days: IsoDate[]
  settings: ProjectSettings
  holidays: Set<IsoDate>
  today: IsoDate
  /** Flèches de navigation au bout des lignes mois, phase, sprint, semaine et jour. */
  nav?: { start: IsoDate; setStart: (d: IsoDate) => void }
  /** Début du staffing (lundi de la semaine en cours) : trait gris, en plus de celui d'aujourd'hui. */
  frontier?: IsoDate
  /** Réalisé vérifié jusqu'à ce jour inclus : trait vert à droite de sa colonne. */
  checkedUntil?: IsoDate | null
  /** Clic sur l'en-tête d'un jour : sélectionne la colonne. */
  onDayClick?: (d: IsoDate, e: MouseEvent) => void
  /** Clic sur un mois, une semaine, un sprint ou une phase : sélectionne ses jours affichés. */
  onRangeClick?: (period: IsoDate[], e: MouseEvent) => void
}) {
  const { phases, sprints, keyDates } = settings
  const phaseStart = new Map(phases.map((p, i) => [p.start_date, { name: p.name, color: phaseLine(i) }]))
  const lines = useDayLines(days, holidays, [
    ...phases.map((p, i) => ({ cls: 'phase', d: p.start_date, color: phaseLine(i) })),
    ...keyDates.map((k) => ({ cls: 'milestone', d: k.date })),
    ...(checkedUntil ? [{ cls: 'checked', d: checkedUntil, after: true }] : []),
    ...(frontier && frontier !== today ? [{ cls: 'frontier', d: frontier }] : []),
    { cls: 'today', d: today },
  ])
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
  // « Aujourd'hui » : grisé quand la semaine en cours est déjà affichée.
  const thisWeek = mondayOf(todayIso())
  const todayShown = days.length > 0 && mondayOf(days[0]) <= thisWeek && thisWeek <= days[days.length - 1]
  const todayButton = nav && (
    <button
      type="button"
      className="btn small cal-today"
      disabled={todayShown}
      title={todayShown ? "La semaine en cours est affichée" : "Revenir à la semaine en cours (flèches du clavier : semaine précédente / suivante)"}
      onClick={(e) => {
        e.stopPropagation()
        nav.setStart(thisWeek)
      }}
    >
      Aujourd'hui
    </button>
  )
  const endCell = (row?: NavRow) => (nav ? <th className="nav-end">{row && arrow(row, 'next')}</th> : null)

  return (
    <thead ref={lines.ref} className={sprints.length ? undefined : 'no-sprint'}>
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
            style={s.value ? ({ '--ph': phaseColor(phases.findIndex((p) => p.id === s.value)) } as CSSProperties) : undefined}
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
        <th className="sticky">
          {todayButton}
          {nav && arrow('day', 'prev')}
        </th>
        {days.map((d) => {
          const kd = keyDates.filter((k) => k.date === d)
          const ph = phaseStart.get(d)
          const cls = [dayClass(d, holidays, today), kd.length ? 'kd' : '', ph ? 'phase-start' : '', d === checkedUntil ? 'checked-end' : '', onDayClick ? 'selectable' : '']
          return (
            <th
              key={d}
              className={cls.filter(Boolean).join(' ')}
              title={[
                fmtShort(d),
                d === today ? "aujourd'hui" : '',
                holidays.has(d) ? 'férié' : '',
                ph ? `début de la phase ${ph.name}` : '',
                d === checkedUntil ? 'réalisé vérifié jusqu’à ce jour' : '',
                ...kd.map((k) => `⚑ ${k.label}`),
              ]
                .filter(Boolean)
                .join(' · ')}
              onClick={onDayClick ? (e) => onDayClick(d, e) : undefined}
            >
              {/* Début de phase : le trait remonte jusqu'au bandeau de la phase. */}
              {ph && <i className="ph-line" style={{ background: ph.color }} />}
              {/* Jalon : le trait remonte jusqu'à son étiquette, accrochée comme un drapeau. */}
              {kd.length > 0 && <i className="kd-line" />}
              {/* Les autres traits remontent jusqu'en haut de la ligne des jours. */}
              {d === checkedUntil && <i className="hd-line checked after" />}
              {frontier && d === frontier && d !== today && <i className="hd-line frontier" />}
              {d === today && <i className="hd-line today" />}
              <span className="dow">{DOW[isoDow(d)]}</span>
              {Number(d.slice(8))}
            </th>
          )
        })}
        {endCell('day')}
      </tr>
      {lines.portal}
    </thead>
  )
}

/** Légende des repères verticaux du calendrier au jour (même couleur que la case du jour et le trait). */
export function MarkLegend({ staffing }: { staffing?: boolean }) {
  const items: [string, string, string][] = [
    ['today', "aujourd'hui", 'Jour courant'],
    ['milestone', 'jalon', 'Date clé du projet (Paramètres)'],
    ['phase', 'début de phase', 'Premier jour d’une phase : une couleur par phase'],
    ...(staffing
      ? ([
          ['checked', 'réalisé vérifié', 'Trait à droite du dernier jour vérifié'],
          ['frontier', 'début du staffing', 'Avant : réalisé ; après : staffing'],
        ] as [string, string, string][])
      : []),
  ]
  return (
    <>
      {items.map(([cls, label, title]) => (
        <span key={cls} title={title}>
          <i className={`mk ${cls}`} /> {label}
        </span>
      ))}
    </>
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

/** Repère vertical : trait à gauche de la colonne du jour `d` (à droite si `after`). */
type DayMark = { cls: string; d: IsoDate; after?: boolean; color?: string }

/**
 * Traits verticaux continus des repères (début de phase, jalon, réalisé vérifié, début du
 * staffing, aujourd'hui — le dernier de la liste passe devant quand deux tombent au même endroit),
 * posés dans le conteneur défilant (.cal-wrap) par-dessus le corps du tableau : ni trous
 * entre les lignes, ni teinte changeante sur les cellules estompées.
 */
function useDayLines(days: IsoDate[], holidays: Set<IsoDate>, marks: DayMark[]) {
  // Clé stable : la mesure ne repart que si les repères changent vraiment.
  const marksKey = JSON.stringify(marks)
  const ref = useRef<HTMLTableSectionElement>(null)
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [pos, setPos] = useState<{ key: string; cls: string; x: number; w?: number; color?: string }[]>([])
  const [box, setBox] = useState({ top: 0, height: 0 })
  useLayoutEffect(() => {
    const thead = ref.current
    const table = thead?.closest('table')
    const wrap = thead?.closest<HTMLElement>('.cal-wrap')
    if (!thead || !table || !wrap) return
    setHost(wrap)
    const marks = JSON.parse(marksKey) as DayMark[]
    const measure = () => {
      // Bordure exacte (clientLeft/clientTop sont arrondis à l'entier).
      const cs = getComputedStyle(wrap)
      const bl = parseFloat(cs.borderLeftWidth) || 0
      const bt = parseFloat(cs.borderTopWidth) || 0
      const w = wrap.getBoundingClientRect()
      const heads = [...thead.querySelectorAll<HTMLElement>('tr.h-day th:not(.sticky):not(.nav-end)')]
      // Positions dans la zone de remplissage du conteneur (bordure exclue).
      const x = (th: HTMLElement) => th.getBoundingClientRect().left - w.left - bl + wrap.scrollLeft
      setPos([
        // Jours fériés : une colonne hachurée d'un seul tenant, sous les traits.
        ...days.flatMap((d, i) =>
          holidays.has(d) && heads[i] ? [{ key: `holiday-${d}`, cls: 'holiday', x: x(heads[i]), w: heads[i].getBoundingClientRect().width }] : [],
        ),
        ...marks.flatMap(({ cls, d, after, color }, i) => {
          const th = heads[days.indexOf(d)]
          if (!th) return []
          return [{ key: `${cls}-${d}-${i}`, cls, color, x: after ? x(th) + th.getBoundingClientRect().width : x(th) - 2 }]
        }),
      ])
      const h = thead.getBoundingClientRect()
      const t = table.getBoundingClientRect()
      setBox({ top: h.bottom - w.top - bt + wrap.scrollTop, height: t.bottom - h.bottom })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(table)
    return () => ro.disconnect()
  }, [days, holidays, marksKey])
  const portal =
    host &&
    createPortal(
      pos.map((p) => <div key={p.key} className={`cal-line ${p.cls}`} style={p.w ? { left: p.x, width: p.w, top: box.top - 2, height: box.height + 2 } : { left: p.x, top: box.top, height: box.height, background: p.color }} />),
      host,
    )
  return { ref, portal }
}
