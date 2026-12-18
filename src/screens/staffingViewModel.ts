/**
 * Agrégats par jour du calendrier de Staffing (cases, lignes de groupe, reste à pourvoir),
 * tirés des données du projet en mémoire.
 *
 * Une saisie ne touche que quelques journées : quand le projet en mémoire dit quelles
 * lignes de staffing ont été retirées et ajoutées (`staffedDeltaOf`), le modèle part du
 * précédent et ne refait que les journées et les ressources génériques touchées, au lieu
 * de tout reparcourir (docs/PERF.md, lot D). Le résultat est le même que le calcul complet
 * (vérifié par staffingViewModel.test.ts).
 */
import { staffedDeltaOf, type PrestationInfo, type StaffingData } from '../data'
import { isActualDay, type WeekState } from '../domain/actuals'
import { mondayOf, type IsoDate } from '../domain/dates'

type StaffedRow = StaffingData['staffed'][number]
type PlannedRow = StaffingData['planned'][number]
type Resource = StaffingData['resources'][number]

const addTo = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v)
const addPart = (m: Map<string, Map<string, number>>, k: string, p: string, v: number) => {
  const parts = m.get(k) ?? new Map<string, number>()
  parts.set(p, (parts.get(p) ?? 0) + v)
  m.set(k, parts)
}
/** Retire `v` d'un total ; un total revenu à zéro disparaît, comme s'il n'avait jamais été compté. */
const takeFrom = (m: Map<string, number>, k: string, v: number) => {
  const left = (m.get(k) ?? 0) - v
  if (Math.abs(left) < 1e-9) m.delete(k)
  else m.set(k, left)
}

// ───────────── Plan de référence ─────────────

/** Ce qui ne dépend que du plan de référence : prévu par rôle, prestation et phase, arrivée et sortie des ressources. */
export function buildPlanPart(
  planned: StaffingData['planned'],
  lines: StaffingData['lines'],
  prestaById: Map<string, PrestationInfo>,
  resById: Map<string, Resource>,
  inRef: Set<string>,
) {
  const rolePlan = new Map<string, number>() // rôle|date
  const span = new Map<string, { first: IsoDate; last: IsoDate }>() // générique : arrivée, sortie
  const prestaPlan = new Map<string, number>() // prestation|date
  const plannedOf = new Map<string, PlannedRow[]>() // générique → ses lignes, dans l'ordre du plan
  for (const p of planned) {
    const g = resById.get(p.generic_resource_id)
    if (!g) continue
    const sp = span.get(g.id)
    span.set(g.id, { first: !sp || p.date < sp.first ? p.date : sp.first, last: !sp || p.date > sp.last ? p.date : sp.last })
    addTo(rolePlan, `${g.role_id}|${p.date}`, p.days)
    addTo(prestaPlan, `${p.prestation_id}|${p.date}`, p.days)
    addTo(prestaPlan, `${prestaById.get(p.prestation_id)?.phase_id}|${p.date}`, p.days) // total de la phase
    const list = plannedOf.get(g.id)
    if (list) list.push(p)
    else plannedOf.set(g.id, [p])
  }
  const rolePhasePlan = new Map<string, number>()
  for (const l of lines) {
    if (!inRef.has(l.prestation_id)) continue
    addTo(rolePhasePlan, `${l.role_id}|${prestaById.get(l.prestation_id)?.phase_id}`, l.days)
  }
  return { rolePlan, span, prestaPlan, rolePhasePlan, plannedOf }
}
export type PlanPart = ReturnType<typeof buildPlanPart>

// ───────────── Staffing et réalisé ─────────────

type StaffedInputs = {
  staffed: StaffingData['staffed']
  actual: StaffingData['actual']
  weeks: StaffingData['weeks']
  prestaById: Map<string, PrestationInfo>
  roleOfPerson: Map<string, string>
  frontier: IsoDate
}

export type StaffedPart = {
  staffedParts: Map<string, Map<string, number>> // personne|date → prestation → j affichés
  rawParts: Map<string, Map<string, number>> // personne|date → prestation → j staffés
  weekState: Map<string, WeekState> // personne|lundi
  covered: Map<string, number> // générique|date|prestation → j
  covers: Map<string, Set<string>> // personne|date → ressources couvertes
  roleStaffed: Map<string, number> // rôle|date
  rolePhaseStaffed: Map<string, number> // rôle|phase
  prestaStaffed: Map<string, number> // prestation|date (et phase|date)
  personPresta: Set<string> // personne|prestation (chargée au moins un jour)
  /** Ce qui a changé depuis le modèle précédent ; null : tout est à reprendre. */
  touched: Touched | null
}
export type Touched = { persons: Set<string>; generics: Set<string> }

