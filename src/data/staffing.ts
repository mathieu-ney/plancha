/**
 * Staffing (SPEC §3.4, §4.4) : charges staffées des personnes nommées,
 * état unique non versionné, enregistré à chaque modification et comparé à la
 * version de référence du plan (la dernière enregistrée).
 *
 * Les écritures chargent d'abord le projet en mémoire (StaffingModel), y
 * appliquent les règles (blocage fériés et congés, imputation par prestation,
 * couverture des ressources génériques), puis réécrivent les jours touchés.
 */
import type { Transaction } from '@electric-sql/pglite'
import { getDb } from '../db/client'
import { addDays, eachDay, fmtShort, isWeekend, mondayOf, todayIso, type IsoDate } from '../domain/dates'
import { holidaySet } from '../domain/holidays'
import { coverDay, imputeStaffing, type CoverageSlot } from '../domain/staffing'
import { trimToCapacity } from '../domain/synthesis'
import type { PlanVersion } from './plan'
import { select, writeTx } from './sql'

export type StaffedLoad = {
  prestation_id: string
  person_id: string
  generic_resource_id: string | null
  date: IsoDate
  days: number
}

export type StaffingData = {
  /** Version de référence : la dernière enregistrée (aucune tant qu'aucune version n'est enregistrée). */
  reference: PlanVersion | null
  /** Prestations présentes dans la version de référence. */
  prestationIds: string[]
  lines: { prestation_id: string; role_id: string; days: number }[]
  resources: { id: string; role_id: string; rank: number; label: string }[]
  planned: { prestation_id: string; generic_resource_id: string; date: IsoDate; days: number }[]
  staffed: StaffedLoad[]
  timeOff: { person_id: string; date: IsoDate; days: number }[]
  /** Charge staffée des membres sur leurs autres projets, par jour. */
  elsewhere: { person_id: string; date: IsoDate; days: number }[]
  /** Réalisé saisi (semaines saisies) et état des semaines (SPEC §3.5, 1.6). */
  actual: { person_id: string; prestation_id: string; date: IsoDate; days: number }[]
  /** Semaines saisies (le réalisé y fait foi). */
  weeks: { person_id: string; week_start: IsoDate }[]
}

type Query = <T>(sql: string, params?: unknown[]) => Promise<T[]>

async function loadData(q: Query, projectId: string): Promise<StaffingData & { project: { s: IsoDate; e: IsoDate } }> {
  const [project] = await q<{ s: IsoDate; e: IsoDate }>(
    `select start_date::text as s, end_date::text as e from project where id = $1`,
    [projectId],
  )
  if (!project) throw new Error('Projet introuvable.')
  const [reference] = await q<PlanVersion>(
    `select id, project_id, number, status, saved_at::text as saved_at, label from plan_version
     where project_id = $1 and status = 'saved' order by number desc limit 1`,
    [projectId],
  )
  const refId = reference?.id ?? '00000000-0000-0000-0000-000000000000'
  const [prestations, lines, resources, planned, staffed, timeOff, elsewhere, actual, weeks] = await Promise.all([
    q<{ id: string }>(
      `select p.id from prestation p join prestation_budget b on b.prestation_id = p.id and b.version_id = $1
       order by p.sort_order, p.label`,
      [refId],
    ),
    q<{ prestation_id: string; role_id: string; days: number }>(
      `select prestation_id, role_id, days::float8 as days from load_line where version_id = $1`,
      [refId],
    ),
    q<{ id: string; role_id: string; rank: number; label: string }>(
      `select g.id, g.role_id, g.rank, g.label from generic_resource g join role r on r.id = g.role_id
       where g.project_id = $1 order by r.sort_order, g.rank`,
      [projectId],
    ),
    q<{ prestation_id: string; generic_resource_id: string; date: IsoDate; days: number }>(
      `select prestation_id, generic_resource_id, date::text as date, days::float8 as days
       from planned_load where version_id = $1`,
      [refId],
    ),
    q<StaffedLoad>(
      `select prestation_id, person_id, generic_resource_id, date::text as date, days::float8 as days
       from staffed_load where project_id = $1`,
      [projectId],
    ),
    q<{ person_id: string; date: IsoDate; days: number }>(
      `select t.person_id, t.date::text as date, t.days::float8 as days
       from time_off t join member m on m.person_id = t.person_id and m.project_id = $1
       where t.date between $2 and $3`,
      [projectId, project.s, project.e],
    ),
    q<{ person_id: string; date: IsoDate; days: number }>(
      `select s.person_id, s.date::text as date, sum(s.days)::float8 as days
       from staffed_load s join member m on m.person_id = s.person_id and m.project_id = $1
       where s.project_id <> $1 and s.date between $2 and $3
       group by s.person_id, s.date`,
      [projectId, project.s, project.e],
    ),
    q<StaffingData['actual'][number]>(
      `select person_id, prestation_id, date::text as date, days::float8 as days from actual_load where project_id = $1`,
      [projectId],
    ),
    q<StaffingData['weeks'][number]>(
      `select person_id, week_start::text as week_start from actual_week where project_id = $1`,
      [projectId],
    ),
  ])
  return {
    project,
    reference: reference ?? null,
    prestationIds: prestations.map((p) => p.id),
    lines,
    resources,
    planned,
    staffed,
    timeOff,
    elsewhere,
    actual,
    weeks,
  }
}

