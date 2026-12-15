import { Fragment, useMemo, useState, type MouseEvent } from 'react'
import {
  assignGeneric,
  getProjectSettings,
  getStaffing,
  listHolidayOverrides,
  listPrestations,
  NeedPrestationError,
  pasteActualCells,
  pasteStaffedCells,
  resetWeekToStaffing,
  restoreActualCells,
  restoreStaffedCells,
  restoreStaffedLeave,
  setActualDay,
  setStaffedCell,
  setStaffedLeave,
  staffPeriod,
  setActualCheckedUntil,
  type ActualSnapshot,
  type Member,
  type PrestationInfo,
  type ProjectSettings,
  type LeaveSnapshot,
  type StaffedSnapshot,
  type StaffingData,
} from '../data'
import { isActualDay, uncheckedWeeks, type WeekState } from '../domain/actuals'
import { addDays, fmtShort, mondayOf, type IsoDate } from '../domain/dates'
import { ExtraCostsModal } from './ExtraCostsModal'
import { StaffingDetail, type DetailTarget } from './StaffingDetail'
import { holidaySet, workingDays } from '../domain/holidays'
import { bucketsOf, type Scale } from '../domain/staffing'
import { parseNum, showToast } from '../ui/actions'
import { CalendarHead, CalendarNav, GroupingToggle } from '../ui/calendar'
import { Hint } from '../ui/components'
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
/** Saisie de réalisé en attente du choix de la prestation (réalisé hors staffing). */
type AskPresta = { member: Member; date: IsoDate; days: number; prestationId: string }
type MenuItem = { label: string; onClick: () => void; hint?: string }
type MenuState = { x: number; y: number; title: string; items: MenuItem[] }
/** Instantané pour Ctrl + Z : staffing ou réalisé, selon le côté de la frontière. */
type Snap = { staffed: StaffedSnapshot } | { actual: ActualSnapshot } | { leave: LeaveSnapshot }

const CROSSING = 'La sélection chevauche le réalisé et le staffing : agissez sur l’un ou l’autre.'
const STATE_LABEL: Record<WeekState, string> = {
  suggested: 'proposé (staffing)',
  entered: 'saisi',
}
type PeriodForm = { personId: string; prestationId: string; from: IsoDate; to: IsoDate; perDay: string }

