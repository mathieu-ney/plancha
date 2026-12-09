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
import { eachDay, fmtShort, isWeekend, type IsoDate } from '../domain/dates'
import { holidaySet } from '../domain/holidays'
import { coverDay, imputeStaffing, type CoverageSlot } from '../domain/staffing'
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
  const [prestations, lines, resources, planned, staffed, timeOff, elsewhere] = await Promise.all([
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
  }
}

export async function getStaffing(projectId: string): Promise<StaffingData> {
  const { project: _p, ...data } = await loadData((sql, params) => select(sql, params ?? []), projectId)
  return data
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
      throw new Error(`${fmtShort(date)} : ${fmtQ(cap)} j disponible au plus (congé ce jour-là).`)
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

  private applyParts(personId: string, date: IsoDate, parts: Map<string, number>, prefer: string) {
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
      if (d < from || d > to) continue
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