/** Premier jour encore en mode staffing : le lundi de la semaine en cours (SPEC §3.5, 1.6). */
const staffingFrontier = () => mondayOf(todayIso())
const PAST_WEEK = 'Semaine terminée : on y saisit le réalisé, plus le staffing.'

export async function getStaffing(projectId: string): Promise<StaffingData> {
  const { project: _p, ...data } = await loadData((sql, params) => select(sql, params ?? []), projectId)
  return data
}

/** Affectation staffée d'une personne sur un autre projet (volet de détail du Staffing). */
export type ElsewhereLoad = {
  project_id: string
  project_name: string
  prestation_id: string
  prestation_label: string
  date: IsoDate
  days: number
}

/** Staffing d'une personne sur ses autres projets, du … au …, par prestation et par jour. */
export function getPersonElsewhere(personId: string, projectId: string, from: IsoDate, to: IsoDate): Promise<ElsewhereLoad[]> {
  return select<ElsewhereLoad>(
    `select s.project_id, pj.name as project_name, s.prestation_id, pr.label as prestation_label,
            s.date::text as date, sum(s.days)::float8 as days
     from staffed_load s
     join project pj on pj.id = s.project_id
     join prestation pr on pr.id = s.prestation_id
     left join phase ph on ph.id = pr.phase_id
     where s.person_id = $1 and s.project_id <> $2 and s.date between $3 and $4
     group by s.project_id, pj.name, s.prestation_id, pr.label, ph.sort_order, pr.sort_order, s.date
     order by pj.name, ph.sort_order, pr.sort_order, pr.label, s.date`,
    [personId, projectId, from, to],
  )
}

// ───────────── Modèle en mémoire (écritures) ─────────────

type Row = { prestationId: string; genericId: string | null; q: number }
const Q = (d: number) => Math.round(d * 4)
const fmtQ = (q: number) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(Math.abs(q) / 4)

class StaffingModel {
  private rows = new Map<string, Row[]>() // personne|date → lignes
  private touched = new Set<string>()
  private staffedTotal = new Map<string, number>() // prestation|rôle → quarts
  private roleOf = new Map<string, string>()
  private timeOff = new Map<string, number>()
  private planned = new Map<string, Map<string, number>>() // générique|date → prestation → quarts
  private lineQ = new Map<string, number>()
  private resources: StaffingData['resources']
  private prestaPhase = new Map<string, string>()
  private phases: { id: string; s: IsoDate; e: IsoDate }[]
  readonly labels = new Map<string, string>()
  readonly holidays: Set<IsoDate>
  readonly hasReference: boolean