/** Détail interne gardé pour la mise à jour suivante (non exposé au rendu). */
type StaffedState = {
  inputs: StaffedInputs
  part: StaffedPart
  rowsOf: Map<string, StaffedRow[]> // personne|date → lignes de staffing, dans l'ordre
  personPrestaCount: Map<string, number>
  /** Modèle dont celui-ci a été déduit (mise à jour), sinon null (calcul complet). */
  previous: StaffedPart | null
}
const staffedStates = new WeakMap<StaffedPart, StaffedState>()
/** Dernier modèle calculé pour chaque tableau de staffing (le précédent d'une saisie s'y retrouve). */
const partOfRows = new WeakMap<StaffingData['staffed'], StaffedPart>()

function weekStateOf(weeks: StaffingData['weeks']) {
  return new Map<string, WeekState>(weeks.map((w) => [`${w.person_id}|${w.week_start}`, 'entered']))
}

function shownOf(inputs: StaffedInputs, weekState: Map<string, WeekState>) {
  const mondays = new Map<IsoDate, IsoDate>()
  const monday = (d: IsoDate) => {
    let m = mondays.get(d)
    if (m === undefined) mondays.set(d, (m = mondayOf(d)))
    return m
  }
  // Une semaine passée saisie montre le réalisé ; sinon (proposée, ou pas encore terminée), le staffing.
  return (personId: string, d: IsoDate) => isActualDay(d, inputs.frontier) && weekState.has(`${personId}|${monday(d)}`)
}

/** Charge affichée par personne, rôle, prestation ; couverture des ressources (calcul complet). */
export function buildStaffedPart(inputs: StaffedInputs): StaffedPart {
  const { staffed, actual, prestaById, roleOfPerson } = inputs
  const weekState = weekStateOf(inputs.weeks)
  const showsActual = shownOf(inputs, weekState)
  const rawParts = new Map<string, Map<string, number>>()
  const staffedParts = new Map<string, Map<string, number>>()
  const covered = new Map<string, number>()
  const covers = new Map<string, Set<string>>()
  const roleStaffed = new Map<string, number>()
  const rolePhaseStaffed = new Map<string, number>()
  const prestaStaffed = new Map<string, number>()
  const personPresta = new Set<string>()
  const personPrestaCount = new Map<string, number>()
  const rowsOf = new Map<string, StaffedRow[]>()
  const shown = (personId: string, prestationId: string, date: IsoDate, days: number) => {
    const role = roleOfPerson.get(personId)
    addPart(staffedParts, `${personId}|${date}`, prestationId, days)
    if (role) addTo(roleStaffed, `${role}|${date}`, days)
    addTo(prestaStaffed, `${prestationId}|${date}`, days)
    addTo(prestaStaffed, `${prestaById.get(prestationId)?.phase_id}|${date}`, days) // total de la phase
    const pp = `${personId}|${prestationId}`
    personPresta.add(pp)
    addTo(personPrestaCount, pp, 1)
  }
  for (const s of staffed) {
    const k = `${s.person_id}|${s.date}`
    if (s.generic_resource_id) {
      addTo(covered, `${s.generic_resource_id}|${s.date}|${s.prestation_id}`, s.days)
      covers.set(k, (covers.get(k) ?? new Set()).add(s.generic_resource_id))
    }
    const role = roleOfPerson.get(s.person_id)
    if (role) addTo(rolePhaseStaffed, `${role}|${prestaById.get(s.prestation_id)?.phase_id}`, s.days)
    addPart(rawParts, k, s.prestation_id, s.days)
    const list = rowsOf.get(k)
    if (list) list.push(s)
    else rowsOf.set(k, [s])
    if (!showsActual(s.person_id, s.date)) shown(s.person_id, s.prestation_id, s.date, s.days)
  }
  for (const a of actual) {
    if (showsActual(a.person_id, a.date)) shown(a.person_id, a.prestation_id, a.date, a.days)
  }
  const part: StaffedPart = {
    staffedParts,
    rawParts,
    weekState,
    covered,
    covers,
    roleStaffed,
    rolePhaseStaffed,
    prestaStaffed,
    personPresta,
    touched: null,
  }
  staffedStates.set(part, { inputs, part, rowsOf, personPrestaCount, previous: null })
  return part
}

