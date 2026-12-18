/**
 * Règles d'écriture du Staffing (SPEC §3.4, §4.4, §4.6), en code pur : le
 * projet est chargé en mémoire (StaffingState), chaque action utilisateur est
 * une commande qui y applique les règles (blocage fériés et congés, imputation
 * par prestation, couverture des ressources génériques) et renvoie les
 * changements à écrire. Ni SQL ni transaction ici : la couche src/data charge
 * l'état, appelle la commande et écrit les changements (docs/PERF-LOTS.md, lot C).
 */
import { addDays, eachDay, fmtShort, isWeekend, type IsoDate } from './dates'
import { fmtQ } from './format'
import { holidaySet } from './holidays'
import { coverDay, imputeStaffing, type CoverageSlot } from './staffing'
import { trimToCapacity } from './synthesis'

export type StaffedLoad = {
  prestation_id: string
  person_id: string
  generic_resource_id: string | null
  date: IsoDate
  days: number
}

export type TimeOffRow = { person_id: string; date: IsoDate; days: number }

/** Projet tel que les règles du Staffing en ont besoin. */
export type StaffingState = {
  projectId: string
  project: { s: IsoDate; e: IsoDate }
  /** Premier jour encore en mode staffing : le lundi de la semaine en cours (SPEC §3.5, 1.6). */
  frontier: IsoDate
  /** Une version du plan est enregistrée (version de référence). */
  hasReference: boolean
  /** Prestations de la version de référence, dans l'ordre. */
  prestationOrder: string[]
  lines: { prestation_id: string; role_id: string; days: number }[]
  resources: { id: string; role_id: string; rank: number; label: string }[]
  planned: { prestation_id: string; generic_resource_id: string; date: IsoDate; days: number }[]
  staffed: StaffedLoad[]
  /** Congés des membres sur les dates du projet. */
  timeOff: TimeOffRow[]
  members: { person_id: string; role_id: string; first_name: string }[]
  prestations: { id: string; phase_id: string; label: string }[]
  phases: { id: string; s: IsoDate; e: IsoDate }[]
  overrides: { date: IsoDate; kind: 'added' | 'removed'; label: string }[]
}

/** Journées réécrites : pour chaque personne|date de `keys`, les lignes `rows` remplacent celles en base. */
export type StaffedChanges = { keys: { personId: string; date: IsoDate }[]; rows: StaffedLoad[] }

/** Congés réécrits : ceux de `keys` sont supprimés, puis `rows` insérés. */
export type TimeOffChanges = { keys: { personId: string; date: IsoDate }[]; rows: TimeOffRow[] }

export type StaffingOutcome = { message: string; changes: StaffedChanges }

const PAST_WEEK = 'Semaine terminée : on y saisit le réalisé, plus le staffing.'

type Row = { prestationId: string; genericId: string | null; q: number }
const Q = (d: number) => Math.round(d * 4)

/**
 * Index tirés des lignes de staffing et du plan, gardés par tableau source : d'une saisie à
 * l'autre sur le même état (projet en mémoire), le modèle repart d'une copie au lieu de tout
 * réindexer. Les listes de lignes et les ensembles de personnes ne sont jamais modifiés en
 * place après leur construction (remplacés), ce qui permet de les partager.
 */
type StaffedIndex = {
  rows: Map<string, Row[]>
  peopleOn: Map<IsoDate, Set<string>>
  totals: Map<string, number>
  /** Rôles des membres utilisés pour les totaux. */
  roles: string
}
const staffedIndexes = new WeakMap<StaffingState['staffed'], StaffedIndex>()
const plannedIndexes = new WeakMap<StaffingState['planned'], Map<string, Map<string, number>>>()

/** Modèle en mémoire du staffing d'un projet : les règles s'y appliquent, `changes()` dit quoi écrire. */
export class StaffingModel {
  private rows = new Map<string, Row[]>() // personne|date → lignes
  private peopleOn = new Map<IsoDate, Set<string>>() // date → personnes ayant des lignes ce jour-là
  private touched = new Set<string>()
  private staffedTotal = new Map<string, number>() // prestation|rôle → quarts
  private roleOf = new Map<string, string>()
  private timeOff = new Map<string, number>()
  private planned = new Map<string, Map<string, number>>() // générique|date → prestation → quarts
  private lineQ = new Map<string, number>()
  private resources: StaffingState['resources']
  private prestaPhase = new Map<string, string>()
  private phases: { id: string; s: IsoDate; e: IsoDate }[]
  readonly labels = new Map<string, string>()
  readonly firstNames = new Map<string, string>()
  readonly holidays: Set<IsoDate>
  readonly hasReference: boolean
  readonly frontier: IsoDate
  private order: string[]

