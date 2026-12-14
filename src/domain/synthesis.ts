/**
 * Synthèses (SPEC §4.3, §4.4, §4.5, vues Projet et Alertes), toujours sur la
 * version de référence du plan. Calculs purs : la couche données fournit les
 * charges brutes, ce module en tire indicateurs, tableau et alertes.
 */
import { addDays, diffDays, isWeekend, mondayOf, type IsoDate } from './dates'
import { lineKey, type VersionContent } from './planTable'
import { cjmAt, type CjmEntry } from './valuation'

export type SynthesisInput = {
  today: IsoDate
  /** Seuil de marge du projet (ex. 0,2). */
  threshold: number
  phases: { id: string; name: string; start_date: IsoDate; end_date: IsoDate }[]
  prestations: { id: string; phase_id: string; label: string; sort_order: number }[]
  roles: { id: string; code: string; label: string; cjm: CjmEntry[] }[]
  holidays: Set<IsoDate>
  /** Contenu de la version de référence. */
  ref: VersionContent
  /** Marge du plan de charge de la version de référence (lignes valorisées). */
  planMargin: { value: number; rate: number | null }
  resources: { id: string; role_id: string; label: string; rank: number }[]
  planned: { prestation_id: string; generic_resource_id: string; date: IsoDate; days: number }[]
  staffed: { prestation_id: string; person_id: string; generic_resource_id: string | null; date: IsoDate; days: number }[]
  actual: { prestation_id: string; person_id: string; date: IsoDate; days: number }[]
  /** Semaines validées : `${personne}|${lundi}`. */
  validated: Set<string>
  /** Semaines saisies mais non validées : `${personne}|${lundi}`. */
  entered: Set<string>
  /** Rôle de chaque membre du projet. */
  memberRole: Map<string, string>
  memberName: Map<string, string>
  /** Coûts hors équipe réels. */
  extraActual: { extra_cost_id: string; date: IsoDate; amount: number }[]
  /** Congés des membres : `${personne}|${date}` → jours. */
  timeOff: Map<string, number>
  /** Charge staffée des membres sur leurs autres projets, par jour. */
  elsewhere: { person_id: string; date: IsoDate; project: string; days: number }[]
}

// ───────────── Vue Projet ─────────────

export type Days = { plan: number; prevu: number; actual: number; raf: number }

export type RoleLine = Days & {
  roleId: string
  /** Arrivée et sortie (premier et dernier jour prévu). */
  arrival: IsoDate | null
  departure: IsoDate | null
  /** Reste à pourvoir des ressources génériques. */
  toStaff: number
}

export type Money = {
  budget: number
  /** Consommé : réalisé validé valorisé + coûts hors équipe réels. */
  consumed: number
  /** Attendu à date. */
  expected: number
  /** Coût final prévu. */
  finalCost: number
  /** Marge prévue (= Restant) et taux. */
  margin: number
  rate: number | null
}

export type PrestationSynthesis = {
  id: string
  label: string
  phaseId: string
  days: Days
  money: Money
  roles: RoleLine[]
  /** Consommé en avance de plus de 5 % sur l'attendu. */
  ahead: boolean
}

export type PhaseSynthesis = { id: string; name: string; days: Days; money: Money; prestations: PrestationSynthesis[] }

export type Verdict = 'good' | 'warn' | 'bad' | 'none'

export type ProjectSynthesis = {
  phases: PhaseSynthesis[]
  total: { days: Days; money: Money }
  whereNow: {
    verdict: Verdict
    label: string
    consumed: number
    expected: number
    gap: number
    main: PrestationSynthesis | null
    /** L'attendu court jusqu'à la fin de la dernière semaine terminée (le réalisé se valide par semaine). */
    cutoff: IsoDate
    /** Semaines terminées dont le réalisé n'est pas validé (consommé incomplet). */
    unvalidatedWeeks: number
  }
  whereGoing: { verdict: Verdict; rate: number | null; margin: number; planRate: number | null; threshold: number }
  toFix: {
    staffedFuture: number
    toStaffFuture: number
    nextArrival: { label: string; date: IsoDate } | null
  }
}

