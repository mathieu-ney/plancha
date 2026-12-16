import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { getPersonElsewhere, type Member, type PrestationInfo } from '../data'
import { fmtShort, type IsoDate } from '../domain/dates'
import { parseNum, showToast } from '../ui/actions'
import { fmtNum } from '../ui/calendarUtils'
import { useQuery } from '../ui/hooks'

/** Personne (vue par rôle ou par prestation) ou ressource générique (vue par rôle). */
export type DetailTarget = { kind: 'person'; member: Member } | { kind: 'generic'; id: string; label: string; roleId: string }

type Props = {
  target: DetailTarget
  projectId: string
  projectName: string
  roleLabel: (roleId: string) => string
  /** Colonnes de la grille : jours (échelle Jour) ou périodes agrégées. */
  days: IsoDate[]
  periods: { key: string; label: string }[] | null
  keyOf: (d: IsoDate) => string
  /** Jours ouvrés de chaque colonne agrégée (évite de refiltrer tous les jours du projet). */
  bucketDays?: Map<string, IsoDate[]>
  projectDays: IsoDate[]
  projectRange: { from: IsoDate; to: IsoDate }
  phases: { id: string; start_date: IsoDate; end_date: IsoDate }[]
  /** Prestations de la version de référence, dans l'ordre des phases. */
  prestations: PrestationInfo[]
  /** Prestations où le rôle a une ligne de charge (référence). */
  roleHasLine: (roleId: string, prestationId: string) => boolean
  partsOf: (personId: string, d: IsoDate) => Map<string, number> | undefined
  remainingOf: (genericId: string, d: IsoDate) => Map<string, number> | undefined
  timeOffOf: (personId: string, d: IsoDate) => number
  dayClass: (d: IsoDate) => string
  holidays: Set<IsoDate>
  isPast: (d: IsoDate) => boolean
  /** Une version de référence existe (sinon pas de saisie de staffing). */
  canEdit: boolean
  onCommit: (personId: string, d: IsoDate, prestationId: string, days: number) => Promise<boolean>
  onAssign?: () => void
  onClose: () => void
  /** Conteneur de la grille : le volet s'aligne sur ses colonnes. */
  wrapRef: RefObject<HTMLDivElement | null>
}

type Row = {
  key: string
  label: ReactNode
  title?: string
  kind: 'group' | 'line' | 'total'
  value: (d: IsoDate) => number
  /** Prestation du projet ouvert : saisie possible à l'échelle Jour. */
  editPresta?: string
}

const HEIGHT = '36vh'

/**
 * Volet inférieur du Staffing : répartition d'une personne par projet puis par
 * prestation (saisie sur le projet ouvert, à l'échelle Jour), ou d'une
 * ressource générique par prestation (lecture seule). Colonnes alignées sur la grille.
 */