  constructor(state: StaffingState) {
    this.order = state.prestationOrder
    this.frontier = state.frontier
    this.hasReference = state.hasReference
    this.holidays = holidaySet(state.project.s, state.project.e, state.overrides)
    this.resources = state.resources
    this.phases = state.phases
    for (const m of state.members) {
      this.roleOf.set(m.person_id, m.role_id)
      this.firstNames.set(m.person_id, m.first_name)
    }
    for (const p of state.prestations) {
      this.prestaPhase.set(p.id, p.phase_id)
      this.labels.set(p.id, p.label)
    }
    for (const t of state.timeOff) this.timeOff.set(`${t.person_id}|${t.date}`, Q(t.days))
    for (const l of state.lines) this.lineQ.set(`${l.prestation_id}|${l.role_id}`, Q(l.days))
    // Plan : lu seulement, partagé tel quel.
    const planned = plannedIndexes.get(state.planned)
    if (planned) this.planned = planned
    else {
      for (const p of state.planned) {
        const k = `${p.generic_resource_id}|${p.date}`
        const m = this.planned.get(k) ?? new Map<string, number>()
        m.set(p.prestation_id, Q(p.days))
        this.planned.set(k, m)
      }
      plannedIndexes.set(state.planned, this.planned)
    }
    // Staffing : copie de l'index (les copies se modifient, l'index reste intact).
    const roles = state.members.map((m) => `${m.person_id}:${m.role_id}`).join(',')
    const index = staffedIndexes.get(state.staffed)
    if (index && index.roles === roles) {
      this.rows = new Map(index.rows)
      this.peopleOn = new Map(index.peopleOn)
      this.staffedTotal = new Map(index.totals)
    } else {
      for (const s of state.staffed) {
        const k = `${s.person_id}|${s.date}`
        const list = this.rows.get(k)
        const row = { prestationId: s.prestation_id, genericId: s.generic_resource_id, q: Q(s.days) }
        if (list) list.push(row)
        else this.rows.set(k, [row])
        const people = this.peopleOn.get(s.date)
        if (people) people.add(s.person_id)
        else this.peopleOn.set(s.date, new Set([s.person_id]))
        this.addTotal(s.person_id, s.prestation_id, Q(s.days))
      }
      staffedIndexes.set(state.staffed, {
        rows: new Map(this.rows),
        peopleOn: new Map(this.peopleOn),
        totals: new Map(this.staffedTotal),
        roles,
      })
    }
  }

  /** Remplace les lignes d'une journée (sans modifier les listes ni les ensembles partagés avec l'index). */
  private setRows(personId: string, date: IsoDate, rows: Row[]) {
    this.rows.set(`${personId}|${date}`, rows)
    const people = this.peopleOn.get(date)
    if (!people) this.peopleOn.set(date, new Set([personId]))
    else if (!people.has(personId)) this.peopleOn.set(date, new Set(people).add(personId))
  }

  private addTotal(personId: string, prestationId: string, q: number) {
    const role = this.roleOf.get(personId)
    if (!role) return
    const k = `${prestationId}|${role}`
    this.staffedTotal.set(k, (this.staffedTotal.get(k) ?? 0) + q)
  }

  role(personId: string): string {
    const r = this.roleOf.get(personId)
    if (!r) throw new Error('Cette personne n’est pas membre du projet.')
    return r
  }

  /** Capacité du jour pour la personne, en quarts (0 si férié ou week-end). */
  capacity(personId: string, date: IsoDate): number {
    if (isWeekend(date) || this.holidays.has(date)) return 0
    return 4 - (this.timeOff.get(`${personId}|${date}`) ?? 0)
  }

  /** Congé d'une personne un jour donné, en quarts (0 : aucun). */
  timeOffOn(personId: string, date: IsoDate): number {
    return this.timeOff.get(`${personId}|${date}`) ?? 0
  }

  /** Congé d'une personne un jour donné, en quarts (0 : aucun). */
  setTimeOff(personId: string, date: IsoDate, q: number) {
    if (q > 0) this.timeOff.set(`${personId}|${date}`, q)
    else this.timeOff.delete(`${personId}|${date}`)
  }