const emptyDays = (): Days => ({ plan: 0, prevu: 0, actual: 0, raf: 0 })
const emptyMoney = (): Money => ({ budget: 0, consumed: 0, expected: 0, finalCost: 0, margin: 0, rate: null })
const addDaysTo = (a: Days, b: Days) => {
  a.plan += b.plan
  a.prevu += b.prevu
  a.actual += b.actual
  a.raf += b.raf
}
const addMoney = (a: Money, b: Money) => {
  a.budget += b.budget
  a.consumed += b.consumed
  a.expected += b.expected
  a.finalCost += b.finalCost
}
const finishMoney = (m: Money): Money => ({ ...m, margin: m.budget - m.finalCost, rate: m.budget > 0 ? (m.budget - m.finalCost) / m.budget : null })

/** Reste à pourvoir par ressource générique, jour et prestation (plan de référence − staffing qui la couvre). */
export function remainingToStaff(input: Pick<SynthesisInput, 'planned' | 'staffed'>) {
  const covered = new Map<string, number>()
  for (const s of input.staffed) {
    if (!s.generic_resource_id) continue
    const k = `${s.generic_resource_id}|${s.date}|${s.prestation_id}`
    covered.set(k, (covered.get(k) ?? 0) + s.days)
  }
  const out: { prestation_id: string; generic_resource_id: string; date: IsoDate; days: number }[] = []
  for (const p of input.planned) {
    const left = p.days - (covered.get(`${p.generic_resource_id}|${p.date}|${p.prestation_id}`) ?? 0)
    if (left > 0.001) out.push({ ...p, days: left })
  }
  return out
}