function StaffingView({ projectId, focus, settings, prestations, staffing, holidays }: ViewProps) {
  const { project, phases, sprints, members } = settings
  const { start, setStart, days, today, setWeeks } = useCalendarWindow(project, focus)
  const [scale, setScale] = useState<Scale>('day')
  const [roleFilter, setFilter] = useState('')
  const [grouping, setGrouping] = useGrouping()
  // Le filtre par prestation n'existe qu'en regroupement par rôle (par prestation, chaque groupe en tient lieu).
  const filter = grouping === 'role' ? roleFilter : ''
  const [editing, setEditing] = useState<string | null>(null)
  const [editInit, setEditInit] = useState<string | undefined>(undefined)
  const [saving, setSaving] = useState(0)
  const [lastImputation, setLastImputation] = useState<Map<string, string>>(new Map())
  const [assigning, setAssigning] = useState<Assigning | null>(null)
  const [period, setPeriod] = useState<PeriodForm | null>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [askPresta, setAskPresta] = useState<AskPresta | null>(null)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [costsOpen, setCostsOpen] = useState(false)
  /** Volet de détail : personne ou ressource générique (ids, pour suivre les rechargements). */
  const [detail, setDetail] = useState<{ kind: 'person' | 'generic'; id: string } | null>(null)
  /** Personnes ajoutées à la main sous une prestation (réalisé hors staffing). */
  const [extraPeople, setExtraPeople] = useState<Map<string, Set<string>>>(new Map())
  // Frontière (SPEC §3.5, 1.6) : avant le lundi de la semaine en cours, réalisé ; ensuite, staffing.
  const frontier = mondayOf(today)
  const isPast = (d: IsoDate) => isActualDay(d, frontier)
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
    const addPart = (m: Map<string, Map<string, number>>, k: string, p: string, v: number) => {
      const parts = m.get(k) ?? new Map<string, number>()
      parts.set(p, (parts.get(p) ?? 0) + v)
      m.set(k, parts)
    }
    // État des semaines de réalisé : personne|lundi.
    const weekState = new Map<string, WeekState>(
      staffing.weeks.map((w) => [`${w.person_id}|${w.week_start}`, 'entered']),
    )
    // Une semaine passée saisie montre le réalisé ; sinon (proposée, ou pas encore terminée), le staffing.
    const showsActual = (personId: string, d: IsoDate) =>
      isActualDay(d, frontier) && weekState.has(`${personId}|${mondayOf(d)}`)
    const rawParts = new Map<string, Map<string, number>>() // personne|date → prestation → j staffés
    const staffedParts = new Map<string, Map<string, number>>() // personne|date → prestation → j affichés
    const covered = new Map<string, number>() // générique|date|prestation → j
    const covers = new Map<string, Set<string>>() // personne|date → ressources couvertes
    const roleStaffed = new Map<string, number>() // rôle|date
    const rolePhaseStaffed = new Map<string, number>() // rôle|phase
    const prestaStaffed = new Map<string, number>() // prestation|date
    const personPresta = new Set<string>() // personne|prestation (chargée au moins un jour)
    const allParts = new Map<string, Map<string, number>>() // personne|date → prestation → j affichés, sans filtre
    const shown = (personId: string, prestationId: string, date: IsoDate, days: number) => {
      addPart(allParts, `${personId}|${date}`, prestationId, days)
      if (!keep(prestationId)) return
      const role = roleOfPerson.get(personId)
      addPart(staffedParts, `${personId}|${date}`, prestationId, days)
      if (role) add(roleStaffed, `${role}|${date}`, days)
      add(prestaStaffed, `${prestationId}|${date}`, days)
      add(prestaStaffed, `${prestaById.get(prestationId)?.phase_id}|${date}`, days) // total de la phase
      personPresta.add(`${personId}|${prestationId}`)
    }
    for (const s of staffing.staffed) {
      if (s.generic_resource_id) {
        add(covered, `${s.generic_resource_id}|${s.date}|${s.prestation_id}`, s.days)
        const k = `${s.person_id}|${s.date}`
        covers.set(k, (covers.get(k) ?? new Set()).add(s.generic_resource_id))
      }
      const role = roleOfPerson.get(s.person_id)
      if (role) add(rolePhaseStaffed, `${role}|${prestaById.get(s.prestation_id)?.phase_id}`, s.days)
      if (keep(s.prestation_id)) addPart(rawParts, `${s.person_id}|${s.date}`, s.prestation_id, s.days)
      if (!showsActual(s.person_id, s.date)) shown(s.person_id, s.prestation_id, s.date, s.days)
    }
    for (const a of staffing.actual) {
      if (showsActual(a.person_id, a.date)) shown(a.person_id, a.prestation_id, a.date, a.days)
    }
    const rolePlan = new Map<string, number>() // rôle|date
    const remaining = new Map<string, number>() // générique|date
    const remainingTotal = new Map<string, number>() // générique
    const span = new Map<string, { first: IsoDate; last: IsoDate }>() // générique : arrivée, sortie
    const prestaPlan = new Map<string, number>() // prestation|date
    const remainingParts = new Map<string, Map<string, number>>() // générique|date → prestation → j
    const remainingByPresta = new Map<string, number>() // générique|prestation
    const allRemainingParts = new Map<string, Map<string, number>>() // générique|date → prestation → j, sans filtre
    for (const p of staffing.planned) {
      const g = resById.get(p.generic_resource_id)
      if (!g) continue
      const sp = span.get(g.id)
      span.set(g.id, { first: !sp || p.date < sp.first ? p.date : sp.first, last: !sp || p.date > sp.last ? p.date : sp.last })
      const left = p.days - (covered.get(`${g.id}|${p.date}|${p.prestation_id}`) ?? 0)
      if (left > 0.001) addPart(allRemainingParts, `${g.id}|${p.date}`, p.prestation_id, left)
      if (!keep(p.prestation_id)) continue
      add(rolePlan, `${g.role_id}|${p.date}`, p.days)
      add(prestaPlan, `${p.prestation_id}|${p.date}`, p.days)
      add(prestaPlan, `${prestaById.get(p.prestation_id)?.phase_id}|${p.date}`, p.days) // total de la phase
      if (left > 0.001) {
        add(remaining, `${g.id}|${p.date}`, left)
        add(remainingTotal, g.id, left)
        const parts = remainingParts.get(`${g.id}|${p.date}`) ?? new Map<string, number>()
        parts.set(p.prestation_id, (parts.get(p.prestation_id) ?? 0) + left)
        remainingParts.set(`${g.id}|${p.date}`, parts)
        add(remainingByPresta, `${g.id}|${p.prestation_id}`, left)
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
      allParts,
      rawParts,
      weekState,
      covers,
      roleStaffed,
      rolePlan,
      remaining,
      remainingTotal,
      span,
      rolePhasePlan,
      rolePhaseStaffed,
      prestaPlan,
      prestaStaffed,
      personPresta,
      remainingParts,
      remainingByPresta,
      allRemainingParts,
      timeOff,
      elsewhere,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staffing, filter, prestaById, resById, roleOfPerson, inRef, frontier])

  /** Charge affichée : réalisé sur une semaine passée saisie ou validée, staffing sinon. */
  const staffedOn = (personId: string, d: IsoDate, scope: string | null = null) => {
    const parts = model.staffedParts.get(`${personId}|${d}`)
    return scope ? (parts?.get(scope) ?? 0) : [...(parts?.values() ?? [])].reduce((a, b) => a + b, 0)
  }
  /** Charge staffée (repère du réalisé). */
  const rawStaffedOn = (personId: string, d: IsoDate, scope: string | null = null) => {
    const parts = model.rawParts.get(`${personId}|${d}`)
    return scope ? (parts?.get(scope) ?? 0) : [...(parts?.values() ?? [])].reduce((a, b) => a + b, 0)
  }
  const weekStateOf = (personId: string, d: IsoDate): WeekState => model.weekState.get(`${personId}|${mondayOf(d)}`) ?? 'suggested'
  const remainingOn = (genericId: string, d: IsoDate, scope: string | null = null) =>
    scope ? (model.remainingParts.get(`${genericId}|${d}`)?.get(scope) ?? 0) : (model.remaining.get(`${genericId}|${d}`) ?? 0)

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

  // Regroupement par prestation : prestations de la référence, dans l'ordre des phases. Dans chacune :
  // les personnes staffées dessus ou dont le rôle y a une ligne de charge, puis le reste à pourvoir.
  const roleOrder = new Map(settings.roles.map((r, i) => [r.role.id, i]))
  const roleById = new Map(settings.roles.map((r) => [r.role.id, r.role]))
  const prestaGroups = phases.flatMap((ph) =>
    prestations
      .filter((p) => p.phase_id === ph.id && inRef.has(p.id) && keep(p.id))
      .map((p) => {
        const roleIds = new Set(staffing.lines.filter((l) => l.prestation_id === p.id && l.days > 0).map((l) => l.role_id))
        return {
          presta: p,
          phase: ph,
          people: members
            .filter(
              (m) =>
                model.personPresta.has(`${m.person.id}|${p.id}`) ||
                roleIds.has(m.role_id) ||
                !!extraPeople.get(p.id)?.has(m.person.id),
            )
            .sort((a, b) => (roleOrder.get(a.role_id) ?? 0) - (roleOrder.get(b.role_id) ?? 0) || name(a).localeCompare(name(b))),
          generics: staffing.resources
            // À l'échelle Jour : seulement ce qui reste à pourvoir dans les semaines affichées.
            .filter((g) =>
              scale === 'day'
                ? days.some((d) => remainingOn(g.id, d, p.id) > 0.001)
                : (model.remainingByPresta.get(`${g.id}|${p.id}`) ?? 0) > 0.001,
            )
            .sort((a, b) => (roleOrder.get(a.role_id) ?? 0) - (roleOrder.get(b.role_id) ?? 0) || a.rank - b.rank),
        }
      }),
  )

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

  /** Écriture sans message de retour (réalisé, date de vérification). */
  const run = (p: Promise<unknown>, done?: string) => write(p.then(() => done ?? ''), (msg) => msg && showToast(msg))

  /** Saisie d'un jour de réalisé ; demande la prestation s'il n'y a ni réalisé ni staffing à reprendre. */
  const commitActual = async (m: Member, d: IsoDate, v: number, prestationId: string | null) => {
    setSaving((n) => n + 1)
    try {
      await setActualDay(projectId, m.person.id, d, v, prestationId)
      return true
    } catch (e) {
      if (e instanceof NeedPrestationError) setAskPresta({ member: m, date: d, days: v, prestationId: '' })
      else showToast(friendlyError(e), 'error')
      return false
    } finally {
      setSaving((n) => n - 1)
    }
  }

  const commit = (m: Member, d: IsoDate, raw: string, scope: string | null = null) => {
    setEditing(null)
    setEditInit(undefined)
    setTimeout(() => sel.wrapRef.current?.focus({ preventScroll: true }))
    // « C » = 1 j de congé, « 0,5C » = 0,5 j, « 0C » retire le congé : sur la sélection, annulable par Ctrl + Z.
    const leave = /^\s*(\d+(?:[.,]\d+)?)?\s*c\s*$/i.exec(raw)
    if (leave) {
      const off = leave[1] ? parseNum(leave[1]) : 1
      if (!Number.isFinite(off) || off < 0 || off > 1 || off * 4 !== Math.trunc(off * 4)) {
        showToast('Congé au pas de 0,25 j, entre 0 et 1 (ex. « C », « 0,5C » ; « 0C » le retire).', 'error')
        return
      }
      void clip.markAbsence(off)
      return
    }
    const v = raw.trim() === '' ? 0 : parseNum(raw)
    if (!Number.isFinite(v) || v < 0 || v > 1 || v * 4 !== Math.trunc(v * 4)) {
      showToast('Charge au pas de 0,25 j, entre 0 et 1.', 'error')
      return
    }
    const parts = model.staffedParts.get(`${m.person.id}|${d}`)
    const only = scope ?? filter
    const current = only ? (parts?.get(only) ?? 0) : staffedOn(m.person.id, d)
    if (Math.abs(current - v) < 0.001) return
    if (isPast(d)) {
      void commitActual(m, d, v, only || null)
      return
    }
    void write(setStaffedCell(projectId, m.person.id, d, v, only || null), (msg) => {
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

  // ── Réalisé vérifié jusqu'au (SPEC 1.7) : repère indicatif, sans effet sur les calculs ──
  const checked = project.actual_checked_until
  /** Jour passé non vérifié (après la date « vérifié jusqu'au », ou toutes sans date). */
  const isUnchecked = (d: IsoDate) => isPast(d) && (!checked || d > checked)
  const unchecked = uncheckedWeeks(project.start_date, today, checked)
  const setChecked = (date: IsoDate | null) =>
    void run(
      setActualCheckedUntil(projectId, date),
      date ? `Réalisé vérifié jusqu’au ${fmtShort(date)}.` : 'Date de vérification effacée.',
    )
  const openMenu = (e: MouseEvent, title: string, items: MenuItem[]) => {
    e.preventDefault()
    e.stopPropagation()
    if (items.length) setMenu({ x: e.clientX, y: e.clientY, title, items })
  }
  const openPersonMenu = (e: MouseEvent, m: Member, d: IsoDate) => {
    const monday = mondayOf(d)
    const state = weekStateOf(m.person.id, d)
    const pid = m.person.id
    const items: MenuItem[] =
      state === 'entered'
        ? [
            {
              label: 'Revenir au staffing',
              hint: 'Abandonne la saisie de la semaine : le staffing est de nouveau proposé.',
              onClick: () => void run(resetWeekToStaffing(projectId, pid, monday), 'Saisie abandonnée : retour au staffing.'),
            },
          ]
        : []
    openMenu(e, `${name(m)} · semaine du ${fmtShort(monday)} (${STATE_LABEL[state]})`, items)
  }

  // ── Sélection, copier-coller, semaine type (SPEC §4.6) ──
  const rowKeys: string[] = []
  if (grouping === 'role') {
    for (const { role } of roles) {
      if (collapsed.has(role.id)) continue
      for (const m of members.filter((x) => x.role_id === role.id)) rowKeys.push(`p:${m.person.id}`)
      for (const g of genericsOf(role.id)) rowKeys.push(`g:${g.id}`)
    }
  } else {
    for (const grp of prestaGroups) {
      if (collapsed.has(grp.phase.id) || collapsed.has(grp.presta.id)) continue
      for (const m of grp.people) rowKeys.push(`p:${m.person.id}@${grp.presta.id}`)
      for (const g of grp.generics) rowKeys.push(`g:${g.id}@${grp.presta.id}`)
    }
  }
  const colKeys = scale === 'day' ? days : (buckets?.periods.map((p) => p.key) ?? [])
  const sel = useGridSelection(rowKeys, colKeys)
  useFitWeeks(sel.wrapRef, setWeeks)
  const dayValue = (row: string, d: IsoDate) => {
    const { kind, id, scope } = parseRowKey(row)
    if (kind === 'r') return model.rolePlan.get(`${id}|${d}`) ?? 0
    if (kind === 's') return model.prestaPlan.get(`${id}|${d}`) ?? 0
    if (kind === 'p') return staffedOn(id, d, scope)
    return remainingOn(id, d, scope)
  }
  const personById = new Map(members.map((m) => [m.person.id, m]))
  const personLabel = (target: string) => {
    const m = personById.get(target.split('@')[0])
    return m ? name(m) : '?'
  }
  const clip = useGridClipboard<Snap>(sel, {
    rows: rowKeys,
    canPaste: scale === 'day',
    // Semaine type : côté staffing seulement.
    repeatable: (dates) => !dates.some(isPast),
    // Un collage ou un effacement reste d'un seul côté de la frontière (SPEC §4.6).
    guard: (dates) => (dates.some(isPast) && !dates.every(isPast) ? CROSSING : null),
    valueOf: (row, col) => (scale === 'day' ? dayValue(row, col) : sumOver(col, (d) => dayValue(row, d))),
    parentOf: (row) => {
      const { kind, id, scope } = parseRowKey(row)
      if (scope && (kind === 'p' || kind === 'g')) return `s:${scope}`
      if (kind === 'p') return `r:${roleOfPerson.get(id)}`
      if (kind === 'g') return `r:${resById.get(id)?.role_id}`
      return undefined
    },
    targetOf: (row) => {
      const { kind, id, scope } = parseRowKey(row)
      return kind === 'p' && scale === 'day' ? (scope ? `${id}@${scope}` : id) : null
    },
    labelOf: personLabel,
    paste: async (cells, dryRun) => {
      // Par prestation, une ligne vaut pour sa prestation : on colle dans une seule à la fois.
      const scopes = new Set(cells.map((c) => c.target.split('@')[1] ?? ''))
      if (scopes.size > 1) throw new Error('Collez dans une seule prestation à la fois.')
      const scope = [...scopes][0] || null
      const past = cells.filter((c) => isPast(c.date)).length
      if (past > 0 && past < cells.length) throw new Error(CROSSING)
      const target = cells.map((c) => ({ personId: c.target.split('@')[0], date: c.date, days: c.days }))
      if (past > 0) {
        const r = await pasteActualCells(projectId, target, scope ?? (filter || null), dryRun)
        return { ...r, snapshot: { actual: r.snapshot } }
      }
      const r = await pasteStaffedCells(projectId, target, scope ?? (filter || null), dryRun)
      return { ...r, snapshot: { staffed: r.snapshot } }
    },
    // Congé de la personne (référentiel, tous projets) ; Suppr n'y touche pas, « 0C » le retire.
    absence: async (cells, off) => {
      const byDay = new Map(cells.map((c) => [`${c.target.split('@')[0]}|${c.date}`, { personId: c.target.split('@')[0], date: c.date }]))
      const r = await setStaffedLeave(projectId, [...byDay.values()], off)
      return { ...r, snapshot: { leave: r.snapshot } }
    },
    restore: (snap) =>
      'leave' in snap
        ? restoreStaffedLeave(projectId, snap.leave)
        : 'actual' in snap
          ? restoreActualCells(projectId, snap.actual)
          : restoreStaffedCells(projectId, snap.staffed),
    edit: (row, col, initial) => {
      if (parseRowKey(row).kind !== 'p' || scale !== 'day' || holidays.has(col)) return
      if (!isPast(col) && !ref) return
      setEditInit(initial)
      setEditing(`${row}|${col}`)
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

  /** Cellules d'une ligne de groupe (rôle ou prestation) : prévu, écart au staffé. */
  const groupCells = (planOf: (d: IsoDate) => number, staffedOf: (d: IsoDate) => number) =>
    scale === 'day'
      ? weeksOf(days).map((w) => {
          const plan = w.days.reduce((t, d) => t + planOf(d), 0)
          const st = w.days.reduce((t, d) => t + staffedOf(d), 0)
          const gap = st - plan
          const off = w.days.every((d) => holidays.has(d))
          return (
            <td
              key={w.monday}
              colSpan={w.days.length}
              onMouseDown={sel.startFree}
              className={`role-week${off ? ' holiday' : ''}${Math.abs(gap) > 0.001 ? ' bad' : ''}`}
              title={`Semaine du ${fmtShort(w.monday)} · prévu ${fmtNum(plan)} j · ${w.monday < frontier ? 'réalisé (saisi ou proposé)' : 'staffé'} ${fmtNum(st)} j`}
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
          const plan = sumOver(p.key, planOf)
          const st = sumOver(p.key, staffedOf)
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
        })

  /** Ligne d'une personne ; `scope` : prestation du groupe (regroupement par prestation). */
  const renderPerson = (m: Member, scope: string | null) => {
    const rowKey = scope ? `p:${m.person.id}@${scope}` : `p:${m.person.id}`
    const open = () => setDetail({ kind: 'person', id: m.person.id })
    const on = detail?.kind === 'person' && detail.id === m.person.id
    return (
      <tr key={rowKey} className={`res-row person-row${on ? ' detail-on' : ''}`}>
        <th
          className="sticky selectable"
          title={m.other_projects.length ? `Aussi sur : ${m.other_projects.join(', ')}` : undefined}
          onClick={(e) => !(e.target as HTMLElement).closest('button') && sel.selectRow(rowKey, e)}
        >
          <span className="res-label">
            {scope && <span className="role-tag">{roleById.get(m.role_id)?.code}</span>}
            <button type="button" className="res-open" title="Détail par projet et par prestation" onClick={open}>
              {name(m)}
            </button>
          </span>
          {!m.person.active && <span className="chip">inactif</span>}
          {m.other_projects.length > 0 && (
            <button type="button" className="elsewhere-tag" title={`Aussi sur : ${m.other_projects.join(', ')} · voir le détail`} onClick={open}>
              +{m.other_projects.length} projet
            </button>
          )}
        </th>
        {scale === 'day'
          ? days.map((d) => {
              const k = `${m.person.id}|${d}`
              const parts = model.staffedParts.get(k)
              const v = staffedOn(m.person.id, d, scope)
              const off = model.timeOff.get(k) ?? 0
              const other = model.elsewhere.get(k) ?? 0
              // Réalisé : semaine terminée ; un congé ne bloque pas (on peut avoir travaillé un jour posé).
              const past = isPast(d)
              const state = past ? weekStateOf(m.person.id, d) : null
              const planned = past ? rawStaffedOn(m.person.id, d, scope) : 0
              const differs = state !== null && state !== 'suggested' && Math.abs(v - planned) > 0.001
              const blocked = holidays.has(d) || (!past && off >= 1)
              const editable = !holidays.has(d) && (past || !!ref)
              const tip = [
                `${name(m)} · ${fmtShort(d)}${state ? ` · réalisé ${STATE_LABEL[state]}` : ''}`,
                ...[...(parts ?? [])].map(([pid, x]) => `${prestaById.get(pid)?.label ?? '?'} : ${fmtNum(x)} j`),
                differs ? `Staffé : ${fmtNum(planned)} j` : '',
                state === 'entered' ? 'Clic droit : revenir au staffing' : '',
                past ? (isUnchecked(d) ? 'Réalisé non vérifié' : 'Réalisé vérifié') : '',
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
                state ? `actual ${state}` : '',
                differs ? 'differs' : '',
                past && isUnchecked(d) ? 'unchecked' : '',
                d === frontier ? 'frontier' : '',
              ]
                .filter(Boolean)
                .join(' ')
              if (editing === `${rowKey}|${d}`) {
                return (
                  <td key={d} className={cls}>
                    <input
                      autoFocus
                      className="cell-input"
                      defaultValue={
                        editInit ?? (v ? fmtNum(v) : '')
                      }
                      aria-label={`${name(m)} ${fmtShort(d)}`}
                      onBlur={(e) => e.currentTarget.dataset.done || commit(m, d, e.target.value, scope)}
                      onKeyDown={(e) => {
                        e.stopPropagation()
                        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                        // Flèche : enregistre la saisie et passe à la cellule voisine (comme dans un tableur).
                        if (e.key.startsWith('Arrow')) {
                          e.preventDefault()
                          e.currentTarget.dataset.done = '1'
                      commit(m, d, e.currentTarget.value, scope)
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
                  onContextMenu={past && !holidays.has(d) ? (e) => openPersonMenu(e, m, d) : undefined}
                >
                  {v > 0 ? fmtNum(v) : holidays.has(d) ? '' : <span className="dot">·</span>}
                </td>
              )
            })
          : buckets!.periods.map((p) => {
              const v = sumOver(p.key, (d) => staffedOn(m.person.id, d, scope))
              return (
                <td
                  key={p.key}
                  className={`cell agg-cell${cellSel(rowKey, p.key)}`}
                  {...cellEvents(rowKey, p.key)}
                >
                  {v ? fmtNum(v) : ''}
                </td>
              )
            })}
      </tr>
    )
  }

  /** Ligne « à pourvoir » d'une ressource générique ; `scope` : prestation du groupe. */
  const renderGeneric = (g: StaffingData['resources'][number], scope: string | null, canAssign: boolean) => {
    const rowKey = scope ? `g:${g.id}@${scope}` : `g:${g.id}`
                      const sp = model.span.get(g.id)
    const on = detail?.kind === 'generic' && detail.id === g.id
    return (
      <tr key={rowKey} className={`res-row generic-row${on ? ' detail-on' : ''}`}>
        <th
          className="sticky selectable"
          onClick={(e) => !(e.target as HTMLElement).closest('button') && sel.selectRow(rowKey, e)}
          title={sp ? `Arrivée ${fmtShort(sp.first)} · sortie ${fmtShort(sp.last)} (plan V${ref?.number})` : undefined}
        >
          <span className="res-label">
            {scope && <span className="role-tag">{roleById.get(g.role_id)?.code}</span>}
            {scope ? (
              g.label
            ) : (
              <button
                type="button"
                className="res-open"
                title="Détail du reste à pourvoir par prestation"
                onClick={() => setDetail({ kind: 'generic', id: g.id })}
              >
                {g.label}
              </button>
            )}
          </span>
          <span className="muted"> à pourvoir {fmtNum((scope ? model.remainingByPresta.get(`${g.id}|${scope}`) : model.remainingTotal.get(g.id)) ?? 0)} j</span>{' '}
          {canAssign && (
            <button type="button" className="btn ghost small" onClick={() => openAssign(g.id)}>
              Affecter…
            </button>
          )}
        </th>
        {scale === 'day'
          ? days.map((d) => {
              const v = remainingOn(g.id, d, scope)
              return (
                <td
                  key={d}
                  className={`cell todo ${dayClass(d)}${cellSel(rowKey, d)}`}
                  {...cellEvents(rowKey, d)}
                  title={v ? `${g.label} · ${fmtShort(d)} : ${fmtNum(v)} j à pourvoir` : undefined}
                >
                  {v > 0 ? fmtNum(v) : ''}
                </td>
              )
            })
          : buckets!.periods.map((p) => {
              const v = sumOver(p.key, (d) => remainingOn(g.id, d, scope))
              return (
                <td
                  key={p.key}
                  className={`cell todo agg-cell${cellSel(rowKey, p.key)}`}
                  {...cellEvents(rowKey, p.key)}
                >
                  {v ? fmtNum(v) : ''}
                </td>
              )
            })}
      </tr>
    )
  }
  const dayClass = (d: IsoDate) => dayClassOf(d, holidays, today)

  // ── Volet de détail (personne ou ressource générique) ──
  const phaseOrder = new Map(phases.map((ph, i) => [ph.id, i]))
  const orderedPrestations = prestations
    .filter((p) => inRef.has(p.id))
    .sort((a, b) => (phaseOrder.get(a.phase_id) ?? 0) - (phaseOrder.get(b.phase_id) ?? 0) || a.sort_order - b.sort_order)
  const roleLines = new Set(staffing.lines.filter((l) => l.days > 0).map((l) => `${l.role_id}|${l.prestation_id}`))
  const detailMember = detail?.kind === 'person' ? personById.get(detail.id) : undefined
  const detailGeneric = detail?.kind === 'generic' && grouping === 'role' ? resById.get(detail.id) : undefined
  const detailTarget: DetailTarget | null = detailMember
    ? { kind: 'person', member: detailMember }
    : detailGeneric
      ? { kind: 'generic', id: detailGeneric.id, label: detailGeneric.label, roleId: detailGeneric.role_id }
      : null

  const colCount = scale === 'day' ? days.length : (buckets?.periods.length ?? 0)
  const showsPast = scale === 'day' && days.some(isPast)

  /**
   * Ligne Réalisé (SPEC 1.7) : deux bandes continues sur les semaines terminées,
   * « ✓ Vérifié » puis « Non vérifié ». Un clic sur une semaine y déplace la limite.
   */
  const actualRow = () => {
    const weeks = weeksOf(days)
    const checkedWeek = (monday: IsoDate) => !!checked && addDays(monday, 4) <= checked
    return (
      <tr className="actual-row">
        <th className="sticky" title="Réalisé des semaines terminées : la saisie si elle existe, sinon le staffing">
          <span className="role-head">
            <strong>Réalisé</strong>
            <span className="muted">vérifié / non vérifié</span>
          </span>
        </th>
        {weeks.map((w, i) => {
          if (w.monday >= frontier)
            return (
              <td key={w.monday} colSpan={w.days.length} className="actual-week future" onMouseDown={sel.startFree}>
                {w.monday === frontier && <span className="muted">Staffing →</span>}
              </td>
            )
          const ok = checkedWeek(w.monday)
          const prev = weeks[i - 1]
          const startsBand = !prev || prev.monday >= frontier || checkedWeek(prev.monday) !== ok
          const friday = addDays(w.monday, 4)
          // Recliquer la dernière semaine vérifiée recule la limite d'une semaine.
          const target = ok && checked === friday ? addDays(friday, -7) : friday
          const next = target < project.start_date ? null : target
          return (
            <td
              key={w.monday}
              colSpan={w.days.length}
              className={`actual-week ${ok ? 'checked' : 'unchecked'}${startsBand ? ' band-start' : ''}`}
              title={
                next
                  ? `Semaine du ${fmtShort(w.monday)} · ${ok ? 'vérifiée' : 'non vérifiée'} — cliquer : vérifié jusqu’au ${fmtShort(next)}`
                  : 'Cliquer : plus aucune semaine vérifiée'
              }
              onClick={() => setChecked(next)}
            >
              {startsBand && <span>{ok ? '✓ Vérifié' : 'Non vérifié'}</span>}
            </td>
          )
        })}
      </tr>
    )
  }

  /** « + Personne » sous une prestation : réalisé hors staffing (regroupement par prestation). */
  const addPersonRow = (prestaId: string, listed: Member[]) => {
    const others = members.filter((m) => !listed.includes(m))
    if (!showsPast || others.length === 0) return null
    return (
      <tr className="res-row add-row">
        <th className="sticky">
          <select
            className="field boxed small"
            value=""
            aria-label="Ajouter une personne pour du réalisé hors staffing"
            onChange={(e) =>
              e.target.value &&
              setExtraPeople((x) => new Map(x).set(prestaId, new Set(x.get(prestaId)).add(e.target.value)))
            }
          >
            <option value="">+ Personne (réalisé hors staffing)</option>
            {others.map((m) => (
              <option key={m.person.id} value={m.person.id}>
                {name(m)}
              </option>
            ))}
          </select>
        </th>
        <td colSpan={colCount} />
      </tr>
    )
  }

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
              Plan <strong>V{ref.number}</strong>
              {ref.label ? ` · ${ref.label}` : ''}{' '}
              <Hint
                title="Plan de référence"
                rules={[
                  `Version de référence du plan, enregistrée le ${fmtShort(ref.saved_at!.slice(0, 10))} : le staffing s'y compare.`,
                  'Elle se modifie dans l’écran Plan de charge.',
                ]}
              />
            </>
          ) : (
            'Aucune version du plan enregistrée'
          )}
        </span>
        <span className="actions">
          <span className={`chip ${unchecked.length ? 'warn' : 'ok'}`} title="Repère indicatif : sans effet sur le consommé ni les alertes">
            {checked ? `Réalisé vérifié jusqu’au ${fmtShort(checked)}` : 'Réalisé non vérifié'}
            {unchecked.length > 0 && ` · ${unchecked.length} semaine${unchecked.length > 1 ? 's' : ''} non vérifiée${unchecked.length > 1 ? 's' : ''}`}
          </span>
          <input
            type="date"
            className="field boxed small"
            aria-label="Réalisé vérifié jusqu’au"
            title="Réalisé vérifié jusqu’au"
            value={checked ?? ''}
            max={addDays(frontier, -1)}
            onChange={(e) => setChecked(e.target.value || null)}
          />
          {checked && (
            <button type="button" className="btn ghost small" onClick={() => setChecked(null)} title="Effacer la date de vérification">
              Effacer
            </button>
          )}
          <button type="button" className="btn small" onClick={() => setCostsOpen(true)} title="Coûts hors équipe réels, en regard du budget">
            Coûts hors équipe
          </button>
          <span className={`chip ${saving ? 'warn' : 'ok'}`} title="Le staffing n'est pas versionné : chaque modification est enregistrée aussitôt.">
            {saving ? 'Enregistrement…' : '✓ Enregistré'}
          </span>
        </span>
      </div>

      {costsOpen && <ExtraCostsModal projectId={projectId} prestations={prestations} onClose={() => setCostsOpen(false)} />}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
      {askPresta && (
        <Modal
          title="Réalisé hors staffing"
          width={460}
          onClose={() => setAskPresta(null)}
          footer={
            <>
              <button type="button" className="btn ghost" onClick={() => setAskPresta(null)}>
                Annuler
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={!askPresta.prestationId}
                onClick={async () => {
                  const a = askPresta
                  setAskPresta(null)
                  await commitActual(a.member, a.date, a.days, a.prestationId)
                }}
              >
                Enregistrer
              </button>
            </>
          }
        >
          <div className="modal-form">
            <p>
              {name(askPresta.member)} n’était pas staffé·e la semaine du {fmtShort(mondayOf(askPresta.date))} : sur quelle prestation
              imputer {fmtNum(askPresta.days)} j le {fmtShort(askPresta.date)} ?
            </p>
            <label>
              Prestation
              <select
                className="field boxed"
                autoFocus
                value={askPresta.prestationId}
                onChange={(e) => setAskPresta({ ...askPresta, prestationId: e.target.value })}
              >
                <option value="">Choisir…</option>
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
          </div>
        </Modal>
      )}

      {!ref && (
        <div className="notice warn">
          ⚠ Le staffing se compare à la dernière version enregistrée du plan de charge. Enregistrez une version dans{' '}
          <a href={`#/p/${projectId}/plan`}>Plan de charge</a> pour savoir quoi staffer.
        </div>
      )}

      <div className="cal-toolbar">
        {scale === 'day' ? (
          <CalendarNav start={start} setStart={setStart} days={days} phases={phases} arrowKeys={sel.cells().length === 0} />
        ) : (
          <span className="muted">Lecture seule : totaux de jours par {scale === 'phase' ? 'phase' : scale}. Cliquer une colonne l'ouvre au jour.</span>
        )}
        <div className="form-row" style={{ gap: 6 }}>
          <GroupingToggle value={grouping} onChange={setGrouping} />
          {grouping === 'role' && <label className="inline">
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
          </label>}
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
          Filtre « {label} »
          <Hint rules={['Les cellules ne montrent que la part de cette prestation.', 'Toute saisie lui est imputée.']} />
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
        <table className={`cal ${scale === 'day' ? '' : 'agg'}${grouping === 'prestation' ? ' by-presta' : ''}`}>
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
            {showsPast && actualRow()}
            {grouping === 'role' && roles.map(({ role }) => {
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
                    {groupCells((d) => model.rolePlan.get(`${role.id}|${d}`) ?? 0, (d) => model.roleStaffed.get(`${role.id}|${d}`) ?? 0)}
                  </tr>
                  {people.map((m) => renderPerson(m, null))}
                  {generics.map((g) => renderGeneric(g, null, people.some((m) => m.person.active)))}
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
            {grouping === 'prestation' &&
              phases.map((ph) => {
                const groups = prestaGroups.filter((g) => g.phase.id === ph.id)
                if (groups.length === 0) return null
                const phaseFolded = collapsed.has(ph.id)
                const people = new Set(groups.flatMap((g) => g.people.map((m) => m.person.id))).size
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
                          <small className="role-count">{people ? `${people} pers.` : 'Personne'}</small>
                        </span>
                      </th>
                      {groupCells((d) => model.prestaPlan.get(`${ph.id}|${d}`) ?? 0, (d) => model.prestaStaffed.get(`${ph.id}|${d}`) ?? 0)}
                    </tr>
                    {!phaseFolded &&
                      groups.map((grp) => {
                const folded = collapsed.has(grp.presta.id)
                const id = grp.presta.id
                return (
                  <Fragment key={id}>
                    <tr className="role-row presta-group">
                      <th className="sticky" title="Plan de charge de la version de référence pour cette prestation (lecture seule)">
                        <span className="role-head">
                          <button
                            type="button"
                            className={`role-fold${folded ? ' folded' : ''}`}
                            title={folded ? 'Déplier' : 'Replier'}
                            aria-expanded={!folded}
                            onClick={(e) => {
                              e.stopPropagation()
                              toggleRole(id)
                            }}
                          >
                            ▾
                          </button>
                          <span className="role-name" title={`${grp.presta.label} · ${grp.phase.name}`}>
                            <strong>{grp.presta.label}</strong>
                          </span>
                          <small className="role-count">{grp.people.length ? `${grp.people.length} pers.` : 'Personne'}</small>
                        </span>
                      </th>
                      {groupCells((d) => model.prestaPlan.get(`${id}|${d}`) ?? 0, (d) => model.prestaStaffed.get(`${id}|${d}`) ?? 0)}
                    </tr>
                    {!folded && grp.people.map((m) => renderPerson(m, id))}
                    {!folded &&
                      grp.generics.map((g) =>
                        renderGeneric(g, id, members.some((m) => m.role_id === g.role_id && m.person.active)),
                      )}
                    {!folded && addPersonRow(id, grp.people)}
                    {!folded && grp.people.length === 0 && grp.generics.length === 0 && !showsPast && (
                      <tr className="res-row">
                        <th className="sticky muted">Personne sur cette prestation</th>
                        <td colSpan={colCount} className="muted" />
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
      <SelectionBar sel={sel} clip={clip} labelOf={personLabel} defaultUntil={defaultRepeatUntil(days[days.length - 1], phases)} />
      {detailTarget && (
        <StaffingDetail
          target={detailTarget}
          projectId={projectId}
          projectName={project.name}
          roleLabel={(id) => {
            const r = roleById.get(id)
            return r ? `${r.code} · ${r.label}` : ''
          }}
          days={days}
          periods={scale === 'day' ? null : (buckets?.periods ?? [])}
          keyOf={(d) => buckets?.keyOf(d) ?? d}
          projectDays={projectDays}
          projectRange={{ from: project.start_date, to: project.end_date }}
          phases={phases}
          prestations={orderedPrestations}
          roleHasLine={(roleId, pid) => roleLines.has(`${roleId}|${pid}`)}
          partsOf={(pid, d) => model.allParts.get(`${pid}|${d}`)}
          remainingOf={(gid, d) => model.allRemainingParts.get(`${gid}|${d}`)}
          timeOffOf={(pid, d) => model.timeOff.get(`${pid}|${d}`) ?? 0}
          dayClass={dayClass}
          holidays={holidays}
          isPast={isPast}
          canEdit={!!ref}
          onCommit={(pid, d, presta, v) =>
            write(setStaffedCell(projectId, pid, d, v, presta), (msg) => {
              const m = personById.get(pid)
              if (msg && m) showToast(`${name(m)}, ${fmtShort(d)} : ${msg}`)
            })
          }
          onAssign={
            detailTarget.kind === 'generic' && members.some((m) => m.role_id === detailTarget.roleId && m.person.active)
              ? () => openAssign(detailTarget.id)
              : undefined
          }
          onClose={() => setDetail(null)}
          wrapRef={sel.wrapRef}
        />
      )}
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
        {showsPast && (
          <>
            <span>
              <i className="sw actual-suggested" /> réalisé proposé (staffing)
            </span>
            <span>
              <i className="sw actual-differs" /> réalisé ≠ staffé
            </span>
            <span>
              <i className="sw actual-unchecked" /> réalisé non vérifié
            </span>
          </>
        )}
        {scale === 'day' ? (
          <span className="muted legend-help">
            Saisie
            <Hint
              up
              title="Saisie"
              rules={[
                'Cliquer-glisser pour sélectionner.',
                'Double-clic, Entrée ou un chiffre pour saisir (0,25 → 1).',
                'Retour arrière retire 0,25 j ; Suppr remet à 0 (le congé reste).',
                '« C » pose 1 j de congé, « 0,5C » une demi-journée, « 0C » retire le congé ; il vaut pour tous les projets de la personne. La charge du projet en trop ce jour-là redevient à pourvoir.',
                'Une saisie reprend d’abord ce qui reste à pourvoir ce jour-là, puis la prestation qui manque le plus.',
                'Semaines terminées : on saisit le réalisé, pré-rempli par le staffing ; clic droit pour revenir au staffing. La ligne Réalisé marque jusqu’où il est vérifié (indicatif) : un clic sur une semaine y place la limite.',
                'Un collage ou un effacement ne peut pas chevaucher le réalisé et le staffing.',
              ]}
            />
          </span>
        ) : (
          <span className="muted">Écart au plan : + en trop, − manquant</span>
        )}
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

/** Menu contextuel (réalisé : revenir au staffing) : se ferme au clic dehors ou par Échap. */
function ContextMenu({ menu, onClose }: { menu: MenuState; onClose: () => void }) {
  return (
    <div className="ctx-backdrop" onMouseDown={onClose} onContextMenu={(e) => (e.preventDefault(), onClose())}>
      <div
        className="ctx-menu"
        role="menu"
        style={{ left: Math.min(menu.x, window.innerWidth - 280), top: Math.min(menu.y, window.innerHeight - 160) }}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <div className="ctx-title">{menu.title}</div>
        {menu.items.map((it, i) => (
          <button
            key={it.label}
            type="button"
            role="menuitem"
            autoFocus={i === 0}
            title={it.hint}
            onClick={() => {
              onClose()
              it.onClick()
            }}
          >
            {it.label}
          </button>
        ))}
      </div>
    </div>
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