  partsOf(personId: string, date: IsoDate): Map<string, number> {
    const m = new Map<string, number>()
    for (const r of this.rows.get(`${personId}|${date}`) ?? []) m.set(r.prestationId, (m.get(r.prestationId) ?? 0) + r.q)
    return m
  }

  /** Lignes d'une journée, en jours (pour l'instantané d'annulation). */
  dayRows(personId: string, date: IsoDate): StaffedLoad[] {
    return (this.rows.get(`${personId}|${date}`) ?? []).map((r) => ({
      prestation_id: r.prestationId,
      person_id: personId,
      generic_resource_id: r.genericId,
      date,
      days: r.q / 4,
    }))
  }

  /** Reste à pourvoir d'une ressource générique un jour donné, par prestation (hors une personne). */
  remaining(genericId: string, date: IsoDate, exceptPerson?: string): Map<string, number> {
    const out = new Map(this.planned.get(`${genericId}|${date}`) ?? [])
    if (out.size === 0) return out
    for (const person of this.peopleOn.get(date) ?? []) {
      if (person === exceptPerson) continue
      for (const r of this.rows.get(`${person}|${date}`) ?? []) if (r.genericId === genericId && out.has(r.prestationId)) out.set(r.prestationId, out.get(r.prestationId)! - r.q)
    }
    for (const [p, q] of out) if (q <= 0) out.delete(p)
    return out
  }

  /** Prestations candidates pour un rôle un jour donné : celles de la phase du jour, sinon toutes celles du rôle. */
  private candidates(roleId: string, date: IsoDate): string[] {
    const withLine = this.order.filter((p) => this.lineQ.has(`${p}|${roleId}`))
    const phase = this.phases.find((p) => p.s <= date && date <= p.e)?.id
    const inPhase = withLine.filter((p) => this.prestaPhase.get(p) === phase)
    return inPhase.length ? inPhase : withLine
  }

  /**
   * Fixe la charge d'une personne un jour donné (total, ou part d'une
   * prestation avec un filtre). Renvoie les variations par prestation.
   * `prefer` : ressource générique à couvrir en priorité.
   */
  setDay(personId: string, date: IsoDate, target: number, filter: string | null, prefer?: string): Map<string, number> {
    const roleId = this.role(personId)
    const parts = this.partsOf(personId, date)
    const cap = this.capacity(personId, date)
    const others = filter ? [...parts].filter(([p]) => p !== filter).reduce((s, [, q]) => s + q, 0) : 0
    if (target > 0 && cap === 0) {
      throw new Error(isWeekend(date) || this.holidays.has(date) ? `${fmtShort(date)} est férié.` : `${fmtShort(date)} : congé toute la journée.`)
    }
    if (others + target > cap) {
      throw new Error(
        others > 0
          ? `${fmtShort(date)} : ${fmtQ(Math.max(0, cap - others))} j libre au plus, ${fmtQ(others)} j étant déjà sur d’autres prestations.`
          : `${fmtShort(date)} : ${fmtQ(cap)} j disponible au plus (congé ce jour-là).`,
      )
    }

    // Reste à pourvoir du jour pour le rôle, par prestation et par ressource générique.
    const generics = this.resources
      .filter((g) => g.role_id === roleId)
      .sort((a, b) => (a.id === prefer ? -1 : b.id === prefer ? 1 : a.rank - b.rank))
    const free = new Map<string, CoverageSlot[]>()
    const dayRemaining = new Map<string, number>()
    for (const g of generics) {
      for (const [p, q] of this.remaining(g.id, date, personId)) {
        free.set(p, [...(free.get(p) ?? []), { genericId: g.id, q }])
        dayRemaining.set(p, (dayRemaining.get(p) ?? 0) + q)
      }
    }

    let next: Map<string, number>
    let moves: Map<string, number>
    if (filter) {
      moves = new Map([[filter, target - (parts.get(filter) ?? 0)]])
      next = new Map(parts).set(filter, target)
    } else {
      const order = this.candidates(roleId, date)
      for (const p of parts.keys()) if (!order.includes(p)) order.push(p)
      if (order.length === 0 && target > 0) {
        throw new Error('Aucune ligne de charge pour ce rôle dans la version de référence.')
      }
      const deficit = new Map(order.map((p) => [p, (this.lineQ.get(`${p}|${roleId}`) ?? 0) - (this.staffedTotal.get(`${p}|${roleId}`) ?? 0)]))
      const r = imputeStaffing({
        order,
        dayRemaining,
        deficit,
        parts,
        delta: target - [...parts.values()].reduce((a, b) => a + b, 0),
      })
      next = r.parts
      moves = r.moves
    }
    for (const [p, q] of next) if (q <= 0) next.delete(p)

    const key = `${personId}|${date}`
    for (const r of this.rows.get(key) ?? []) this.addTotal(personId, r.prestationId, -r.q)
    const rows = coverDay(next, free)
    this.setRows(personId, date, rows)
    for (const r of rows) this.addTotal(personId, r.prestationId, r.q)
    this.touched.add(key)
    return moves
  }

