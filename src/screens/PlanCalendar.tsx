import { Fragment, useMemo, useState, type MouseEvent } from 'react'
import {
  addGenericResourceWithCell,
  clearPlanned,
  pastePlannedCells,
  resetPhaseRole,
  restorePlannedCells,
  restoreSpread,
  setGenericAbsence,
  setPlannedCell,
  setLoadLineStrategy,
  spreadPending,
  spreadPhaseRole,
  spreadPrestation,
  STRATEGIES,
  type GenericResource,
  type PlannedSnapshot,
  type PlanCalendarData,
  type PlanVersion,
  type PrestationInfo,
  type ProjectSettings,
  type Strategy,
} from '../data'
import { spreadAbsence } from '../domain/allocation'
import { fmtShort, mondayOf, type IsoDate } from '../domain/dates'
import { workingDays } from '../domain/holidays'
import type { VersionContent } from '../domain/planTable'
import { isEditable } from '../domain/versionLock'
import { act, confirmAction, parseNum, showToast } from '../ui/actions'
import { CalendarHead, CalendarNav, GroupingToggle } from '../ui/calendar'
import {
  dayClass as dayClassOf,
  defaultRepeatUntil,
  fmtNum,
  parseRowKey,
  useCalendarWindow,
  useFitWeeks,
  useGrouping,
} from '../ui/calendarUtils'
import { SelectionBar } from '../ui/grid'
import { StatusPill } from '../ui/statusPill'
import { useGridClipboard, useGridSelection } from '../ui/gridSelection'
import { Field, Hint } from '../ui/components'
import { Modal } from '../ui/modal'

type Props = {
  settings: ProjectSettings
  version: PlanVersion
  prestations: PrestationInfo[]
  content: VersionContent
  cal: PlanCalendarData
  /** Version comparée (référence pour un brouillon, précédente pour une version enregistrée). */
  compare?: { number: number; cal: PlanCalendarData }
  holidays: Set<IsoDate>
}