/**
 * Charge affichée après une saisie : part du modèle précédent quand seules des lignes de
 * staffing ont changé (le réalisé, les semaines saisies et le reste sont les mêmes),
 * sinon calcul complet.
 */
export function staffedPartFor(inputs: StaffedInputs): StaffedPart {
  const delta = staffedDeltaOf(inputs.staffed)
  const previous = delta && partOfRows.get(delta.from)
  const prev = previous && staffedStates.get(previous)
  const part =
    !delta ||
    !prev ||
    inputs.actual !== prev.inputs.actual ||
    inputs.weeks !== prev.inputs.weeks ||
    inputs.prestaById !== prev.inputs.prestaById ||
    inputs.roleOfPerson !== prev.inputs.roleOfPerson ||
    inputs.frontier !== prev.inputs.frontier
      ? buildStaffedPart(inputs)
      : updateStaffedPart(inputs, prev, delta.removed, delta.added)
  partOfRows.set(inputs.staffed, part)
  return part
}

function updateStaffedPart(inputs: StaffedInputs, prev: StaffedState, removed: readonly StaffedRow[], added: readonly StaffedRow[]): StaffedPart {
  const { prestaById, roleOfPerson } = inputs
  const p = prev.part
  // Copies : le modèle précédent reste intact (React peut encore l'afficher).
  const staffedParts = new Map(p.staffedParts)
  const rawParts = new Map(p.rawParts)
  const covered = new Map(p.covered)
  const covers = new Map(p.covers)
  const roleStaffed = new Map(p.roleStaffed)
  const rolePhaseStaffed = new Map(p.rolePhaseStaffed)
  const prestaStaffed = new Map(p.prestaStaffed)
  const personPresta = new Set(p.personPresta)
  const personPrestaCount = new Map(prev.personPrestaCount)
  const rowsOf = new Map(prev.rowsOf)
  const showsActual = shownOf(inputs, p.weekState)
  const touched: Touched = { persons: new Set(), generics: new Set() }
  const keys = new Set<string>()

  const count = (s: StaffedRow, sign: 1 | -1) => {
    const k = `${s.person_id}|${s.date}`
    keys.add(k)
    touched.persons.add(s.person_id)
    if (s.generic_resource_id) {
      touched.generics.add(s.generic_resource_id)
      const ck = `${s.generic_resource_id}|${s.date}|${s.prestation_id}`
      if (sign > 0) addTo(covered, ck, s.days)
      else takeFrom(covered, ck, s.days)
    }
    const role = roleOfPerson.get(s.person_id)
    const phase = prestaById.get(s.prestation_id)?.phase_id
    if (role) {
      if (sign > 0) addTo(rolePhaseStaffed, `${role}|${phase}`, s.days)
      else takeFrom(rolePhaseStaffed, `${role}|${phase}`, s.days)
    }
    if (showsActual(s.person_id, s.date)) return // le réalisé fait foi ce jour-là : l'affiché ne change pas
    const move = sign > 0 ? addTo : takeFrom
    if (role) move(roleStaffed, `${role}|${s.date}`, s.days)
    move(prestaStaffed, `${s.prestation_id}|${s.date}`, s.days)
    move(prestaStaffed, `${phase}|${s.date}`, s.days)
    const pp = `${s.person_id}|${s.prestation_id}`
    const n = (personPrestaCount.get(pp) ?? 0) + sign
    if (n > 0) {
      personPrestaCount.set(pp, n)
      personPresta.add(pp)
    } else {
      personPrestaCount.delete(pp)
      personPresta.delete(pp)
    }
  }
  for (const s of removed) count(s, -1)
  for (const s of added) count(s, 1)

  // Journées touchées : leurs détails par prestation sont refaits à partir de leurs lignes, dans l'ordre.
  const addedOf = new Map<string, StaffedRow[]>()
  for (const s of added) {
    const k = `${s.person_id}|${s.date}`
    const list = addedOf.get(k)
    if (list) list.push(s)
    else addedOf.set(k, [s])
  }
  const removedSet = new Set(removed)
  for (const k of keys) {
    const rows = (prev.rowsOf.get(k) ?? []).filter((s) => !removedSet.has(s)).concat(addedOf.get(k) ?? [])
    if (rows.length) rowsOf.set(k, rows)
    else rowsOf.delete(k)
    const raw = new Map<string, number>()
    const cov = new Set<string>()
    for (const s of rows) {
      raw.set(s.prestation_id, (raw.get(s.prestation_id) ?? 0) + s.days)
      if (s.generic_resource_id) cov.add(s.generic_resource_id)
    }
    if (raw.size) rawParts.set(k, raw)
    else rawParts.delete(k)
    if (cov.size) covers.set(k, cov)
    else covers.delete(k)
    const [personId, date] = k.split('|')
    if (showsActual(personId, date)) continue
    if (raw.size) staffedParts.set(k, new Map(raw))
    else staffedParts.delete(k)
  }

  const part: StaffedPart = {
    staffedParts,
    rawParts,
    weekState: p.weekState,
    covered,
    covers,
    roleStaffed,
    rolePhaseStaffed,
    prestaStaffed,
    personPresta,
    touched,
  }
  staffedStates.set(part, { inputs, part, rowsOf, personPrestaCount, previous: p })
  // Un seul niveau de précédent : la chaîne des modèles ne s'allonge pas à chaque saisie.
  prev.previous = null
  return part
}