  /** Affecte une personne à une ressource générique : elle reprend son reste à pourvoir, dans la limite de ses disponibilités. */
  cover(personId: string, genericId: string, date: IsoDate): { placed: number; missing: number } {
    const want = [...this.remaining(genericId, date, personId).values()].reduce((a, b) => a + b, 0)
    if (want === 0) return { placed: 0, missing: 0 }
    const current = [...this.partsOf(personId, date).values()].reduce((a, b) => a + b, 0)
    const free = Math.max(0, this.capacity(personId, date) - current)
    const add = Math.min(want, free)
    if (add > 0) {
      const parts = this.partsOf(personId, date)
      let left = add
      for (const [p, q] of this.remaining(genericId, date, personId)) {
        const take = Math.min(q, left)
        parts.set(p, (parts.get(p) ?? 0) + take)
        left -= take
        if (left === 0) break
      }
      this.applyParts(personId, date, parts, genericId)
    }
    return { placed: add, missing: want - add }
  }

  /** Remplace la charge d'un jour par des parts données (quarts par prestation). */
  applyParts(personId: string, date: IsoDate, parts: Map<string, number>, prefer?: string) {
    const roleId = this.role(personId)
    const generics = this.resources
      .filter((g) => g.role_id === roleId)
      .sort((a, b) => (a.id === prefer ? -1 : b.id === prefer ? 1 : a.rank - b.rank))
    const free = new Map<string, CoverageSlot[]>()
    for (const g of generics)
      for (const [p, q] of this.remaining(g.id, date, personId)) free.set(p, [...(free.get(p) ?? []), { genericId: g.id, q }])
    const key = `${personId}|${date}`
    for (const r of this.rows.get(key) ?? []) this.addTotal(personId, r.prestationId, -r.q)
    const rows = coverDay(parts, free)
    this.setRows(personId, date, rows)
    for (const r of rows) this.addTotal(personId, r.prestationId, r.q)
    this.touched.add(key)
  }

  /** Dates de la phase d'une prestation. */
  phaseRange(prestationId: string): { s: IsoDate; e: IsoDate } | undefined {
    return this.phases.find((p) => p.id === this.prestaPhase.get(prestationId))
  }

  /** Membres du projet ayant ce rôle. */
  membersOfRole(roleId: string): string[] {
    return [...this.roleOf].filter(([, r]) => r === roleId).map(([p]) => p)
  }

  /** Quarts encore libres pour la personne ce jour-là sur ce projet. */
  free(personId: string, date: IsoDate): number {
    const used = [...this.partsOf(personId, date).values()].reduce((a, b) => a + b, 0)
    return Math.max(0, this.capacity(personId, date) - used)
  }

  /** Jours où une ressource générique porte une charge planifiée. */
  plannedDays(genericId: string): IsoDate[] {
    const out: IsoDate[] = []
    for (const k of this.planned.keys()) if (k.startsWith(`${genericId}|`)) out.push(k.slice(genericId.length + 1))
    return out.sort()
  }

  /**
   * Journées modifiées, à réécrire. Plusieurs lignes de même prestation et de même
   * ressource couverte (ou sans ressource) sont fusionnées.
   */
  changes(): StaffedChanges {
    const keys: StaffedChanges['keys'] = []
    const merged = new Map<string, StaffedLoad>()
    for (const k of this.touched) {
      const [personId, date] = k.split('|')
      keys.push({ personId, date })
      for (const r of this.rows.get(k) ?? []) {
        if (r.q <= 0) continue
        const mk = `${personId}|${r.prestationId}|${r.genericId ?? ''}|${date}`
        const prev = merged.get(mk)
        if (prev) prev.days += r.q / 4
        else merged.set(mk, { prestation_id: r.prestationId, person_id: personId, generic_resource_id: r.genericId, date, days: r.q / 4 })
      }
    }
    return { keys, rows: [...merged.values()] }
  }
}