  private projectId: string
  private order: string[]

  constructor(
    projectId: string,
    data: Awaited<ReturnType<typeof loadData>>,
    members: { person_id: string; role_id: string }[],
    prestations: { id: string; phase_id: string; label: string }[],
    phases: { id: string; s: IsoDate; e: IsoDate }[],
    overrides: { date: IsoDate; kind: 'added' | 'removed'; label: string }[],
    order: string[],
  ) {
    this.projectId = projectId
    this.order = order
    this.hasReference = data.reference !== null
    this.holidays = holidaySet(data.project.s, data.project.e, overrides)
    this.resources = data.resources
    this.phases = phases
    for (const m of members) this.roleOf.set(m.person_id, m.role_id)
    for (const p of prestations) {
      this.prestaPhase.set(p.id, p.phase_id)
      this.labels.set(p.id, p.label)
    }
    for (const t of data.timeOff) this.timeOff.set(`${t.person_id}|${t.date}`, Q(t.days))
    for (const l of data.lines) this.lineQ.set(`${l.prestation_id}|${l.role_id}`, Q(l.days))
    for (const p of data.planned) {
      const k = `${p.generic_resource_id}|${p.date}`
      const m = this.planned.get(k) ?? new Map<string, number>()
      m.set(p.prestation_id, Q(p.days))
      this.planned.set(k, m)
    }
    for (const s of data.staffed) {
      const k = `${s.person_id}|${s.date}`
      const list = this.rows.get(k) ?? []
      list.push({ prestationId: s.prestation_id, genericId: s.generic_resource_id, q: Q(s.days) })
      this.rows.set(k, list)
      this.addTotal(s.person_id, s.prestation_id, Q(s.days))
    }
  }