/** Modèle dont `part` a été déduit par une saisie (undefined : calcul complet). */
export const previousPart = (part: StaffedPart): StaffedPart | undefined => staffedStates.get(part)?.previous ?? undefined

// ───────────── Reste à pourvoir ─────────────

export type RemainingPart = {
  remaining: Map<string, number> // générique|date
  remainingTotal: Map<string, number> // générique
  remainingParts: Map<string, Map<string, number>> // générique|date → prestation → j
  remainingByPresta: Map<string, number> // générique|prestation
}
/** Reste à pourvoir calculé pour chaque modèle de staffing (et le plan dont il part). */
const remainingOf = new WeakMap<StaffedPart, { planPart: PlanPart; remaining: RemainingPart }>()

/** Ajoute ce qui reste à pourvoir sur une ligne du plan. */
function addLeft(r: RemainingPart, p: PlannedRow, covered: Map<string, number>) {
  const g = p.generic_resource_id
  const left = p.days - (covered.get(`${g}|${p.date}|${p.prestation_id}`) ?? 0)
  if (left > 0.001) {
    addTo(r.remaining, `${g}|${p.date}`, left)
    addTo(r.remainingTotal, g, left)
    addPart(r.remainingParts, `${g}|${p.date}`, p.prestation_id, left)
    addTo(r.remainingByPresta, `${g}|${p.prestation_id}`, left)
  }
}

/** Reste à pourvoir des ressources génériques : plan de référence moins ce que les personnes couvrent (calcul complet). */
export function buildRemaining(planned: StaffingData['planned'], planPart: PlanPart, staffedPart: StaffedPart): RemainingPart {
  const r: RemainingPart = { remaining: new Map(), remainingTotal: new Map(), remainingParts: new Map(), remainingByPresta: new Map() }
  for (const p of planned) {
    if (!planPart.plannedOf.has(p.generic_resource_id)) continue
    addLeft(r, p, staffedPart.covered)
  }
  return r
}

/**
 * Reste à pourvoir après une saisie : seules les ressources génériques dont la couverture
 * a changé sont refaites (toutes leurs lignes, dans l'ordre du plan).
 */
export function remainingFor(planned: StaffingData['planned'], planPart: PlanPart, staffedPart: StaffedPart): RemainingPart {
  const before = staffedStates.get(staffedPart)?.previous
  const prev = before && remainingOf.get(before)
  const touched = staffedPart.touched
  const r =
    prev && touched && prev.planPart === planPart
      ? updateRemaining(prev.remaining, planPart, staffedPart, touched)
      : buildRemaining(planned, planPart, staffedPart)
  remainingOf.set(staffedPart, { planPart, remaining: r })
  return r
}

function updateRemaining(previous: RemainingPart, planPart: PlanPart, staffedPart: StaffedPart, touched: Touched): RemainingPart {
  const r: RemainingPart = {
    remaining: new Map(previous.remaining),
    remainingTotal: new Map(previous.remainingTotal),
    remainingParts: new Map(previous.remainingParts),
    remainingByPresta: new Map(previous.remainingByPresta),
  }
  for (const g of touched.generics) {
    const rows = planPart.plannedOf.get(g)
    if (!rows) continue
    r.remainingTotal.delete(g)
    for (const p of rows) {
      r.remaining.delete(`${g}|${p.date}`)
      r.remainingParts.delete(`${g}|${p.date}`)
      r.remainingByPresta.delete(`${g}|${p.prestation_id}`)
    }
    for (const p of rows) addLeft(r, p, staffedPart.covered)
  }
  return r
}