function describeMoves(moves: Map<string, number>, labels: Map<string, string>): string {
  return [...moves]
    .filter(([, q]) => q !== 0)
    .map(([id, q]) => `${q > 0 ? '+' : '−'}${fmtQ(q)} → ${labels.get(id) ?? '?'}`)
    .join(', ')
}

/** Résumé des jours non placés : « 3 j non placés : 21/12, 22/12, 23/12 ». */
function describeMissing(missing: { date: IsoDate; q: number; why: string }[]): string {
  if (missing.length === 0) return ''
  const total = missing.reduce((s, m) => s + m.q, 0)
  const shown = missing.slice(0, 6).map((m) => `${fmtShort(m.date)} ${m.why}`)
  return `${fmtQ(total)} j non placé${total > 4 ? 's' : ''} : ${shown.join(', ')}${missing.length > 6 ? '…' : ''}`
}

const checkQuarter = (days: number, what: string) => {
  if (days < 0 || days > 1 || days * 4 !== Math.trunc(days * 4)) throw new Error(`${what} au pas de 0,25 j, 1 j au plus.`)
}

// ───────────── Commandes ─────────────

/**
 * Fixe la charge staffée d'une personne un jour donné. Sans filtre, la
 * variation est imputée : d'abord à ce qui reste à pourvoir ce jour-là, puis à
 * la prestation qui manque le plus. Message : l'imputation (« +0,5 → Lot 2 »).
 */
export function staffCell(
  state: StaffingState,
  cmd: { personId: string; date: IsoDate; days: number; prestationFilter: string | null },
): StaffingOutcome {
  checkQuarter(cmd.days, 'Charge')
  if (cmd.date < state.frontier) throw new Error(PAST_WEEK)
  const m = new StaffingModel(state)
  const moves = m.setDay(cmd.personId, cmd.date, Q(cmd.days), cmd.prestationFilter)
  return { message: describeMoves(moves, m.labels), changes: m.changes() }
}

/**
 * Saisie par période : X j/jour du … au … (jours ouvrés). Les fériés et congés
 * bloquent (dans la limite de 1 − congé du jour) ; les jours non placés sont
 * signalés, pas reportés. 0 efface la période.
 */
export function staffPeriod(
  state: StaffingState,
  cmd: { personId: string; from: IsoDate; to: IsoDate; daysPerDay: number; prestationFilter: string | null },
): StaffingOutcome {
  const { personId, to, prestationFilter } = cmd
  let from = cmd.from
  if (from > to) throw new Error('Période invalide.')
  if (to < state.frontier) throw new Error(PAST_WEEK)
  if (from < state.frontier) from = state.frontier
  const m = new StaffingModel(state)
  const target = Q(cmd.daysPerDay)
  const missing: { date: IsoDate; q: number; why: string }[] = []
  let placed = 0
  for (const d of eachDay(from, to)) {
    if (isWeekend(d)) continue
    if (m.holidays.has(d)) {
      if (target > 0) missing.push({ date: d, q: target, why: 'férié' })
      continue
    }
    const others = prestationFilter
      ? [...m.partsOf(personId, d)].filter(([p]) => p !== prestationFilter).reduce((s, [, q]) => s + q, 0)
      : 0
    const q = Math.min(target, Math.max(0, m.capacity(personId, d) - others))
    if (q < target) missing.push({ date: d, q: target - q, why: 'congé' })
    m.setDay(personId, d, q, prestationFilter)
    placed += q
  }
  const miss = describeMissing(missing)
  return {
    message: target === 0 ? 'Période effacée.' : `${fmtQ(placed)} j staffés.${miss ? ` ${miss}.` : ''}`,
    changes: m.changes(),
  }
}

/**
 * Affecte une personne à une ressource générique sur une période : elle reprend
 * son reste à pourvoir jour par jour, dans la limite de ses disponibilités.
 */