export function buildProjectSynthesis(input: SynthesisInput): ProjectSynthesis {
  const { today } = input
  // Attendu à date : jusqu'au dimanche de la dernière semaine terminée.
  const cutoff = addDays(mondayOf(today), -1)
  const roleById = new Map(input.roles.map((r) => [r.id, r]))
  const genericRole = new Map(input.resources.map((g) => [g.id, g.role_id]))
  const cjmCache = new Map<string, number>()
  const cjm = (roleId: string | undefined, d: IsoDate) => {
    if (!roleId) return 0
    const k = `${roleId}|${d}`
    let v = cjmCache.get(k)
    if (v === undefined) {
      v = cjmAt(roleById.get(roleId)?.cjm ?? [], d) ?? 0
      cjmCache.set(k, v)
    }
    return v
  }
  const remaining = remainingToStaff(input)
  const inRef = (p: string) => input.ref.budgets.has(p)

  type Acc = {
    days: Days
    consumedTeam: number
    expectedTeam: number
    futureCost: number
    roles: Map<string, RoleLine>
    firstPlanned: IsoDate | null
    lastPlanned: IsoDate | null
  }
  const acc = new Map<string, Acc>()
  const get = (p: string) => {
    let a = acc.get(p)
    if (!a) {
      a = { days: emptyDays(), consumedTeam: 0, expectedTeam: 0, futureCost: 0, roles: new Map(), firstPlanned: null, lastPlanned: null }
      acc.set(p, a)
    }
    return a
  }
  const role = (a: Acc, roleId: string) => {
    let r = a.roles.get(roleId)
    if (!r) {
      r = { roleId, ...emptyDays(), arrival: null, departure: null, toStaff: 0 }
      a.roles.set(roleId, r)
    }
    return r
  }
  const span = (r: RoleLine, d: IsoDate) => {
    if (!r.arrival || d < r.arrival) r.arrival = d
    if (!r.departure || d > r.departure) r.departure = d
  }

  // Plan : lignes de charge de la référence.
  for (const [key, days] of input.ref.lines) {
    const [p, r] = key.split('|')
    if (!inRef(p)) continue
    const a = get(p)
    a.days.plan += days
    role(a, r).plan += days
  }
  // Attendu à date : charge planifiée au jour jusqu'à aujourd'hui, valorisée.
  for (const pl of input.planned) {
    const a = get(pl.prestation_id)
    if (!a.firstPlanned || pl.date < a.firstPlanned) a.firstPlanned = pl.date
    if (!a.lastPlanned || pl.date > a.lastPlanned) a.lastPlanned = pl.date
    if (pl.date <= cutoff) a.expectedTeam += pl.days * cjm(genericRole.get(pl.generic_resource_id), pl.date)
  }
  // Prévu = staffing + reste à pourvoir. Coût à venir : staffing des jours non encore validés + reste à pourvoir à venir.
  for (const s of input.staffed) {
    const r = input.memberRole.get(s.person_id)
    const a = get(s.prestation_id)
    a.days.prevu += s.days
    if (r) {
      const rl = role(a, r)
      rl.prevu += s.days
      span(rl, s.date)
    }
    // Reste à faire : staffing pas encore consommé (à venir, ou semaine non validée).
    const validatedWeek = input.validated.has(`${s.person_id}|${mondayOf(s.date)}`)
    if (s.date >= today || !validatedWeek) {
      a.days.raf += s.days
      if (r) role(a, r).raf += s.days
      a.futureCost += s.days * cjm(r, s.date)
    }
  }
  for (const rm of remaining) {
    const r = genericRole.get(rm.generic_resource_id)
    const a = get(rm.prestation_id)
    a.days.prevu += rm.days
    if (r) {
      const rl = role(a, r)
      rl.prevu += rm.days
      span(rl, rm.date)
      rl.toStaff += rm.days
      rl.raf += rm.days
    }
    // Le reste à pourvoir, même passé, reste à faire : personne ne l'a réalisé.
    a.days.raf += rm.days
    a.futureCost += rm.days * cjm(r, rm.date)
  }
  // Réalisé : semaines validées.
  for (const ac of input.actual) {
    if (!input.validated.has(`${ac.person_id}|${mondayOf(ac.date)}`)) continue
    const r = input.memberRole.get(ac.person_id)
    const a = get(ac.prestation_id)
    a.days.actual += ac.days
    if (r) role(a, r).actual += ac.days
    a.consumedTeam += ac.days * cjm(r, ac.date)
  }

  // Coûts hors équipe : réels (consommé), budgétés au prorata du temps (attendu), non engagés (coût final).
  const extraActualBy = new Map<string, number>()
  for (const e of input.extraActual) extraActualBy.set(e.extra_cost_id, (extraActualBy.get(e.extra_cost_id) ?? 0) + e.amount)

  const prestations = input.prestations
    .filter((p) => inRef(p.id))
    .sort((a, b) => a.sort_order - b.sort_order || a.label.localeCompare(b.label))
  const synth = (p: (typeof prestations)[number]): PrestationSynthesis => {
    const a = get(p.id)
    const costs = input.ref.extraCosts.filter((e) => e.prestation_id === p.id)
    let extraConsumed = 0
    let extraExpected = 0
    let extraFuture = 0
    // Temps écoulé de la prestation : du premier au dernier jour planifié.
    const elapsed =
      !a.firstPlanned || !a.lastPlanned
        ? 0
        : cutoff < a.firstPlanned
          ? 0
          : cutoff >= a.lastPlanned
            ? 1
            : (diffDays(a.firstPlanned, cutoff) + 1) / (diffDays(a.firstPlanned, a.lastPlanned) + 1)
    for (const c of costs) {
      const real = extraActualBy.get(c.id) ?? 0
      extraConsumed += real
      extraExpected += c.amount * elapsed
      extraFuture += Math.max(0, c.amount - real)
    }
    const consumed = a.consumedTeam + extraConsumed
    const expected = a.expectedTeam + extraExpected
    const money = finishMoney({
      budget: input.ref.budgets.get(p.id) ?? 0,
      consumed,
      expected,
      finalCost: consumed + a.futureCost + extraFuture,
      margin: 0,
      rate: null,
    })
    return {
      id: p.id,
      label: p.label,
      phaseId: p.phase_id,
      days: a.days,
      money,
      roles: [...a.roles.values()].sort(
        (x, y) => input.roles.findIndex((r) => r.id === x.roleId) - input.roles.findIndex((r) => r.id === y.roleId),
      ),
      ahead: expected > 0 && consumed > expected * 1.05,
    }
  }

  const all = prestations.map(synth)
  const total = { days: emptyDays(), money: emptyMoney() }
  const phases: PhaseSynthesis[] = input.phases
    .map((ph) => {
      const list = all.filter((p) => p.phaseId === ph.id)
      const days = emptyDays()
      const money = emptyMoney()
      for (const p of list) {
        addDaysTo(days, p.days)
        addMoney(money, p.money)
      }
      addDaysTo(total.days, days)
      addMoney(total.money, money)
      return { id: ph.id, name: ph.name, days, money: finishMoney(money), prestations: list }
    })
    .filter((p) => p.prestations.length > 0)
  total.money = finishMoney(total.money)

  // Où en est-on ? consommé face à l'attendu à date (±5 %).
  const { consumed, expected } = total.money
  const gap = consumed - expected
  const ratio = expected > 0 ? consumed / expected : null
  const main = all.reduce<PrestationSynthesis | null>(
    (best, p) =>
      Math.abs(p.money.consumed - p.money.expected) > (best ? Math.abs(best.money.consumed - best.money.expected) : 0) ? p : best,
    null,
  )
  const whereNow =
    ratio === null
      ? { verdict: 'none' as Verdict, label: 'Rien d’attendu à date' }
      : ratio > 1.05
        ? { verdict: 'warn' as Verdict, label: 'En avance' }
        : ratio < 0.95
          ? { verdict: 'warn' as Verdict, label: 'En retard' }
          : { verdict: 'good' as Verdict, label: 'Conforme' }

  // Où va-t-on ? marge prévue face au seuil.
  const rate = total.money.rate
  const whereGoing = {
    verdict: (rate === null ? 'none' : rate >= input.threshold ? 'good' : rate >= 0 ? 'warn' : 'bad') as Verdict,
    rate,
    margin: total.money.margin,
    planRate: input.planMargin.rate,
    threshold: input.threshold,
  }

  // Ce qui reste à régler : couverture du staffing à venir et prochaine arrivée à pourvoir.
  const staffedFuture = input.staffed.filter((s) => s.date >= today).reduce((s, x) => s + x.days, 0)
  const future = remaining.filter((r) => r.date >= today)
  const toStaffFuture = future.reduce((s, x) => s + x.days, 0)
  const first = future.reduce<(typeof future)[number] | null>((b, r) => (!b || r.date < b.date ? r : b), null)
  const nextArrival = first
    ? { label: input.resources.find((g) => g.id === first.generic_resource_id)?.label ?? '?', date: first.date }
    : null

  return {
    phases,
    total,
    whereNow: {
      ...whereNow,
      consumed,
      expected,
      gap,
      main,
      cutoff,
      unvalidatedWeeks: new Set(
        input.staffed
          .filter((x) => x.date <= cutoff && !input.validated.has(`${x.person_id}|${mondayOf(x.date)}`))
          .map((x) => mondayOf(x.date)),
      ).size,
    },
    whereGoing,
    toFix: { staffedFuture, toStaffFuture, nextArrival },
  }
}