/** Plan de charge — vue Calendrier : ressources génériques par rôle, jour par jour (SPEC §4.2, §5). */
export function PlanCalendar({ settings, version, prestations, content, cal, compare, holidays }: Props) {
  const editable = isEditable(version.edit_state)
  const { project, phases } = settings
  const { setStart, days, today, start, setWeeks } = useCalendarWindow(project)
  const [roleFilter, setFilter] = useState<string>('')
  const [grouping, setGrouping] = useGrouping()
  // Le filtre par prestation n'existe qu'en regroupement par rôle (par prestation, chaque groupe en tient lieu).
  const filter = grouping === 'role' ? roleFilter : ''
  const [lastImputation, setLastImputation] = useState<Map<string, string>>(new Map())
  const [editing, setEditing] = useState<string | null>(null)
  const [editInit, setEditInit] = useState<string | undefined>(undefined)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  // Ressources ajoutées à la main dans un groupe (rôle ou prestation) : existantes, ou
  // nouvelles (`new:rôle:n`), créées en base seulement à la première charge saisie.
  const [extra, setExtra] = useState<Map<string, string[]>>(new Map())
  const addExtra = (group: string, id: string) =>
    setExtra((m) => new Map(m).set(group, [...(m.get(group) ?? []).filter((x) => x !== id), id]))
  const dropExtra = (id: string) =>
    setExtra((m) => new Map([...m].map(([g, ids]) => [g, ids.filter((x) => x !== id)])))
  const [newSeq, setNewSeq] = useState(0)
  const toggleRole = (id: string) =>
    setCollapsed((c) => {
      const n = new Set(c)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })

  const prestaById = useMemo(() => new Map(prestations.map((p) => [p.id, p])), [prestations])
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
      if (!p) continue
      const k = `${p.phase_id}|${rid}`
      lines.set(k, (lines.get(k) ?? 0) + d)
    }
    return { planned, lines }
  }, [cal.loads, content, prestaById, resById])

  // Planifié par ligne de charge (prestation|rôle), toutes dates.
  const plannedByLine = useMemo(() => {
    const m = new Map<string, number>()
    for (const l of cal.loads) {
      const r = resById.get(l.generic_resource_id)
      if (!r) continue
      const k = `${l.prestation_id}|${r.role_id}`
      m.set(k, (m.get(k) ?? 0) + l.days)
    }
    return m
  }, [cal.loads, resById])
  // Prestation dont la fenêtre « Répartir » est ouverte.
  const [spreading, setSpreading] = useState<string | null>(null)

  // Absences des ressources génériques (réparties sur la période du projet).
  const absences = useMemo(() => {
    const period = workingDays(project.start_date, project.end_date, holidays)
    return new Map(cal.resources.map((r) => [r.id, spreadAbsence(r.absence_days, period)]))
  }, [cal.resources, project, holidays])

  // Ligne de rôle : charge par semaine (rôle|lundi), pour la version affichée et la version comparée.
  const weeks = useMemo(() => {
    const out: { monday: IsoDate; days: IsoDate[] }[] = []
    for (const d of days) {
      const m = mondayOf(d)
      const last = out[out.length - 1]
      if (last && last.monday === m) last.days.push(d)
      else out.push({ monday: m, days: [d] })
    }
    return out
  }, [days])
  // Clés : rôle|lundi (regroupement par rôle) ou prestation|lundi (par prestation).
  const weekTotals = (data: PlanCalendarData) => {
    const roleOf = new Map(data.resources.map((r) => [r.id, r.role_id]))
    const inWindow = new Set(days)
    const m = new Map<string, number>()
    for (const l of data.loads) {
      if ((filter && l.prestation_id !== filter) || !inWindow.has(l.date)) continue
      const k = `${grouping === 'role' ? roleOf.get(l.generic_resource_id) : l.prestation_id}|${mondayOf(l.date)}`
      m.set(k, (m.get(k) ?? 0) + l.days)
      // Par prestation, total de la phase aussi (clé phase|lundi).
      const ph = grouping === 'prestation' ? prestaById.get(l.prestation_id)?.phase_id : undefined
      if (ph) m.set(`${ph}|${mondayOf(l.date)}`, (m.get(`${ph}|${mondayOf(l.date)}`) ?? 0) + l.days)
    }
    return m
  }
  const roleWeek = weekTotals(cal)
  const compareWeek = compare ? weekTotals(compare.cal) : undefined

  const status = (phaseId: string, roleId: string) =>
    cal.allocations.find((a) => a.phase_id === phaseId && a.role_id === roleId)

  const pendingPairs = new Set(
    [...pairs.lines.keys()].filter((k) => {
      const [ph, r] = k.split('|')
      const s = status(ph, r)?.status
      return !s || s === 'stale'
    }),
  )
  const pendingCount = pendingPairs.size
  const [autoOpen, setAutoOpen] = useState(false)

  const visibleResources = (roleId: string) =>
    cal.resources.filter(
      (r) => r.role_id === roleId && cal.loads.some((l) => l.generic_resource_id === r.id && (!filter || l.prestation_id === filter)),
    )
  /** Ressource d'un identifiant : existante, ou nouvelle (rang suivant ceux du rôle). */
  const pendingIds = [...new Set([...extra.values()].flat().filter((x) => x.startsWith('new:')))]
  const resourceOf = (id: string): GenericResource | undefined => {
    if (!id.startsWith('new:')) return resById.get(id)
    const roleId = id.split(':')[1]
    const role = settings.roles.find((r) => r.role.id === roleId)?.role
    if (!role) return undefined
    const max = cal.resources.filter((r) => r.role_id === roleId).reduce((m, r) => Math.max(m, r.rank), 0)
    const rank = max + pendingIds.filter((x) => x.split(':')[1] === roleId).indexOf(id) + 1
    return { id, role_id: roleId, rank, label: `${role.label} ${rank}`, absence_days: 0 }
  }
  /** Ajoute au groupe les ressources ajoutées à la main qui n'y figurent pas déjà. */
  const withExtra = (group: string, list: GenericResource[]) => [
    ...list,
    ...(extra.get(group) ?? [])
      .filter((id) => !list.some((r) => r.id === id))
      .map(resourceOf)
      .filter((r): r is GenericResource => !!r),
  ]
  const roleResources = (roleId: string) => withExtra(roleId, visibleResources(roleId))
  const shownDays = new Set(days)

  const roles = settings.roles.filter(
    (r) => [...pairs.lines.keys()].some((k) => k.endsWith(`|${r.role.id}`)) || visibleResources(r.role.id).length > 0,
  )

  // Regroupement par prestation : prestations de la version, dans l'ordre des phases ; dans chacune,
  // les ressources génériques qui y portent de la charge, rangées par rôle.
  const roleOrder = new Map(settings.roles.map((r, i) => [r.role.id, i]))
  const roleById = new Map(settings.roles.map((r) => [r.role.id, r.role]))
  const prestaGroups = phases.flatMap((ph) =>
    prestations
      .filter((p) => p.phase_id === ph.id && (!filter || p.id === filter))
      .map((p) => ({
        presta: p,
        phase: ph,
        days: [...content.lines].filter(([k]) => k.startsWith(`${p.id}|`)).reduce((t, [, d]) => t + d, 0),
        // Seulement les ressources chargées sur la prestation dans les semaines affichées.
        resources: withExtra(
          p.id,
          cal.resources
            .filter((r) =>
              cal.loads.some((l) => l.generic_resource_id === r.id && l.prestation_id === p.id && shownDays.has(l.date)),
            )
            .sort((a, b) => (roleOrder.get(a.role_id) ?? 0) - (roleOrder.get(b.role_id) ?? 0) || a.rank - b.rank),
        ),
        roleIds: settings.roles
          .map((r) => r.role.id)
          .filter((roleId) => (content.lines.get(`${p.id}|${roleId}`) ?? 0) > 0),
      })),
  )

  const commit = async (res: GenericResource, date: IsoDate, raw: string, scope: string | null = null) => {
    setEditing(null)
    setEditInit(undefined)
    setTimeout(() => sel.wrapRef.current?.focus({ preventScroll: true }))
    const v = raw.trim() === '' ? 0 : parseNum(raw)
    if (!Number.isFinite(v) || v < 0 || v > 1 || v * 4 !== Math.trunc(v * 4)) {
      showToast('Charge au pas de 0,25 j, entre 0 et 1.', 'error')
      return
    }
    if (res.id.startsWith('new:')) {
      if (v === 0) return
      try {
        const r = await addGenericResourceWithCell(version.id, res.role_id, date, v, scope ?? (filter || null))
        setExtra((m) => new Map([...m].map(([g, ids]) => [g, ids.map((x) => (x === res.id ? r.id : x))])))
        showToast(`${r.label} créée · ${fmtShort(date)} : ${r.message}`)
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e), 'error')
      }
      return
    }
    try {
      const msg = await setPlannedCell(version.id, res.id, date, v, scope ?? (filter || null))
      if (msg) {
        setLastImputation(new Map(lastImputation).set(`${res.id}|${date}`, msg))
        showToast(`${res.label}, ${fmtShort(date)} : ${msg}`)
      }
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), 'error')
    }
  }

  const hasPlanned = cal.loads.length > 0
  const clearAll = async () => {
    const ok = await confirmAction(
      'Effacer toute la charge planifiée de ce brouillon, retouches comprises ? Tous les couples phase × rôle repassent « à répartir ».',
      { title: 'Tout effacer', confirmLabel: 'Tout effacer', danger: true },
    )
    if (!ok) return
    const p = clearPlanned(version.id)
    if (await act(p)) {
      const snap = await p
      showToast('Charge planifiée effacée.', 'info', {
        label: 'Annuler',
        run: () => act(restoreSpread(version.id, snap), 'Charge planifiée rétablie.'),
      })
    }
  }

  const spreadAll = async (strategies: { prestationId: string; roleId: string; strategy: Strategy | null }[]) => {
    const p = spreadPending(version.id, strategies)
    if (await act(p)) {
      setAutoOpen(false)
      const r = await p
      showToast(
        r.errors.length ? `${r.done} couple(s) répartis ; ${r.errors.join(' ')}` : `${r.done} couple(s) phase × rôle répartis.`,
        r.errors.length ? 'error' : 'info',
        r.done ? { label: 'Annuler', run: () => act(restoreSpread(version.id, r.snapshot), 'Répartition auto annulée.') } : undefined,
      )
    }
  }

  const dayClass = (d: IsoDate) => dayClassOf(d, holidays, today)

  // ── Sélection, copier-coller, semaine type (SPEC §4.6) ──
  const rowKeys: string[] = []
  if (grouping === 'role') {
    for (const { role } of roles) {
      if (!collapsed.has(role.id)) for (const r of roleResources(role.id)) rowKeys.push(`g:${r.id}`)
    }
  } else {
    for (const g of prestaGroups) {
      if (!collapsed.has(g.phase.id) && !collapsed.has(g.presta.id)) for (const r of g.resources) rowKeys.push(`g:${r.id}@${g.presta.id}`)
    }
  }
  const sel = useGridSelection(rowKeys, days)
  useFitWeeks(sel.wrapRef, setWeeks)
  const cellValue = (resId: string, d: IsoDate, scope: string | null = null) => {
    const parts = cells.get(`${resId}|${d}`)
    return scope ? (parts?.get(scope) ?? 0) : [...(parts?.values() ?? [])].reduce((a, b) => a + b, 0)
  }
  const resLabel = (target: string) => resById.get(target.split('@')[0])?.label ?? '?'
  const clip = useGridClipboard<PlannedSnapshot>(sel, {
    rows: rowKeys,
    canPaste: editable,
    valueOf: (row, d) => {
      const r = parseRowKey(row)
      if (r.kind === 'g') return cellValue(r.id, d, r.scope)
      if (r.kind === 's') return cal.resources.reduce((t, x) => t + cellValue(x.id, d, r.id), 0)
      return visibleResources(r.id).reduce((t, x) => t + cellValue(x.id, d), 0)
    },
    parentOf: (row) => {
      const r = parseRowKey(row)
      if (r.kind !== 'g') return undefined
      return r.scope ? `s:${r.scope}` : `r:${resById.get(r.id)?.role_id}`
    },
    targetOf: (row) => {
      const r = parseRowKey(row)
      // Une nouvelle ressource se charge par saisie (elle est créée à ce moment-là), pas par collage.
      return r.kind === 'g' && editable && !r.id.startsWith('new:') ? (r.scope ? `${r.id}@${r.scope}` : r.id) : null
    },
    labelOf: resLabel,
    paste: (list, dryRun) => {
      // Par prestation, une ligne vaut pour sa prestation : on colle dans une seule à la fois.
      const scopes = new Set(list.map((c) => c.target.split('@')[1] ?? ''))
      if (scopes.size > 1) return Promise.reject(new Error('Collez dans une seule prestation à la fois.'))
      const scope = [...scopes][0] || null
      return pastePlannedCells(
        version.id,
        list.map((c) => ({ resourceId: c.target.split('@')[0], date: c.date, days: c.days })),
        scope ?? (filter || null),
        dryRun,
      )
    },
    restore: (snap) => restorePlannedCells(version.id, snap),
    edit: (row, d, initial) => {
      if (parseRowKey(row).kind !== 'g' || !editable || holidays.has(d)) return
      setEditInit(initial)
      setEditing(`${row}|${d}`)
    },
    track: (p) => p,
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

  /** Cellules de la ligne de groupe : charge par semaine (rôle ou prestation), écart à la version comparée. */
  const weekCells = (id: string) =>
    weeks.map((w) => {
      const t = roleWeek.get(`${id}|${w.monday}`) ?? 0
      const before = compareWeek?.get(`${id}|${w.monday}`) ?? 0
      const delta = compareWeek ? t - before : 0
      const off = w.days.every((d) => holidays.has(d))
      const partial = w.days.length < 5 ? ` · ${w.days.length} j affiché${w.days.length > 1 ? 's' : ''}` : ''
      return (
        <td
          key={w.monday}
          colSpan={w.days.length}
          onMouseDown={sel.startFree}
          className={`role-week${off ? ' holiday' : ''}`}
          title={`Semaine du ${fmtShort(w.monday)}${partial} : ${fmtNum(t)} j${compare ? ` (V${compare.number} : ${fmtNum(before)} j)` : ''}`}
        >
          {t ? <span className="pv">{fmtNum(t)} j</span> : ''}
          {Math.abs(delta) > 0.001 && (
            <span className={`dv ${delta > 0 ? 'up' : 'dn'}`}>
              {delta > 0 ? '+' : '−'}
              {fmtNum(Math.abs(delta))} vs V{compare?.number}
            </span>
          )}
        </td>
      )
    })

  /** Ligne d'une ressource générique ; `scope` : prestation du groupe (regroupement par prestation). */
  const renderResource = (res: GenericResource, scope: string | null) => {
    const rowKey = scope ? `g:${res.id}@${scope}` : `g:${res.id}`
    return (
      <tr key={rowKey} className="res-row">
        <th
          className="sticky selectable"
          onClick={(e) => (e.target as HTMLElement).closest('input') === null && sel.selectRow(rowKey, e)}
        >
          <span className="res-label">
            {scope && <span className="role-tag">{roleById.get(res.role_id)?.code}</span>}
            {res.label}
            {res.id.startsWith('new:') && <span className="chip accent">nouvelle</span>}
          </span>
          {res.id.startsWith('new:') ? (
            <span className="absence muted" title="Saisissez une charge pour la créer ; sans charge, elle disparaît">
              à charger
              <button type="button" className="btn ghost small" title="Retirer" onClick={() => dropExtra(res.id)}>
                ✕
              </button>
            </span>
          ) : editable ? (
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
          const v = cellValue(res.id, d, scope)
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
          if (editing === `${rowKey}|${d}`) {
            return (
              <td key={d} className={cls}>
                <input
                  autoFocus
                  className="cell-input"
                  defaultValue={editInit ?? (v ? fmtNum(v) : '')}
                  aria-label={`${res.label} ${fmtShort(d)}`}
                  onBlur={(e) => e.currentTarget.dataset.done || commit(res, d, e.target.value, scope)}
                  onKeyDown={(e) => {
                    e.stopPropagation()
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                    // Flèche : enregistre la saisie et passe à la cellule voisine (comme dans un tableur).
                    if (e.key.startsWith('Arrow')) {
                      e.preventDefault()
                      e.currentTarget.dataset.done = '1'
                      commit(res, d, e.currentTarget.value, scope)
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
              className={`${cls}${cellSel(rowKey, d)}`}
              title={tip}
              {...cellEvents(rowKey, d)}
              onDoubleClick={() => editable && !blocked && setEditing(`${rowKey}|${d}`)}
            >
              {v > 0 ? fmtNum(v) : blocked ? '' : <span className="dot">·</span>}
            </td>
          )
        })}
      </tr>
    )
  }

  const spreadPresta = spreading ? prestaById.get(spreading) : undefined

  return (
    <div className="stack">
      {spreadPresta && (
        <SpreadPrestationModal
          label={spreadPresta.label}
          lines={settings.roles
            .filter(({ role }) => (content.lines.get(`${spreadPresta.id}|${role.id}`) ?? 0) > 0)
            .map(({ role, strategy }) => ({
              roleId: role.id,
              code: role.code,
              days: content.lines.get(`${spreadPresta.id}|${role.id}`) ?? 0,
              planned: plannedByLine.get(`${spreadPresta.id}|${role.id}`) ?? 0,
              chosen: content.strategies?.get(`${spreadPresta.id}|${role.id}`) ?? null,
              roleStrategy: strategy,
            }))}
          onCancel={() => setSpreading(null)}
          onSubmit={async (roles) => {
            if (await act(spreadPrestation(version.id, spreadPresta.id, roles), `${spreadPresta.label} répartie.`)) setSpreading(null)
          }}
        />
      )}
      {autoOpen && (
        <AutoSpreadModal
          count={pendingCount}
          groups={phases.flatMap((ph) =>
            prestations
              .filter((p) => p.phase_id === ph.id)
              .map((p) => ({
                prestationId: p.id,
                label: p.label,
                phase: ph.name,
                lines: settings.roles
                  .filter(
                    ({ role }) =>
                      pendingPairs.has(`${ph.id}|${role.id}`) && (content.lines.get(`${p.id}|${role.id}`) ?? 0) > 0,
                  )
                  .map(({ role, strategy }) => ({
                    roleId: role.id,
                    code: role.code,
                    days: content.lines.get(`${p.id}|${role.id}`) ?? 0,
                    planned: plannedByLine.get(`${p.id}|${role.id}`) ?? 0,
                    chosen: content.strategies?.get(`${p.id}|${role.id}`) ?? null,
                    roleStrategy: strategy,
                  })),
              }))
              .filter((g) => g.lines.length > 0),
          )}
          onCancel={() => setAutoOpen(false)}
          onSubmit={spreadAll}
        />
      )}
      <div className="cal-toolbar">
        <CalendarNav start={start} setStart={setStart} days={days} phases={phases} arrowKeys={sel.cells().length === 0} />
        <div className="form-row" style={{ gap: 6 }}>
          <GroupingToggle value={grouping} onChange={setGrouping} />
          {grouping === 'role' && <label className="inline">
            Prestation
            <select className="field boxed" style={{ width: 240 }} value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="">Toutes</option>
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
          </label>}
          {editable && (
            <button type="button" className="btn primary small" disabled={pendingCount === 0} onClick={() => setAutoOpen(true)}>
              Répartition auto{pendingCount ? ` (${pendingCount})` : ''}
            </button>
          )}
          {editable && (
            <button type="button" className="btn ghost small" disabled={!hasPlanned} onClick={clearAll}>
              Tout effacer
            </button>
          )}
        </div>
      </div>
      {filter && (
        <div className="notice ok">
          Filtre « {label} »
          <Hint rules={['Les cellules ne montrent que la part de cette prestation.', 'Toute retouche lui est imputée.']} />
        </div>
      )}

      <div className="card cal-wrap" ref={sel.wrapRef} tabIndex={0} onKeyDown={clip.onKeyDown}>
        <table className={`cal${grouping === 'prestation' ? ' by-presta' : ''}`}>
          <CalendarHead days={days} settings={settings} holidays={holidays} today={today} onDayClick={(d, e) => sel.selectCol(d, e)}
            onRangeClick={(period, e) => sel.selectCols(period, e)}
          />
          <tbody>
            {grouping === 'role' && roles.map(({ role, strategy }) => {
              const folded = collapsed.has(role.id)
              const resources = folded ? [] : roleResources(role.id)
              const rolePhases = phases.filter((ph) => pairs.lines.has(`${ph.id}|${role.id}`))
              return (
                <Fragment key={role.id}>
                  <tr className="role-row">
                    <th className="sticky">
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
                        <span className="role-name" title={`${role.label} · répartition : ${STRATEGIES.find((s) => s.value === strategy)?.label ?? ''}`}>
                          <strong>{role.code}</strong> <span className="muted">{role.label}</span>
                        </span>
                        <SpreadStatus
                          phases={rolePhases.map((ph) => {
                            const k = `${ph.id}|${role.id}`
                            return {
                              phase: ph,
                              status: status(ph.id, role.id)?.status,
                              line: pairs.lines.get(k) ?? 0,
                              planned: pairs.planned.get(k) ?? 0,
                              lines: prestations
                                .filter((p) => p.phase_id === ph.id && content.lines.has(`${p.id}|${role.id}`))
                                .map((p) => ({
                                  prestationId: p.id,
                                  label: p.label,
                                  days: content.lines.get(`${p.id}|${role.id}`) ?? 0,
                                  chosen: content.strategies?.get(`${p.id}|${role.id}`) ?? null,
                                })),
                            }
                          })}
                          roleStrategy={strategy}
                          editable={editable}
                          onStrategy={(prestationId, s) => act(setLoadLineStrategy(version.id, prestationId, role.id, s))}
                          onGo={(ph) => setStart(mondayOf(ph.start_date))}
                          onSpread={async (ph, planned, st) => {
                            if (
                              st &&
                              planned > 0 &&
                              !(await confirmAction(
                                `Répartir ${role.code} sur ${ph.name} ? Les charges planifiées de ce couple (retouches comprises) seront remplacées.`,
                                { title: 'Répartir', confirmLabel: 'Répartir' },
                              ))
                            )
                              return
                            void act(spreadPhaseRole(version.id, ph.id, role.id).then(() => undefined), `${role.code} · ${ph.name} réparti.`)
                          }}
                          onReset={async (ph) => {
                            if (
                              await confirmAction(`Effacer la charge planifiée de ${role.code} sur ${ph.name} pour la saisir à la main ?`, {
                                title: 'Réinitialiser',
                                confirmLabel: 'Effacer',
                                danger: true,
                              })
                            )
                              void act(resetPhaseRole(version.id, ph.id, role.id))
                          }}
                        />
                      </span>
                    </th>
                    {weekCells(role.id)}
                  </tr>
                  {resources.map((res) => renderResource(res, null))}
                  {!folded && editable && (
                    <AddResourceRow
                      empty={false}
                      cols={days.length}
                      choices={[{ roleId: role.id, label: role.label, existing: [] }]}
                      onAdd={(id) => addExtra(role.id, id)}
                      newId={(roleId) => {
                        setNewSeq((n) => n + 1)
                        return `new:${roleId}:${newSeq}`
                      }}
                    />
                  )}
                  {resources.length === 0 && !editable && (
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
            {grouping === 'prestation' &&
              phases.map((ph) => {
                const groups = prestaGroups.filter((g) => g.phase.id === ph.id)
                if (groups.length === 0) return null
                const phaseFolded = collapsed.has(ph.id)
                return (
                  <Fragment key={ph.id}>
                    <tr className="role-row phase-group">
                      <th className="sticky">
                        <span className="role-head">
                          <button
                            type="button"
                            className={`role-fold${phaseFolded ? ' folded' : ''}`}
                            title={phaseFolded ? 'Déplier' : 'Replier'}
                            aria-expanded={!phaseFolded}
                            onClick={(e) => {
                              e.stopPropagation()
                              toggleRole(ph.id)
                            }}
                          >
                            ▾
                          </button>
                          <span className="role-name" title={`${ph.name} · ${fmtShort(ph.start_date)} → ${fmtShort(ph.end_date)}`}>
                            <strong>{ph.name}</strong>{' '}
                            <span className="muted">
                              {fmtShort(ph.start_date)} → {fmtShort(ph.end_date)}
                            </span>
                          </span>
                          <small className="role-count">{fmtNum(groups.reduce((t, g) => t + g.days, 0))} j</small>
                        </span>
                      </th>
                      {weekCells(ph.id)}
                    </tr>
                    {!phaseFolded &&
                      groups.map((g) => {
                const folded = collapsed.has(g.presta.id)
                return (
                  <Fragment key={g.presta.id}>
                    <tr className="role-row presta-group">
                      <th className="sticky">
                        <span className="role-head">
                          <button
                            type="button"
                            className={`role-fold${folded ? ' folded' : ''}`}
                            title={folded ? 'Déplier' : 'Replier'}
                            aria-expanded={!folded}
                            onClick={(e) => {
                              e.stopPropagation()
                              toggleRole(g.presta.id)
                            }}
                          >
                            ▾
                          </button>
                          <span className="role-name" title={`${g.presta.label} · ${g.phase.name}`}>
                            <strong>{g.presta.label}</strong>
                          </span>
                          <small className="role-count">{fmtNum(g.days)} j</small>
                          {(() => {
                            const gaps = g.roleIds.filter(
                              (roleId) =>
                                Math.abs((plannedByLine.get(`${g.presta.id}|${roleId}`) ?? 0) - (content.lines.get(`${g.presta.id}|${roleId}`) ?? 0)) > 0.001,
                            )
                            return gaps.length > 0 ? (
                              <span
                                className="chip warn"
                                title={`Charge planifiée différente de la ligne de charge : ${gaps.map((id) => roleById.get(id)?.code ?? '?').join(', ')}`}
                              >
                                ↻
                              </span>
                            ) : null
                          })()}
                          {editable && g.roleIds.length > 0 && (
                            <button
                              type="button"
                              className="btn ghost small presta-spread"
                              onClick={(e) => {
                                e.stopPropagation()
                                setSpreading(g.presta.id)
                              }}
                            >
                              Répartir
                            </button>
                          )}
                        </span>
                      </th>
                      {weekCells(g.presta.id)}
                    </tr>
                    {!folded && g.resources.map((res) => renderResource(res, g.presta.id))}
                    {!folded && editable && (
                      <AddResourceRow
                        empty={g.resources.length === 0}
                        cols={days.length}
                        choices={g.roleIds.map((roleId) => ({
                          roleId,
                          label: roleById.get(roleId)?.label ?? '?',
                          existing: cal.resources.filter((r) => r.role_id === roleId && !g.resources.some((x) => x.id === r.id)),
                        }))}
                        onAdd={(id) => addExtra(g.presta.id, id)}
                        newId={(roleId) => {
                          setNewSeq((n) => n + 1)
                          return `new:${roleId}:${newSeq}`
                        }}
                      />
                    )}
                    {!folded && g.resources.length === 0 && !editable && (
                      <tr className="res-row">
                        <th className="sticky muted">Aucune ressource générique</th>
                        <td colSpan={days.length} className="muted">
                          {editable ? '« Répartition auto » crée les ressources génériques.' : ''}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
                      })}
                  </Fragment>
                )
              })}
          </tbody>
        </table>
      </div>
      <SelectionBar
        sel={sel}
        clip={clip}
        labelOf={resLabel}
        defaultUntil={defaultRepeatUntil(days[days.length - 1], phases)}
      />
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
        {editable ? (
          <span className="muted legend-help">
            Saisie
            <Hint
              up
              title="Saisie"
              rules={[
                'Cliquer-glisser pour sélectionner.',
                'Double-clic, Entrée ou un chiffre pour saisir (0,25 → 1) ; Entrée valide, Échap annule.',
                'Retour arrière retire 0,25 j ; Suppr remet à 0.',
                'Par prestation, une retouche est imputée à la prestation du groupe ; par rôle sans filtre, à la prestation qui en manque le plus.',
              ]}
            />
          </span>
        ) : (
          <span className="muted">Lecture seule</span>
        )}
      </div>
    </div>
  )
}


type Phase = ProjectSettings['phases'][number]
type SpreadState = 'auto' | 'manual' | 'stale' | undefined
/** Ligne de charge d'une prestation de la phase, avec son mode (null : celui du rôle). */
type LineSpread = { prestationId: string; label: string; days: number; chosen: Strategy | null }
type PhaseSpread = { phase: Phase; status: SpreadState; line: number; planned: number; lines: LineSpread[] }

const SPREAD_CHIP: Record<'auto' | 'manual' | 'stale' | 'todo', { cls: string; txt: string }> = {
  auto: { cls: 'ok', txt: 'réparti' },
  manual: { cls: 'accent', txt: 'retouché à la main' },
  stale: { cls: 'warn', txt: 'à refaire' },
  todo: { cls: 'warn', txt: 'à répartir' },
}

/**
 * Répartition par phase d'un rôle, dans l'en-tête du rôle : « ✓ » si tout est réparti,
 * sinon la phase à traiter (ou « N phases à traiter »). Un clic ouvre le détail par phase,
 * avec Répartir / Réinitialiser sur un brouillon.
 */
function SpreadStatus({
  phases,
  roleStrategy,
  editable,
  onGo,
  onSpread,
  onReset,
  onStrategy,
}: {
  phases: PhaseSpread[]
  /** Mode du rôle dans le projet (⚙ Paramètres), appliqué aux lignes sans mode propre. */
  roleStrategy: Strategy
  editable: boolean
  onStrategy: (prestationId: string, s: Strategy | null) => void
  onGo: (ph: Phase) => void
  onSpread: (ph: Phase, planned: number, st: SpreadState) => void
  onReset: (ph: Phase) => void
}) {
  if (phases.length === 0) return null
  const labelOf = (s: Strategy) => STRATEGIES.find((x) => x.value === s)?.label ?? s
  const strategy = labelOf(roleStrategy)
  const off = (p: PhaseSpread) => Math.abs(p.planned - p.line) > 0.001
  const state = (p: PhaseSpread) => p.status ?? 'todo'
  const issue = (p: PhaseSpread) => state(p) === 'stale' || state(p) === 'todo' || off(p)
  const issues = phases.filter(issue)
  const manual = phases.some((p) => p.status === 'manual')
  const describe = (p: PhaseSpread) => `${p.phase.name} : ${fmtNum(p.planned)} / ${fmtNum(p.line)} j · ${SPREAD_CHIP[state(p)].txt}`
  const what = (p: PhaseSpread) =>
    state(p) === 'stale' || state(p) === 'todo'
      ? SPREAD_CHIP[state(p)].txt
      : `${p.planned > p.line ? '+' : '−'}${fmtNum(Math.abs(p.planned - p.line))} j`
  const label =
    issues.length === 0 ? (manual ? '✓ retouché' : '✓') : issues.length === 1 ? `${issues[0].phase.name} · ${what(issues[0])}` : `${issues.length} phases à traiter`
  return (
    <StatusPill
      tone={issues.length ? 'off' : manual ? 'accent' : 'ok'}
      label={label}
      title={[`Mode du rôle : ${strategy}`, ...phases.map(describe)].join('\n')}
      menu={(close) => (
        <>
          <span className="phase-menu-head">Répartition par prestation · mode du rôle : {strategy}</span>
          {phases.map((p) => {
            const chip = SPREAD_CHIP[state(p)]
            return (
              <Fragment key={p.phase.id}>
              <span className={`phase-menu-row ${editable ? 'with-actions' : ''}`}>
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    close()
                    onGo(p.phase)
                  }}
                >
                  {p.phase.name}
                </button>
                <span className={off(p) ? 'gap-pill dn' : 'muted'} title={`Planifié ${fmtNum(p.planned)} j / lignes de charge ${fmtNum(p.line)} j`}>
                  {fmtNum(p.planned)} / {fmtNum(p.line)} j
                </span>
                <span className={`chip ${chip.cls}`}>{chip.txt}</span>
                {editable && (
                  <>
                    <button
                      type="button"
                      className="btn ghost small"
                      onClick={() => {
                        close()
                        onSpread(p.phase, p.planned, p.status)
                      }}
                    >
                      Répartir
                    </button>
                    <button
                      type="button"
                      className="btn ghost small"
                      disabled={p.planned === 0}
                      onClick={() => {
                        close()
                        onReset(p.phase)
                      }}
                    >
                      Réinitialiser
                    </button>
                  </>
                )}
              </span>
              {p.lines.map((l) => (
                <span key={l.prestationId} className="phase-menu-line">
                  <span className="presta" title={l.label}>
                    {l.label}
                  </span>
                  <span className="muted">{fmtNum(l.days)} j</span>
                  {editable ? (
                    <StrategySelect
                      chosen={l.chosen}
                      roleStrategy={roleStrategy}
                      ariaLabel={`Mode de répartition ${l.label}`}
                      onChange={(s) => onStrategy(l.prestationId, s)}
                    />
                  ) : (
                    <span>{labelOf(l.chosen ?? roleStrategy)}</span>
                  )}
                </span>
              ))}
              </Fragment>
            )
          })}
        </>
      )}
    />
  )
}

/**
 * Dernière ligne d'un groupe : ajoute une ressource générique, existante (pour la
 * charger dans ces semaines) ou nouvelle (créée à la première charge saisie).
 */
function AddResourceRow({
  empty,
  cols,
  choices,
  onAdd,
  newId,
}: {
  empty: boolean
  cols: number
  choices: { roleId: string; label: string; existing: GenericResource[] }[]
  onAdd: (id: string) => void
  newId: (roleId: string) => string
}) {
  if (choices.length === 0) return null
  const single = choices.length === 1 && choices[0].existing.length === 0
  return (
    <tr className="res-row add-row">
      <th className="sticky">
        {single ? (
          <button type="button" className="btn ghost small" onClick={() => onAdd(newId(choices[0].roleId))}>
            + {choices[0].label}
          </button>
        ) : (
          <select
            className="field small"
            value=""
            aria-label="Ajouter une ressource générique"
            onChange={(e) => {
              const v = e.target.value
              if (v) onAdd(v.startsWith('role:') ? newId(v.slice(5)) : v)
            }}
          >
            <option value="">+ Ressource…</option>
            {choices.map((c) => (
              <optgroup key={c.roleId} label={c.label}>
                {c.existing.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
                <option value={`role:${c.roleId}`}>Nouvelle ressource ({c.label})</option>
              </optgroup>
            ))}
          </select>
        )}
        {empty && <span className="muted"> Aucune ressource chargée dans ces semaines</span>}
      </th>
      <td colSpan={cols} />
    </tr>
  )
}

type SpreadLine = {
  roleId: string
  code: string
  days: number
  planned: number
  /** Mode choisi pour la ligne (null : celui du rôle). */
  chosen: Strategy | null
  roleStrategy: Strategy
}

/**
 * Fenêtre « Répartir » d'une prestation : rôles à répartir et mode de chacun.
 * Les autres prestations de la phase ne sont pas modifiées.
 */
function SpreadPrestationModal({
  label,
  lines,
  onCancel,
  onSubmit,
}: {
  label: string
  lines: SpreadLine[]
  onCancel: () => void
  onSubmit: (roles: { roleId: string; strategy: Strategy | null }[]) => void
}) {
  const [checked, setChecked] = useState<Set<string>>(() => new Set(lines.map((l) => l.roleId)))
  const [modes, setModes] = useState<Record<string, Strategy | null>>(() => Object.fromEntries(lines.map((l) => [l.roleId, l.chosen])))
  const toggle = (id: string) =>
    setChecked((c) => {
      const n = new Set(c)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  const replaced = lines.some((l) => checked.has(l.roleId) && l.planned > 0)
  return (
    <Modal
      title={`Répartir « ${label} »`}
      onClose={onCancel}
      width={560}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onCancel}>
            Annuler
          </button>
          <button type="submit" form="spread-presta-form" className="btn primary" disabled={checked.size === 0}>
            Répartir
          </button>
        </>
      }
    >
      <form
        id="spread-presta-form"
        className="modal-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (checked.size) onSubmit(lines.filter((l) => checked.has(l.roleId)).map((l) => ({ roleId: l.roleId, strategy: modes[l.roleId] ?? null })))
        }}
      >
        <table className="t spread-lines">
          <thead>
            <tr>
              <th />
              <th>Rôle</th>
              <th className="num">Charge</th>
              <th>Mode de répartition</th>
              <th className="num">Planifié</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => {
              const gap = Math.abs(l.planned - l.days) > 0.001
              return (
                <tr key={l.roleId}>
                  <td>
                    <input
                      type="checkbox"
                      checked={checked.has(l.roleId)}
                      aria-label={`Répartir ${l.code}`}
                      onChange={() => toggle(l.roleId)}
                    />
                  </td>
                  <td>
                    <strong>{l.code}</strong>
                  </td>
                  <td className="num">{fmtNum(l.days)} j</td>
                  <td>
                    <StrategySelect
                      chosen={modes[l.roleId] ?? null}
                      roleStrategy={l.roleStrategy}
                      disabled={!checked.has(l.roleId)}
                      ariaLabel={`Mode de répartition ${l.code}`}
                      onChange={(s) => setModes({ ...modes, [l.roleId]: s })}
                    />
                  </td>
                  <td className={`num${gap ? ' warn-ink' : ''}`} title={gap ? 'Différent de la ligne de charge' : undefined}>
                    {fmtNum(l.planned)} j
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <p className="muted small">
          Les autres prestations de la phase ne sont pas modifiées : leur charge planifiée reste en place et occupe les ressources.
          {replaced && ' La charge planifiée de cette prestation pour les rôles cochés (retouches comprises) sera remplacée.'}
        </p>
      </form>
    </Modal>
  )
}
type AutoGroup = { prestationId: string; label: string; phase: string; lines: SpreadLine[] }

/**
 * Fenêtre « Répartition auto » : couples phase × rôle jamais répartis ou à refaire,
 * présentés par prestation, avec le mode de répartition de chaque rôle.
 * Les couples retouchés à la main ne sont pas concernés.
 */
function AutoSpreadModal({
  count,
  groups,
  onCancel,
  onSubmit,
}: {
  count: number
  groups: AutoGroup[]
  onCancel: () => void
  onSubmit: (strategies: { prestationId: string; roleId: string; strategy: Strategy | null }[]) => void
}) {
  const key = (g: AutoGroup, l: SpreadLine) => `${g.prestationId}|${l.roleId}`
  const [modes, setModes] = useState<Record<string, Strategy | null>>(() =>
    Object.fromEntries(groups.flatMap((g) => g.lines.map((l) => [key(g, l), l.chosen]))),
  )
  const replaced = groups.some((g) => g.lines.some((l) => l.planned > 0))
  return (
    <Modal
      title={`Répartition auto (${count})`}
      onClose={onCancel}
      width={620}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onCancel}>
            Annuler
          </button>
          <button type="submit" form="auto-spread-form" className="btn primary" disabled={count === 0}>
            Répartir
          </button>
        </>
      }
    >
      <form
        id="auto-spread-form"
        className="modal-form"
        onSubmit={(e) => {
          e.preventDefault()
          onSubmit(
            groups.flatMap((g) =>
              g.lines
                .filter((l) => (modes[key(g, l)] ?? null) !== l.chosen)
                .map((l) => ({ prestationId: g.prestationId, roleId: l.roleId, strategy: modes[key(g, l)] ?? null })),
            ),
          )
        }}
      >
        <table className="t spread-lines">
          <thead>
            <tr>
              <th>Rôle</th>
              <th className="num">Charge</th>
              <th>Mode de répartition</th>
              <th className="num">Planifié</th>
            </tr>
          </thead>
          {groups.map((g) => (
            <tbody key={g.prestationId}>
              <tr className="spread-group">
                <th colSpan={4}>
                  {g.label} <span className="muted">· {g.phase}</span>
                </th>
              </tr>
              {g.lines.map((l) => {
                const gap = Math.abs(l.planned - l.days) > 0.001
                return (
                  <tr key={l.roleId}>
                    <td>
                      <strong>{l.code}</strong>
                    </td>
                    <td className="num">{fmtNum(l.days)} j</td>
                    <td>
                      <StrategySelect
                        chosen={modes[key(g, l)] ?? null}
                        roleStrategy={l.roleStrategy}
                        ariaLabel={`Mode de répartition ${g.label} ${l.code}`}
                        onChange={(s) => setModes({ ...modes, [key(g, l)]: s })}
                      />
                    </td>
                    <td className={`num${gap ? ' warn-ink' : ''}`} title={gap ? 'Différent de la ligne de charge' : undefined}>
                      {fmtNum(l.planned)} j
                    </td>
                  </tr>
                )
              })}
            </tbody>
          ))}
        </table>
        <p className="muted small">
          Les couples phase × rôle retouchés à la main ne sont pas concernés.
          {replaced && ' La charge déjà planifiée des couples à refaire sera remplacée.'}
        </p>
      </form>
    </Modal>
  )
}

/**
 * Mode de répartition d'une ligne de charge, présélectionné sur le mode du rôle
 * (⚙ Paramètres). Choisir le mode du rôle n'enregistre pas de mode propre (null) :
 * la ligne suit alors les changements du paramètre.
 */
function StrategySelect({
  chosen,
  roleStrategy,
  ariaLabel,
  disabled,
  onChange,
}: {
  chosen: Strategy | null
  roleStrategy: Strategy
  ariaLabel: string
  disabled?: boolean
  onChange: (s: Strategy | null) => void
}) {
  const value = chosen ?? roleStrategy
  return (
    <select
      className={`field boxed${value !== roleStrategy ? ' chosen' : ''}`}
      value={value}
      disabled={disabled}
      aria-label={ariaLabel}
      title={value !== roleStrategy ? 'Différent du mode du rôle défini dans les Paramètres' : 'Mode du rôle défini dans les Paramètres'}
      onChange={(e) => {
        const s = e.target.value as Strategy
        onChange(s === roleStrategy ? null : s)
      }}
    >
      {STRATEGIES.map((x) => (
        <option key={x.value} value={x.value} title={x.hint}>
          {x.label}
        </option>
      ))}
    </select>
  )
}