export function assignGeneric(
  state: StaffingState,
  cmd: { genericId: string; personId: string; from: IsoDate; to: IsoDate },
): StaffingOutcome {
  const m = new StaffingModel(state)
  if (!m.hasReference) throw new Error('Aucune version du plan n’est enregistrée.')
  let placed = 0
  const missing: { date: IsoDate; q: number; why: string }[] = []
  for (const d of m.plannedDays(cmd.genericId)) {
    if (d < cmd.from || d > cmd.to || d < state.frontier) continue
    const r = m.cover(cmd.personId, cmd.genericId, d)
    placed += r.placed
    if (r.missing) missing.push({ date: d, q: r.missing, why: m.capacity(cmd.personId, d) < 4 ? 'congé' : 'déjà staffé' })
  }
  const miss = describeMissing(missing)
  return { message: `${fmtQ(placed)} j affectés.${miss ? ` ${miss} : ils restent à pourvoir.` : ''}`, changes: m.changes() }
}

// ───────────── Déplacer… (charge sur un congé ou un férié) ─────────────

export type LeaveMoveTarget = { kind: 'later' } | { kind: 'person'; personId: string }

export type LeaveMovePlan = {
  /** Jours à déplacer, au total. */
  excess: number
  placed: number
  missing: number
  /** Dates où la charge est replacée. */
  to: IsoDate[]
}

/**
 * Déplace la charge qui dépasse la capacité d'une personne (congé ou férié
 * saisi après coup) sur les jours donnés : plus tard (même personne et même
 * prestation, prochains jours disponibles dans la phase) ou sur une autre
 * personne du même rôle, les mêmes jours. Ce qui ne trouve pas de place est
 * retiré et signalé : il réapparaît dans l'alerte « Total différent du plan ».
 */
function planLeaveMove(m: StaffingModel, personId: string, dates: IsoDate[], target: LeaveMoveTarget): LeaveMovePlan {
  const role = m.role(personId)
  if (target.kind === 'person' && m.role(target.personId) !== role) throw new Error('La personne choisie n’a pas le même rôle.')
  const sorted = [...dates].sort()
  let excess = 0
  let placed = 0
  const to = new Set<IsoDate>()
  for (const d of sorted) {
    const { kept, removed } = trimToCapacity(m.partsOf(personId, d), m.capacity(personId, d))
    if (removed.size === 0) continue
    m.applyParts(personId, d, kept)
    for (const [p, q] of removed) {
      excess += q
      let left = q
      if (target.kind === 'person') {
        const take = Math.min(left, m.free(target.personId, d))
        if (take > 0) {
          const parts = m.partsOf(target.personId, d)
          m.applyParts(target.personId, d, parts.set(p, (parts.get(p) ?? 0) + take))
          to.add(d)
          left -= take
        }
      } else {
        const phase = m.phaseRange(p)
        if (!phase) continue
        for (let x = addDays(sorted[sorted.length - 1], 1); x <= phase.e && left > 0; x = addDays(x, 1)) {
          if (x < phase.s) continue
          const take = Math.min(left, m.free(personId, x))
          if (take <= 0) continue
          const parts = m.partsOf(personId, x)
          m.applyParts(personId, x, parts.set(p, (parts.get(p) ?? 0) + take))
          to.add(x)
          left -= take
        }
      }
      placed += q - left
    }
  }
  return { excess: excess / 4, placed: placed / 4, missing: (excess - placed) / 4, to: [...to].sort() }
}

/** Aperçu du déplacement, sans rien écrire : plus tard, et pour chaque autre personne du même rôle. */
export function previewLeaveMove(
  state: StaffingState,
  personId: string,
  dates: IsoDate[],
): { later: LeaveMovePlan; others: { personId: string; plan: LeaveMovePlan }[] } {
  const later = planLeaveMove(new StaffingModel(state), personId, dates, { kind: 'later' })
  const base = new StaffingModel(state)
  const others: { personId: string; plan: LeaveMovePlan }[] = []
  for (const other of base.membersOfRole(base.role(personId))) {
    if (other === personId) continue
    others.push({ personId: other, plan: planLeaveMove(new StaffingModel(state), personId, dates, { kind: 'person', personId: other }) })
  }
  others.sort((a, b) => b.plan.placed - a.plan.placed)
  return { later, others }
}

export function moveLeaveLoad(
  state: StaffingState,
  cmd: { personId: string; dates: IsoDate[]; target: LeaveMoveTarget },
): StaffingOutcome {
  const m = new StaffingModel(state)
  const r = planLeaveMove(m, cmd.personId, cmd.dates, cmd.target)
  if (r.excess === 0) return { message: 'Rien à déplacer.', changes: { keys: [], rows: [] } }
  const where = r.to.length ? ` (${r.to.length > 1 ? `du ${fmtShort(r.to[0])} au ${fmtShort(r.to[r.to.length - 1])}` : `le ${fmtShort(r.to[0])}`})` : ''
  return {
    message: `${fmtQ(r.placed * 4)} j déplacé${r.placed > 1 ? 's' : ''}${where}.${r.missing ? ` ${fmtQ(r.missing * 4)} j sans place : ils restent à staffer.` : ''}`,
    changes: m.changes(),
  }
}