export function StaffingDetail(p: Props) {
  const { target, days, periods } = p
  const isDay = periods === null
  const cols = isDay ? days : periods.map((x) => x.key)
  const range = isDay ? { from: days[0], to: days[days.length - 1] } : p.projectRange
  const personId = target.kind === 'person' ? target.member.person.id : ''
  const { data: elsewhere } = useQuery(
    () => (personId ? getPersonElsewhere(personId, p.projectId, range.from, range.to) : Promise.resolve([])),
    [personId, p.projectId, range.from, range.to],
  )
  const [editing, setEditing] = useState<string | null>(null)

  // ── Alignement sur la grille et place réservée en bas d'écran ──
  const panelRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<{ left: number; width: number; cols: number[] } | null>(null)
  useLayoutEffect(() => {
    const wrap = p.wrapRef.current
    if (!wrap) return
    const measure = () => {
      const r = wrap.getBoundingClientRect()
      // Largeur de chaque colonne de la grille (dernière ligne d'en-tête), première colonne comprise.
      const ths = [...wrap.querySelectorAll<HTMLElement>('thead tr:last-child th')]
      const widths = ths.map((th) => th.getBoundingClientRect().width)
      setBox((b) =>
        b && b.left === r.left && b.width === r.width && b.cols.join() === widths.join()
          ? b
          : { left: r.left, width: r.width, cols: widths },
      )
    }
    const sync = () => {
      if (scrollRef.current) scrollRef.current.scrollLeft = wrap.scrollLeft
    }
    measure()
    sync()
    const ro = new ResizeObserver(measure)
    ro.observe(wrap)
    const table = wrap.querySelector('table')
    if (table) ro.observe(table)
    window.addEventListener('resize', measure)
    wrap.addEventListener('scroll', sync)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', measure)
      wrap.removeEventListener('scroll', sync)
    }
  }, [p.wrapRef, isDay, cols.length])
  /** Largeur imposée à la colonne i (0 : libellés), pour tomber sous la grille. */
  const widthOf = (i: number) => {
    const w = box && box.cols.length >= cols.length + 1 ? box.cols[i] : undefined
    return w ? { minWidth: w, maxWidth: w, width: w, boxSizing: 'border-box' as const } : undefined
  }
  useEffect(() => {
    const root = document.documentElement
    root.style.setProperty('--detail-h', HEIGHT)
    return () => {
      root.style.removeProperty('--detail-h')
    }
  }, [])
  // La ligne de la personne reste visible au-dessus du volet.
  const rowId = target.kind === 'person' ? `p:${personId}` : `g:${target.id}`
  useEffect(() => {
    const row = p.wrapRef.current?.querySelector(`[data-row^="${rowId}"]`)
    row?.scrollIntoView({ block: 'nearest' })
  }, [rowId, p.wrapRef])

  // ── Lignes ──
  const columnDays = isDay ? days : p.projectDays
  const sumCol = (col: string, value: (d: IsoDate) => number) =>
    isDay ? value(col) : (p.bucketDays?.get(col) ?? p.projectDays.filter((d) => p.keyOf(d) === col)).reduce((s, d) => s + value(d), 0)
  const total = (value: (d: IsoDate) => number) => columnDays.reduce((s, d) => s + value(d), 0)
  const label = (text: string, value: (d: IsoDate) => number, unit = 'j') => {
    const t = total(value)
    return (
      <>
        <span className="detail-name">{text}</span>
        <span className="muted"> {t ? `${fmtNum(t)} ${unit}` : '—'}</span>
      </>
    )
  }
  const overlaps = (prestationId: string) => {
    const ph = p.phases.find((x) => x.id === p.prestations.find((pr) => pr.id === prestationId)?.phase_id)
    return !!ph && ph.start_date <= range.to && ph.end_date >= range.from
  }

  const rows: Row[] = []
  let heading: ReactNode
  if (target.kind === 'person') {
    const m = target.member
    const here = (d: IsoDate, presta: string) => p.partsOf(personId, d)?.get(presta) ?? 0
    const hereAll = (d: IsoDate) => [...(p.partsOf(personId, d)?.values() ?? [])].reduce((a, b) => a + b, 0)
    // Prestations chargées sur la période, et celles du rôle dont la phase la recoupe (pour y saisir).
    const shown = p.prestations.filter(
      (pr) => columnDays.some((d) => here(d, pr.id) > 0) || (p.roleHasLine(m.role_id, pr.id) && overlaps(pr.id)),
    )
    rows.push({ key: 'here', kind: 'group', label: label(`${p.projectName} (ce projet)`, hereAll), value: hereAll })
    for (const pr of shown) {
      const v = (d: IsoDate) => here(d, pr.id)
      rows.push({ key: `here:${pr.id}`, kind: 'line', label: label(pr.label, v), title: pr.label, value: v, editPresta: pr.id })
    }
    // Autres projets : un groupe par projet, une ligne par prestation (lecture seule).
    const byProject = new Map<string, { name: string; prestas: Map<string, { label: string; days: Map<IsoDate, number> }> }>()
    for (const e of elsewhere ?? []) {
      const pj = byProject.get(e.project_id) ?? { name: e.project_name, prestas: new Map() }
      const pr = pj.prestas.get(e.prestation_id) ?? { label: e.prestation_label, days: new Map() }
      pr.days.set(e.date, (pr.days.get(e.date) ?? 0) + e.days)
      pj.prestas.set(e.prestation_id, pr)
      byProject.set(e.project_id, pj)
    }
    const elsewhereAll = (d: IsoDate) =>
      [...byProject.values()].reduce((s, pj) => s + [...pj.prestas.values()].reduce((t, pr) => t + (pr.days.get(d) ?? 0), 0), 0)
    for (const [id, pj] of byProject) {
      const all = (d: IsoDate) => [...pj.prestas.values()].reduce((t, pr) => t + (pr.days.get(d) ?? 0), 0)
      rows.push({ key: id, kind: 'group', label: label(pj.name, all), title: `${pj.name} : lecture seule, se modifie dans son staffing`, value: all })
      for (const [pid, pr] of pj.prestas) {
        const v = (d: IsoDate) => pr.days.get(d) ?? 0
        rows.push({ key: `${id}:${pid}`, kind: 'line', label: label(pr.label, v), title: pr.label, value: v })
      }
    }
    const all = (d: IsoDate) => hereAll(d) + elsewhereAll(d)
    rows.push({ key: 'total', kind: 'total', label: label('Total tous projets', all), value: all })
    const name = `${m.person.first_name} ${m.person.last_name}`
    heading = (
      <>
        <strong>{name}</strong>
        <span className="muted">{p.roleLabel(m.role_id)}</span>
        <span className="muted">
          · {isDay ? `du ${fmtShort(range.from)} au ${fmtShort(range.to)}` : 'tout le projet'} · {byProject.size + 1} projet
          {byProject.size ? 's' : ''}
        </span>
        <span className="muted small">
          {!isDay
            ? 'Lecture seule à cette échelle : passez à l’échelle Jour pour saisir.'
            : p.canEdit
              ? 'Cliquer une cellule de ce projet pour saisir ; les autres projets sont en lecture seule.'
              : ''}
        </span>
      </>
    )
  } else {
    const g = target
    const left = (d: IsoDate, presta: string) => p.remainingOf(g.id, d)?.get(presta) ?? 0
    const leftAll = (d: IsoDate) => [...(p.remainingOf(g.id, d)?.values() ?? [])].reduce((a, b) => a + b, 0)
    for (const pr of p.prestations.filter((x) => columnDays.some((d) => left(d, x.id) > 0))) {
      const v = (d: IsoDate) => left(d, pr.id)
      rows.push({ key: pr.id, kind: 'line', label: label(pr.label, v), title: pr.label, value: v })
    }
    rows.push({ key: 'total', kind: 'total', label: label('Total à pourvoir', leftAll), value: leftAll })
    heading = (
      <>
        <strong>{g.label}</strong>
        <span className="muted">{p.roleLabel(g.roleId)}</span>
        <span className="muted">· à pourvoir par prestation, {isDay ? `du ${fmtShort(range.from)} au ${fmtShort(range.to)}` : 'tout le projet'}</span>
        {p.onAssign && (
          <button type="button" className="btn small" onClick={p.onAssign}>
            Affecter…
          </button>
        )}
      </>
    )
  }

  const commit = async (d: IsoDate, presta: string, raw: string, current: number) => {
    setEditing(null)
    const v = raw.trim() === '' ? 0 : parseNum(raw)
    if (!Number.isFinite(v) || v < 0 || v > 1 || v * 4 !== Math.trunc(v * 4)) {
      showToast('Charge au pas de 0,25 j, entre 0 et 1.', 'error')
      return
    }
    if (Math.abs(v - current) < 0.001) return
    await p.onCommit(personId, d, presta, v)
  }

  const cell = (row: Row, col: string, style?: CSSProperties) => {
    const v = sumCol(col, row.value)
    const d = col as IsoDate
    const editable =
      isDay && !!row.editPresta && p.canEdit && !p.isPast(d) && !p.holidays.has(d) && p.timeOffOf(personId, d) < 1
    const over = isDay && row.kind === 'total' && target.kind === 'person' && v > 1.001
    const cls = [
      'cell',
      isDay ? p.dayClass(d) : 'agg-cell',
      target.kind === 'generic' ? 'todo' : !isDay ? '' : v >= 1 ? 'full' : v > 0 ? `part q${Math.min(3, Math.round(v * 4))}` : 'empty',
      isDay && target.kind === 'person' && row.kind === 'total' && p.timeOffOf(personId, d) ? 'absent' : '',
      over ? 'over' : '',
      editable ? 'editable' : '',
    ]
      .filter(Boolean)
      .join(' ')
    const id = `${row.key}|${col}`
    if (editing === id && row.editPresta) {
      const presta = row.editPresta
      return (
        <td key={col} className={cls} style={style}>
          <input
            autoFocus
            className="cell-input"
            defaultValue={v ? fmtNum(v) : ''}
            aria-label={`${fmtShort(d)}`}
            onFocus={(e) => e.target.select()}
            onBlur={(e) => e.currentTarget.dataset.done || void commit(d, presta, e.target.value, v)}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') e.currentTarget.blur()
              if (e.key === 'Escape') {
                e.currentTarget.dataset.done = '1'
                setEditing(null)
              }
            }}
          />
        </td>
      )
    }
    const tip = isDay
      ? [
          `${fmtShort(d)} : ${fmtNum(v)} j`,
          over ? 'Surcharge : plus d’1 j ce jour-là, tous projets confondus' : '',
          row.kind === 'total' && p.timeOffOf(personId, d) ? `Congé : ${fmtNum(p.timeOffOf(personId, d))} j` : '',
        ]
          .filter(Boolean)
          .join('\n')
      : undefined
    return (
      <td key={col} className={cls} style={style} title={tip} onClick={editable ? () => setEditing(id) : undefined}>
        {v > 0 ? fmtNum(v) : target.kind === 'generic' || !isDay || p.holidays.has(d) ? '' : <span className="dot">·</span>}
      </td>
    )
  }

  return (
    <div
      ref={panelRef}
      className="detail-panel"
      role="region"
      aria-label="Détail"
      style={{ height: HEIGHT, ...(box ? { left: box.left, width: box.width } : {}) }}
      onKeyDown={(e) => e.key === 'Escape' && p.onClose()}
    >
      <div className="detail-head">
        {heading}
        <button type="button" className="modal-close" aria-label="Fermer le détail" title="Fermer (Échap)" onClick={p.onClose}>
          ✕
        </button>
      </div>
      <div className="detail-scroll" ref={scrollRef}>
        <table className={`cal detail-table ${isDay ? '' : 'agg'}`}>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className={`detail-${row.kind}`}>
                <th className="sticky" title={row.title} style={widthOf(0)}>
                  {row.label}
                </th>
                {cols.map((c, i) => cell(row, c, widthOf(i + 1)))}
              </tr>
            ))}
            {target.kind === 'person' && elsewhere === undefined && (
              <tr>
                <th className="sticky muted">Autres projets : chargement…</th>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