  static async load(tx: Transaction, projectId: string): Promise<StaffingModel> {
    const q: Query = async (sql, params) => (await tx.query(sql, params ?? [])).rows as never
    const data = await loadData(q, projectId)
    const members = await q<{ person_id: string; role_id: string }>(
      `select person_id, role_id from member where project_id = $1`,
      [projectId],
    )
    const prestations = await q<{ id: string; phase_id: string; label: string }>(
      `select id, phase_id, label from prestation where project_id = $1`,
      [projectId],
    )
    const phases = await q<{ id: string; s: IsoDate; e: IsoDate }>(
      `select id, start_date::text as s, end_date::text as e from phase where project_id = $1 order by sort_order`,
      [projectId],
    )
    const overrides = await q<{ date: IsoDate; kind: 'added' | 'removed'; label: string }>(
      `select date::text as date, kind, label from holiday_override`,
    )
    return new StaffingModel(projectId, data, members, prestations, phases, overrides, data.prestationIds)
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
  setTimeOff(personId: string, date: IsoDate, q: number) {
    if (q > 0) this.timeOff.set(`${personId}|${date}`, q)
    else this.timeOff.delete(`${personId}|${date}`)
  }

  partsOf(personId: string, date: IsoDate): Map<string, number> {
    const m = new Map<string, number>()
    for (const r of this.rows.get(`${personId}|${date}`) ?? []) m.set(r.prestationId, (m.get(r.prestationId) ?? 0) + r.q)
    return m
  }

  /** Reste à pourvoir d'une ressource générique un jour donné, par prestation (hors une personne). */
  remaining(genericId: string, date: IsoDate, exceptPerson?: string): Map<string, number> {
    const out = new Map(this.planned.get(`${genericId}|${date}`) ?? [])
    if (out.size === 0) return out
    for (const [k, rows] of this.rows) {
      if (!k.endsWith(`|${date}`) || (exceptPerson && k.startsWith(`${exceptPerson}|`))) continue
      for (const r of rows) if (r.genericId === genericId && out.has(r.prestationId)) out.set(r.prestationId, out.get(r.prestationId)! - r.q)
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
    this.rows.set(key, rows)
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
    this.rows.set(key, rows)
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

  async flush(tx: Transaction): Promise<void> {
    if (this.touched.size === 0) return
    const keys = [...this.touched].map((k) => k.split('|'))
    await tx.query(
      `delete from staffed_load s using (select unnest($2::uuid[]) as person_id, unnest($3::date[]) as date) t
       where s.project_id = $1 and s.person_id = t.person_id and s.date = t.date`,
      [this.projectId, keys.map((k) => k[0]), keys.map((k) => k[1])],
    )
    const ins: { p: string; pr: string; g: string | null; d: string; q: number }[] = []
    for (const [person, date] of keys)
      for (const r of this.rows.get(`${person}|${date}`) ?? [])
        if (r.q > 0) ins.push({ p: person, pr: r.prestationId, g: r.genericId, d: date, q: r.q })
    if (ins.length) {
      // Plusieurs lignes de même prestation sans ressource couverte : fusion par la contrainte d'unicité.
      await tx.query(
        `insert into staffed_load (project_id, person_id, prestation_id, generic_resource_id, date, days)
         select $1, t.p, t.pr, t.g, t.d, sum(t.q) / 4.0
         from (select unnest($2::uuid[]) p, unnest($3::uuid[]) pr, unnest($4::uuid[]) g, unnest($5::date[]) d, unnest($6::int[]) q) t
         group by t.p, t.pr, t.g, t.d`,
        [
          this.projectId,
          ins.map((r) => r.p),
          ins.map((r) => r.pr),
          ins.map((r) => r.g),
          ins.map((r) => r.d),
          ins.map((r) => r.q),
        ],
      )
    }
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

// ───────────── Écritures ─────────────

/**
 * Fixe la charge staffée d'une personne un jour donné. Sans filtre, la
 * variation est imputée : d'abord à ce qui reste à pourvoir ce jour-là, puis à
 * la prestation qui manque le plus. Renvoie l'imputation (« +0,5 → Lot 2 »).
 */
export function setStaffedCell(
  projectId: string,
  personId: string,
  date: IsoDate,
  days: number,
  prestationFilter: string | null,
): Promise<string> {
  return writeTx(async (tx) => {
    if (days < 0 || days > 1 || days * 4 !== Math.trunc(days * 4)) throw new Error('Charge au pas de 0,25 j, 1 j au plus.')
    if (date < staffingFrontier()) throw new Error(PAST_WEEK)
    const m = await StaffingModel.load(tx, projectId)
    const moves = m.setDay(personId, date, Q(days), prestationFilter)
    await m.flush(tx)
    return describeMoves(moves, m.labels)
  })
}

/**
 * Saisie par période : X j/jour du … au … (jours ouvrés). Les fériés et congés
 * bloquent (dans la limite de 1 − congé du jour) ; les jours non placés sont
 * signalés, pas reportés. 0 efface la période.
 */
export function staffPeriod(
  projectId: string,
  personId: string,
  from: IsoDate,
  to: IsoDate,
  daysPerDay: number,
  prestationFilter: string | null,
): Promise<string> {
  return writeTx(async (tx) => {
    if (from > to) throw new Error('Période invalide.')
    if (to < staffingFrontier()) throw new Error(PAST_WEEK)
    if (from < staffingFrontier()) from = staffingFrontier()
    const m = await StaffingModel.load(tx, projectId)
    const target = Q(daysPerDay)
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
    await m.flush(tx)
    const miss = describeMissing(missing)
    return target === 0 ? 'Période effacée.' : `${fmtQ(placed)} j staffés.${miss ? ` ${miss}.` : ''}`
  })
}

/**
 * Affecte une personne à une ressource générique sur une période : elle reprend
 * son reste à pourvoir jour par jour, dans la limite de ses disponibilités.
 */
export function assignGeneric(
  projectId: string,
  genericId: string,
  personId: string,
  from: IsoDate,
  to: IsoDate,
): Promise<string> {
  return writeTx(async (tx) => {
    const m = await StaffingModel.load(tx, projectId)
    if (!m.hasReference) throw new Error('Aucune version du plan n’est enregistrée.')
    let placed = 0
    const missing: { date: IsoDate; q: number; why: string }[] = []
    for (const d of m.plannedDays(genericId)) {
      if (d < from || d > to || d < staffingFrontier()) continue
      const r = m.cover(personId, genericId, d)
      placed += r.placed
      if (r.missing) missing.push({ date: d, q: r.missing, why: m.capacity(personId, d) < 4 ? 'congé' : 'déjà staffé' })
    }
    await m.flush(tx)
    const miss = describeMissing(missing)
    return `${fmtQ(placed)} j affectés.${miss ? ` ${miss} : ils restent à pourvoir.` : ''}`
  })
}

/** Données de démo : affecte des personnes aux ressources génériques du projet principal. Usage local. */
export async function staffDemo(): Promise<void> {
  const plan: [string, string, string, IsoDate?][] = [
    ['DP 1', 'Nadia', 'DP'],
    ['CP 1', 'Claire', 'CP'],
    ['CF 1', 'Inès', 'CF'],
    ['LT 1', 'Julien', 'LT'],
    ['Développeur 1', 'Hugo', 'Dev'],
    ['Développeur 2', 'Léa', 'Dev'],
    ['Développeur 3', 'Marc', 'Dev'],
    ['Développeur 4', 'Paul', 'Dev', '2027-01-29'],
    ['UX/UI 1', 'Sarah', 'UX/UI'],
  ]
  await writeTx(async (tx) => {
    const { rows } = await tx.query<{ id: string; s: string; e: string }>(
      `select id, start_date::text as s, end_date::text as e from project where name = 'Portail Horizon (démo)'`,
    )
    const p = rows[0]
    if (!p) return
    const m = await StaffingModel.load(tx, p.id)
    for (const [genericSuffix, firstName, roleCode, until] of plan) {
      const { rows: g } = await tx.query<{ id: string }>(
        `select g.id from generic_resource g join role r on r.id = g.role_id
         where g.project_id = $1 and r.code = $2 and g.rank = $3`,
        [p.id, roleCode, Number(genericSuffix.split(' ').pop())],
      )
      const { rows: person } = await tx.query<{ id: string }>(`select id from person where first_name = $1`, [firstName])
      if (!g[0] || !person[0]) continue
      for (const d of m.plannedDays(g[0].id)) if (!until || d <= until) m.cover(person[0].id, g[0].id, d)
    }
    await m.flush(tx)
  })
}

/**
 * Données de démo volumineuses : chaque ressource générique est reprise, sur tout
 * son plan, par la personne de même rang dans son rôle (membres par ordre alphabétique).
 * Usage local.
 */
export async function staffLargeDemo(projectName: string): Promise<void> {
  await writeTx(async (tx) => {
    const { rows } = await tx.query<{ id: string }>(`select id from project where name = $1`, [projectName])
    const p = rows[0]
    if (!p) return
    const { rows: pairs } = await tx.query<{ generic_id: string; person_id: string }>(
      `with g as (select id, role_id, row_number() over (partition by role_id order by rank) as n
                  from generic_resource where project_id = $1),
            m as (select m.person_id, m.role_id,
                         row_number() over (partition by m.role_id order by pe.last_name, pe.first_name) as n
                  from member m join person pe on pe.id = m.person_id where m.project_id = $1)
       select g.id as generic_id, m.person_id from g join m on m.role_id = g.role_id and m.n = g.n`,
      [p.id],
    )
    const m = await StaffingModel.load(tx, p.id)
    for (const { generic_id, person_id } of pairs) for (const d of m.plannedDays(generic_id)) m.cover(person_id, generic_id, d)
    await m.flush(tx)
  })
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
export async function previewLeaveMove(
  projectId: string,
  personId: string,
  dates: IsoDate[],
): Promise<{ later: LeaveMovePlan; others: { personId: string; plan: LeaveMovePlan }[] }> {
  const db = await getDb()
  return db.transaction(async (tx) => {
    const later = planLeaveMove(await StaffingModel.load(tx, projectId), personId, dates, { kind: 'later' })
    const base = await StaffingModel.load(tx, projectId)
    const others: { personId: string; plan: LeaveMovePlan }[] = []
    for (const other of base.membersOfRole(base.role(personId))) {
      if (other === personId) continue
      others.push({ personId: other, plan: planLeaveMove(await StaffingModel.load(tx, projectId), personId, dates, { kind: 'person', personId: other }) })
    }
    others.sort((a, b) => b.plan.placed - a.plan.placed)
    // Lecture seule : les modèles ne sont pas écrits (pas de flush).
    return { later, others }
  })
}

export function moveLeaveLoad(projectId: string, personId: string, dates: IsoDate[], target: LeaveMoveTarget): Promise<string> {
  return writeTx(async (tx) => {
    const m = await StaffingModel.load(tx, projectId)
    const r = planLeaveMove(m, personId, dates, target)
    if (r.excess === 0) return 'Rien à déplacer.'
    await m.flush(tx)
    const where = r.to.length ? ` (${r.to.length > 1 ? `du ${fmtShort(r.to[0])} au ${fmtShort(r.to[r.to.length - 1])}` : `le ${fmtShort(r.to[0])}`})` : ''
    return `${fmtQ(r.placed * 4)} j déplacé${r.placed > 1 ? 's' : ''}${where}.${r.missing ? ` ${fmtQ(r.missing * 4)} j sans place : ils restent à staffer.` : ''}`
  })
}

/** Charge staffée tombant sur des congés ou des fériés, tous projets : pour proposer aussitôt de la déplacer. */
export async function staffedOnLeave(
  personId: string | null,
  from: IsoDate,
  to: IsoDate,
): Promise<{ project_id: string; project: string; person_id: string; days: number }[]> {
  return select(
    `select d.project_id, p.name as project, d.person_id, sum(d.load - d.cap)::float8 as days
     from (
       select s.project_id, s.person_id, s.date, sum(s.days) as load,
              case when h.date is not null then 0 else 1 - coalesce(max(t.days), 0) end as cap
       from staffed_load s
       left join time_off t on t.person_id = s.person_id and t.date = s.date
       left join holiday_override h on h.date = s.date and h.kind = 'added'
       where ($1::uuid is null or s.person_id = $1) and s.date between $2 and $3
       group by s.project_id, s.person_id, s.date, h.date
     ) d join project p on p.id = d.project_id
     where d.load > d.cap
     group by d.project_id, p.name, d.person_id`,
    [personId, from, to],
  )
}

/**
 * Démo : congé de Léa Fontaine posé après coup (17–18/12) sur des jours déjà
 * staffés, pour montrer l'alerte « Charge sur un congé » et l'action Déplacer….
 */
export async function lateLeaveDemo(): Promise<void> {
  await writeTx(async (tx) => {
    await tx.query(
      `insert into time_off (person_id, date, days)
       select p.id, d::date, 1 from person p, unnest(array['2026-12-17', '2026-12-18']) d
       where p.first_name = 'Léa' and p.last_name = 'Fontaine'
       on conflict (person_id, date) do update set days = excluded.days`,
    )
  })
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

/**
 * Colle des valeurs dans le staffing (écrasement, zéros compris). Un férié ou
 * un congé (dans la limite de 1 − congé du jour) ne reçoit pas la valeur, qui
 * n'est pas reportée ; une semaine dont le réalisé est validé n'est jamais
 * modifiée. `dryRun` : aperçu sans écrire.
 */
export async function pasteStaffedCells(
  projectId: string,
  cells: { personId: string; date: IsoDate; days: number }[],
  prestationFilter: string | null,
  dryRun = false,
): Promise<StaffedPasteResult> {
  const run = async (tx: Transaction): Promise<StaffedPasteResult> => {
    const m = await StaffingModel.load(tx, projectId)
    if (!m.hasReference) throw new Error('Aucune version du plan n’est enregistrée.')
    const keys = cells.map((c) => ({ personId: c.personId, date: c.date }))
    const { rows } = await tx.query<StaffedLoad>(
      `select s.prestation_id, s.person_id, s.generic_resource_id, s.date::text as date, s.days::float8 as days
       from staffed_load s join (select unnest($2::uuid[]) as p, unnest($3::date[]) as d) t on s.person_id = t.p and s.date = t.d
       where s.project_id = $1`,
      [projectId, keys.map((k) => k.personId), keys.map((k) => k.date)],
    )
    const { rows: people } = await tx.query<{ id: string; first_name: string }>(
      `select id, first_name from person where id = any($1::uuid[])`,
      [[...new Set(keys.map((k) => k.personId))]],
    )
    const who = new Map(people.map((p) => [p.id, p.first_name]))
    let changed = 0
    const missing: StaffedPasteResult['missing'] = []
    const gaps = new Map<string, number>()
    for (const c of cells) {
      const name = who.get(c.personId) ?? ''
      const target = Q(c.days)
      if (c.date < staffingFrontier()) {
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
    if (!dryRun) await m.flush(tx)
    const total = [...gaps.values()].reduce((a, b) => a + b, 0)
    return {
      message: `${changed} cellule${changed > 1 ? 's' : ''} modifiée${changed > 1 ? 's' : ''} (${total >= 0 ? '+' : '−'}${fmtQ(Math.round(Math.abs(total) * 4))} j).`,
      changed,
      missing,
      gaps,
      snapshot: { keys, rows },
    }
  }
  if (!dryRun) return writeTx(run)
  const db = await getDb()
  return db.transaction(run)
}

// ───────────── Congés saisis dans le staffing (« C ») ─────────────

export type LeaveSnapshot = StaffedSnapshot & { timeOff: { person_id: string; date: IsoDate; days: number }[] }

export type StaffedLeaveResult = Omit<StaffedPasteResult, 'snapshot'> & { snapshot: LeaveSnapshot }

/**
 * Saisie « C » (1 j) ou « 0,5C » dans le staffing : pose le congé de la personne
 * dans le référentiel (il vaut donc pour tous ses projets) ; 0 le retire. La
 * charge staffée du projet qui dépasse 1 − congé est retirée et redevient à
 * pourvoir ; celle des autres projets n'est pas touchée (alerte « Charge sur un
 * congé » de ces projets). Fériés, week-ends et semaines terminées sont refusés.
 */
export function setStaffedLeave(
  projectId: string,
  cells: { personId: string; date: IsoDate }[],
  days: number,
): Promise<StaffedLeaveResult> {
  if (days < 0 || days > 1 || days * 4 !== Math.trunc(days * 4)) throw new Error('Congé au pas de 0,25 j, 1 j au plus.')
  return writeTx(async (tx) => {
    const m = await StaffingModel.load(tx, projectId)
    const keys = cells.map((c) => ({ personId: c.personId, date: c.date }))
    const args = [keys.map((k) => k.personId), keys.map((k) => k.date)]
    const { rows } = await tx.query<StaffedLoad>(
      `select s.prestation_id, s.person_id, s.generic_resource_id, s.date::text as date, s.days::float8 as days
       from staffed_load s join (select unnest($2::uuid[]) as p, unnest($3::date[]) as d) t on s.person_id = t.p and s.date = t.d
       where s.project_id = $1`,
      [projectId, ...args],
    )
    const { rows: timeOff } = await tx.query<{ person_id: string; date: IsoDate; days: number }>(
      `select t.person_id, t.date::text as date, t.days::float8 as days
       from time_off t join (select unnest($1::uuid[]) as p, unnest($2::date[]) as d) k on t.person_id = k.p and t.date = k.d`,
      args,
    )
    const before = new Map(timeOff.map((t) => [`${t.person_id}|${t.date}`, t.days]))
    const { rows: people } = await tx.query<{ id: string; first_name: string }>(`select id, first_name from person where id = any($1::uuid[])`, [
      [...new Set(keys.map((k) => k.personId))],
    ])
    const who = new Map(people.map((p) => [p.id, p.first_name]))
    let changed = 0
    const missing: StaffedPasteResult['missing'] = []
    const gaps = new Map<string, number>()
    const removed = new Map<string, number>() // prestation → quarts retirés
    for (const c of cells) {
      const name = who.get(c.personId) ?? ''
      if (c.date < staffingFrontier()) {
        if (days > 0) missing.push({ date: c.date, q: days, why: 'semaine terminée', who: name })
        continue
      }
      if (isWeekend(c.date) || m.holidays.has(c.date)) {
        if (days > 0) missing.push({ date: c.date, q: days, why: 'férié', who: name })
        continue
      }
      if (Math.abs((before.get(`${c.personId}|${c.date}`) ?? 0) - days) < 0.001) continue
      if (days > 0) {
        await tx.query(
          `insert into time_off (person_id, date, days) values ($1, $2, $3)
           on conflict (person_id, date) do update set days = excluded.days`,
          [c.personId, c.date, days],
        )
      } else {
        await tx.query(`delete from time_off where person_id = $1 and date = $2`, [c.personId, c.date])
      }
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
    await m.flush(tx)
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
    return { message, changed, missing, gaps, snapshot: { keys, rows, timeOff } }
  })
}

/** Annule une saisie de congés : congés et charge staffée remis tels qu'ils étaient. */
export function restoreStaffedLeave(projectId: string, snap: LeaveSnapshot): Promise<void> {
  return writeTx(async (tx) => {
    await tx.query(
      `delete from time_off t using (select unnest($1::uuid[]) as p, unnest($2::date[]) as d) k
       where t.person_id = k.p and t.date = k.d`,
      [snap.keys.map((k) => k.personId), snap.keys.map((k) => k.date)],
    )
    if (snap.timeOff.length) {
      await tx.query(
        `insert into time_off (person_id, date, days)
         select unnest($1::uuid[]), unnest($2::date[]), unnest($3::numeric[])`,
        [snap.timeOff.map((t) => t.person_id), snap.timeOff.map((t) => t.date), snap.timeOff.map((t) => t.days)],
      )
    }
    await restoreStaffedRows(tx, projectId, snap)
  })
}

/** Annule un collage : remet les journées telles qu'elles étaient. */
export function restoreStaffedCells(projectId: string, snap: StaffedSnapshot): Promise<void> {
  return writeTx((tx) => restoreStaffedRows(tx, projectId, snap))
}

async function restoreStaffedRows(tx: Transaction, projectId: string, snap: StaffedSnapshot): Promise<void> {
  {
    await tx.query(
      `delete from staffed_load s using (select unnest($2::uuid[]) as p, unnest($3::date[]) as d) t
       where s.project_id = $1 and s.person_id = t.p and s.date = t.d`,
      [projectId, snap.keys.map((k) => k.personId), snap.keys.map((k) => k.date)],
    )
    if (snap.rows.length) {
      await tx.query(
        `insert into staffed_load (project_id, person_id, prestation_id, generic_resource_id, date, days)
         select $1, unnest($2::uuid[]), unnest($3::uuid[]), unnest($4::uuid[]), unnest($5::date[]), unnest($6::numeric[])`,
        [
          projectId,
          snap.rows.map((r) => r.person_id),
          snap.rows.map((r) => r.prestation_id),
          snap.rows.map((r) => r.generic_resource_id),
          snap.rows.map((r) => r.date),
          snap.rows.map((r) => r.days),
        ],
      )
    }
  }
}