// ───────────── Collage (SPEC §4.6) ─────────────

export type StaffedSnapshot = { keys: { personId: string; date: IsoDate }[]; rows: StaffedLoad[] }

export type StaffedPasteResult = {
  message: string
  changed: number
  missing: { date: IsoDate; q: number; why: string; who: string }[]
  /** Écart de total par personne (jours). */
  gaps: Map<string, number>
  snapshot: StaffedSnapshot
}

/** Journées d'origine des clés, pour pouvoir les remettre (Ctrl + Z). */
function snapshotOf(m: StaffingModel, keys: StaffedSnapshot['keys']): StaffedSnapshot {
  const seen = new Set<string>()
  const rows: StaffedLoad[] = []
  for (const k of keys) {
    const id = `${k.personId}|${k.date}`
    if (seen.has(id)) continue
    seen.add(id)
    rows.push(...m.dayRows(k.personId, k.date))
  }
  return { keys, rows }
}

/**
 * Colle des valeurs dans le staffing (écrasement, zéros compris). Un férié ou
 * un congé (dans la limite de 1 − congé du jour) ne reçoit pas la valeur, qui
 * n'est pas reportée ; une semaine terminée n'est jamais modifiée.
 */
export function pasteStaffedCells(
  state: StaffingState,
  cmd: { cells: { personId: string; date: IsoDate; days: number }[]; prestationFilter: string | null },
): StaffedPasteResult & { changes: StaffedChanges } {
  const { cells, prestationFilter } = cmd
  const m = new StaffingModel(state)
  if (!m.hasReference) throw new Error('Aucune version du plan n’est enregistrée.')
  const keys = cells.map((c) => ({ personId: c.personId, date: c.date }))
  const snapshot = snapshotOf(m, keys)
  let changed = 0
  const missing: StaffedPasteResult['missing'] = []
  const gaps = new Map<string, number>()
  for (const c of cells) {
    const name = m.firstNames.get(c.personId) ?? ''
    const target = Q(c.days)
    if (c.date < state.frontier) {
      missing.push({ date: c.date, q: c.days, why: 'semaine terminée', who: name })
      continue
    }
    if (m.holidays.has(c.date)) {
      if (target > 0) missing.push({ date: c.date, q: c.days, why: 'férié', who: name })
      continue
    }
    const parts = m.partsOf(c.personId, c.date)
    const before = prestationFilter ? (parts.get(prestationFilter) ?? 0) : [...parts.values()].reduce((a, b) => a + b, 0)
    const others = prestationFilter ? [...parts].filter(([p]) => p !== prestationFilter).reduce((s, [, q]) => s + q, 0) : 0
    const q = Math.min(target, Math.max(0, m.capacity(c.personId, c.date) - others))
    if (q < target) missing.push({ date: c.date, q: (target - q) / 4, why: 'congé', who: name })
    if (q === before) continue
    m.setDay(c.personId, c.date, q, prestationFilter)
    changed++
    gaps.set(c.personId, (gaps.get(c.personId) ?? 0) + (q - before) / 4)
  }
  const total = [...gaps.values()].reduce((a, b) => a + b, 0)
  return {
    message: `${changed} cellule${changed > 1 ? 's' : ''} modifiée${changed > 1 ? 's' : ''} (${total >= 0 ? '+' : '−'}${fmtQ(Math.round(Math.abs(total) * 4))} j).`,
    changed,
    missing,
    gaps,
    snapshot,
    changes: m.changes(),
  }
}

// ───────────── Congés saisis dans le staffing (« C ») ─────────────

export type LeaveSnapshot = StaffedSnapshot & { timeOff: TimeOffRow[] }

export type StaffedLeaveResult = Omit<StaffedPasteResult, 'snapshot'> & { snapshot: LeaveSnapshot }

/** Vérifie un congé saisi (« C », « 0,5C ») : au pas de 0,25 j, 1 j au plus. */
export const checkLeaveDays = (days: number) => checkQuarter(days, 'Congé')