// ───────────── Alertes ─────────────

export type Alert =
  | { kind: 'total'; level: 'high'; roleId: string; prestationId: string; plan: number; staffed: number; toStaff: number }
  | {
      kind: 'leave'
      level: 'high'
      personId: string
      roleId: string | undefined
      from: IsoDate
      to: IsoDate
      dates: IsoDate[]
      excess: number
      reason: 'congé' | 'férié'
    }
  | { kind: 'soon'; level: 'high'; genericId: string; date: IsoDate; staffed: number; toStaff: number }
  | { kind: 'outside'; level: 'low'; personId: string; prestationId: string; before: number; after: number; from: IsoDate; to: IsoDate }
  | {
      kind: 'overload'
      level: 'low'
      personId: string
      from: IsoDate
      to: IsoDate
      /** Nombre de jours en surcharge sur la période. */
      days: number
      max: number
      byProject: { project: string; days: number }[]
    }
  | { kind: 'unvalidated'; level: 'low'; week: IsoDate; people: string[] }

/** Regroupe des dates triées en périodes de jours ouvrés consécutifs. */
export function groupPeriods(dates: IsoDate[], holidays: Set<IsoDate>): IsoDate[][] {
  const out: IsoDate[][] = []
  for (const d of [...dates].sort()) {
    const last = out[out.length - 1]
    if (last) {
      // Jour ouvré suivant le dernier jour du groupe.
      let next = addDays(last[last.length - 1], 1)
      while (isWeekend(next) || holidays.has(next)) next = addDays(next, 1)
      if (next === d) {
        last.push(d)
        continue
      }
    }
    out.push([d])
  }
  return out
}