/**
 * Saisie « C » (1 j) ou « 0,5C » dans le staffing : pose le congé de la personne
 * dans le référentiel (il vaut donc pour tous ses projets) ; 0 le retire. La
 * charge staffée du projet qui dépasse 1 − congé est retirée et redevient à
 * pourvoir ; celle des autres projets n'est pas touchée (alerte « Charge sur un
 * congé » de ces projets). Fériés, week-ends et semaines terminées sont refusés.
 */
export function setStaffedLeave(
  state: StaffingState,
  cmd: { cells: { personId: string; date: IsoDate }[]; days: number },
): StaffedLeaveResult & { changes: StaffedChanges; timeOffChanges: TimeOffChanges } {
  const { cells, days } = cmd
  checkLeaveDays(days)
  const m = new StaffingModel(state)
  const keys = cells.map((c) => ({ personId: c.personId, date: c.date }))
  const snap = snapshotOf(m, keys)
  const seen = new Set<string>()
  const timeOff: TimeOffRow[] = []
  for (const k of keys) {
    const id = `${k.personId}|${k.date}`
    if (seen.has(id)) continue
    seen.add(id)
    const q = m.timeOffOn(k.personId, k.date)
    if (q > 0) timeOff.push({ person_id: k.personId, date: k.date, days: q / 4 })
  }
  const offKeys: TimeOffChanges['keys'] = []
  const offRows: TimeOffRow[] = []
  let changed = 0
  const missing: StaffedPasteResult['missing'] = []
  const gaps = new Map<string, number>()
  const removed = new Map<string, number>() // prestation → quarts retirés
  for (const c of cells) {
    const name = m.firstNames.get(c.personId) ?? ''
    if (c.date < state.frontier) {
      if (days > 0) missing.push({ date: c.date, q: days, why: 'semaine terminée', who: name })
      continue
    }
    if (isWeekend(c.date) || m.holidays.has(c.date)) {
      if (days > 0) missing.push({ date: c.date, q: days, why: 'férié', who: name })
      continue
    }
    if (Math.abs(m.timeOffOn(c.personId, c.date) / 4 - days) < 0.001) continue
    offKeys.push({ personId: c.personId, date: c.date })
    if (days > 0) offRows.push({ person_id: c.personId, date: c.date, days })
    m.setTimeOff(c.personId, c.date, Q(days))
    changed++
    const { kept, removed: out } = trimToCapacity(m.partsOf(c.personId, c.date), m.capacity(c.personId, c.date))
    if (out.size === 0) continue
    m.applyParts(c.personId, c.date, kept)
    for (const [p, q] of out) {
      removed.set(p, (removed.get(p) ?? 0) + q)
      gaps.set(c.personId, (gaps.get(c.personId) ?? 0) - q / 4)
    }
  }
  let message =
    days >= 1
      ? `${changed} jour${changed > 1 ? 's' : ''} de congé saisi${changed > 1 ? 's' : ''}.`
      : days > 0
        ? `Congé de ${fmtQ(days * 4)} j saisi sur ${changed} jour${changed > 1 ? 's' : ''}.`
        : `${changed} congé${changed > 1 ? 's' : ''} retiré${changed > 1 ? 's' : ''}.`
  if (removed.size) {
    const plural = removed.size > 1 || [...removed.values()][0] > 4
    message += ` ${[...removed].map(([id, q]) => `${fmtQ(q)} j de ${m.labels.get(id) ?? '?'}`).join(', ')} retiré${plural ? 's' : ''} : ${plural ? 'ils restent' : 'il reste'} à pourvoir.`
  }
  return {
    message,
    changed,
    missing,
    gaps,
    snapshot: { ...snap, timeOff },
    changes: m.changes(),
    timeOffChanges: { keys: offKeys, rows: offRows },
  }
}

// ───────────── Annulations (Ctrl + Z) ─────────────

/** Annule un collage : les journées reprennent leurs lignes d'avant. */
export function restoreStaffedCells(snap: StaffedSnapshot): StaffedChanges {
  return { keys: snap.keys, rows: snap.rows }
}

/** Annule une saisie de congés : congés et charge staffée remis tels qu'ils étaient. */
export function restoreStaffedLeave(snap: LeaveSnapshot): { changes: StaffedChanges; timeOffChanges: TimeOffChanges } {
  return { changes: restoreStaffedCells(snap), timeOffChanges: { keys: snap.keys, rows: snap.timeOff } }
}