export function buildAlerts(input: SynthesisInput, projectName: string): Alert[] {
  const { today, holidays } = input
  const alerts: Alert[] = []
  const remaining = remainingToStaff(input)
  const prestaPhase = new Map(input.prestations.map((p) => [p.id, input.phases.find((ph) => ph.id === p.phase_id)]))

  // Total staffé ≠ plan, par rôle × prestation (× phase).
  const staffedBy = new Map<string, number>()
  for (const s of input.staffed) {
    const r = input.memberRole.get(s.person_id)
    if (r) staffedBy.set(lineKey(s.prestation_id, r), (staffedBy.get(lineKey(s.prestation_id, r)) ?? 0) + s.days)
  }
  const genericRole = new Map(input.resources.map((g) => [g.id, g.role_id]))
  const toStaffBy = new Map<string, number>()
  for (const rm of remaining) {
    const k = lineKey(rm.prestation_id, genericRole.get(rm.generic_resource_id) ?? '')
    toStaffBy.set(k, (toStaffBy.get(k) ?? 0) + rm.days)
  }
  const keys = new Set([...[...input.ref.lines.keys()].filter((k) => input.ref.budgets.has(k.split('|')[0])), ...staffedBy.keys()])
  for (const k of keys) {
    const [prestationId, roleId] = k.split('|')
    const plan = input.ref.lines.get(k) ?? 0
    const staffed = staffedBy.get(k) ?? 0
    if (Math.abs(plan - staffed) > 0.001) {
      alerts.push({ kind: 'total', level: 'high', roleId, prestationId, plan, staffed, toStaff: toStaffBy.get(k) ?? 0 })
    }
  }

  // Charge sur un congé ou un férié (jours à venir).
  const dayLoad = new Map<string, number>()
  for (const s of input.staffed) {
    if (s.date < today) continue
    const k = `${s.person_id}|${s.date}`
    dayLoad.set(k, (dayLoad.get(k) ?? 0) + s.days)
  }
  const conflicts = new Map<string, { dates: IsoDate[]; excess: number; holiday: boolean }>()
  for (const [k, load] of dayLoad) {
    const [person, date] = k.split('|')
    const cap = holidays.has(date) ? 0 : 1 - (input.timeOff.get(k) ?? 0)
    if (load <= cap + 0.001) continue
    const c = conflicts.get(person) ?? { dates: [], excess: 0, holiday: false }
    c.dates.push(date)
    c.excess += load - cap
    c.holiday ||= holidays.has(date)
    conflicts.set(person, c)
  }
  for (const [person, c] of conflicts) {
    for (const period of groupPeriods(c.dates, holidays)) {
      const excess = period.reduce((s, d) => {
        const k = `${person}|${d}`
        return s + (dayLoad.get(k) ?? 0) - (holidays.has(d) ? 0 : 1 - (input.timeOff.get(k) ?? 0))
      }, 0)
      alerts.push({
        kind: 'leave',
        level: 'high',
        personId: person,
        roleId: input.memberRole.get(person),
        from: period[0],
        to: period[period.length - 1],
        dates: period,
        excess,
        reason: period.every((d) => holidays.has(d)) ? 'férié' : 'congé',
      })
    }
  }

  // Poste à pourvoir bientôt : arrivée dans moins de 3 semaines sans personne nommée.
  const horizon = addDays(today, 21)
  const firstLeft = new Map<string, IsoDate>()
  const leftTotal = new Map<string, number>()
  for (const rm of remaining) {
    if (rm.date < today) continue
    const f = firstLeft.get(rm.generic_resource_id)
    if (!f || rm.date < f) firstLeft.set(rm.generic_resource_id, rm.date)
    leftTotal.set(rm.generic_resource_id, (leftTotal.get(rm.generic_resource_id) ?? 0) + rm.days)
  }
  const coveredBy = new Map<string, number>()
  for (const s of input.staffed) {
    if (s.generic_resource_id) coveredBy.set(s.generic_resource_id, (coveredBy.get(s.generic_resource_id) ?? 0) + s.days)
  }
  // Seules les ressources qui n'ont pas encore commencé : premier jour planifié à venir.
  const firstPlanned = new Map<string, IsoDate>()
  for (const p of input.planned) {
    const f = firstPlanned.get(p.generic_resource_id)
    if (!f || p.date < f) firstPlanned.set(p.generic_resource_id, p.date)
  }
  for (const [g, d] of firstLeft) {
    const start = firstPlanned.get(g)
    if (start && start >= today && d < horizon) {
      alerts.push({ kind: 'soon', level: 'high', genericId: g, date: d, staffed: coveredBy.get(g) ?? 0, toStaff: leftTotal.get(g) ?? 0 })
    }
  }

  // Hors phase : charge staffée en dehors de la phase de sa prestation (jours à venir).
  const outside = new Map<string, { before: number; after: number; from: IsoDate; to: IsoDate }>()
  for (const s of input.staffed) {
    if (s.date < today) continue
    const ph = prestaPhase.get(s.prestation_id)
    if (!ph || (s.date >= ph.start_date && s.date <= ph.end_date)) continue
    const k = `${s.person_id}|${s.prestation_id}`
    const o = outside.get(k) ?? { before: 0, after: 0, from: s.date, to: s.date }
    if (s.date < ph.start_date) o.before += s.days
    else o.after += s.days
    if (s.date < o.from) o.from = s.date
    if (s.date > o.to) o.to = s.date
    outside.set(k, o)
  }
  for (const [k, o] of outside) {
    const [personId, prestationId] = k.split('|')
    alerts.push({ kind: 'outside', level: 'low', personId, prestationId, ...o })
  }

  // Surcharge : plus d'1 j par jour, tous projets confondus (jours à venir).
  const other = new Map<string, { project: string; days: number }[]>()
  for (const e of input.elsewhere) {
    if (e.date < today) continue
    const k = `${e.person_id}|${e.date}`
    other.set(k, [...(other.get(k) ?? []), { project: e.project, days: e.days }])
  }
  const overDays = new Map<string, IsoDate[]>()
  const overLoad = new Map<string, number>()
  for (const k of new Set([...dayLoad.keys(), ...other.keys()])) {
    const total = (dayLoad.get(k) ?? 0) + (other.get(k) ?? []).reduce((s, x) => s + x.days, 0)
    if (total <= 1.001) continue
    const [person, date] = k.split('|')
    if (!input.memberRole.has(person)) continue
    overDays.set(person, [...(overDays.get(person) ?? []), date])
    overLoad.set(k, total)
  }
  // Une alerte par personne : les surcharges récurrentes (un jour par semaine) ne se répètent pas.
  for (const [person, dates] of overDays) {
    const period = [...dates].sort()
    const byProject = new Map<string, number>()
    for (const d of period) {
      byProject.set(projectName, (byProject.get(projectName) ?? 0) + (dayLoad.get(`${person}|${d}`) ?? 0))
      for (const o of other.get(`${person}|${d}`) ?? []) byProject.set(o.project, (byProject.get(o.project) ?? 0) + o.days)
    }
    alerts.push({
      kind: 'overload',
      level: 'low',
      personId: person,
      from: period[0],
      to: period[period.length - 1],
      days: period.length,
      max: Math.max(...period.map((d) => overLoad.get(`${person}|${d}`) ?? 0)),
      byProject: [...byProject].map(([project, days]) => ({ project, days })),
    })
  }

  // Réalisé non validé : semaines terminées (avant la semaine en cours, SPEC §3.5) avec du staffing ou une saisie non validée.
  const weeks = new Map<IsoDate, Set<string>>()
  for (const s of input.staffed) {
    const w = mondayOf(s.date)
    if (w >= mondayOf(today)) continue
    if (input.validated.has(`${s.person_id}|${w}`)) continue
    weeks.set(w, (weeks.get(w) ?? new Set()).add(s.person_id))
  }
  for (const k of input.entered) {
    const [person, w] = k.split('|')
    if (w >= mondayOf(today)) continue
    weeks.set(w, (weeks.get(w) ?? new Set()).add(person))
  }
  for (const [week, people] of [...weeks].sort(([a], [b]) => a.localeCompare(b))) {
    alerts.push({
      kind: 'unvalidated',
      level: 'low',
      week,
      people: [...people].map((p) => input.memberName.get(p) ?? '?').sort(),
    })
  }
  return alerts
}

// ───────────── Déplacer… (charge sur un congé) ─────────────

/**
 * Ramène la charge d'un jour (quarts par prestation) à la capacité : retire
 * d'abord sur la prestation la plus chargée. Renvoie ce qui reste et ce qui est à déplacer.
 */
export function trimToCapacity(parts: Map<string, number>, cap: number): { kept: Map<string, number>; removed: Map<string, number> } {
  const kept = new Map(parts)
  const removed = new Map<string, number>()
  let excess = [...parts.values()].reduce((a, b) => a + b, 0) - Math.max(0, cap)
  while (excess > 0) {
    const [p, q] = [...kept].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]
    const take = Math.min(q, excess)
    if (q - take > 0) kept.set(p, q - take)
    else kept.delete(p)
    removed.set(p, (removed.get(p) ?? 0) + take)
    excess -= take
  }
  return { kept, removed }
}
