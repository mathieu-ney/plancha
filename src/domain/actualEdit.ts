/**
 * Saisie du réalisé dans le calendrier du Staffing (SPEC §3.5, §4.6, 1.6), en
 * code pur. Une semaine d'une personne est « suggérée » (le staffing compte
 * comme réalisé) ou « saisie » (le réalisé fait foi, zéros compris) ; elle passe
 * en saisie dès qu'une valeur y change, son staffing étant alors recopié comme
 * réalisé. Les commandes renvoient les semaines à réécrire ; la couche src/data
 * charge l'état, appelle la commande et écrit (docs/PERF-LOTS.md, lot C).
 */
import { imputeActual, isActualDay, type WeekState } from './actuals'
import { addDays, isWeekend, mondayOf, type IsoDate } from './dates'
import { fmtQ } from './format'

export type PersonDayLoad = { person_id: string; prestation_id: string; date: IsoDate; days: number }

/** Réalisé des semaines concernées par une saisie. */
export type ActualEditState = {
  /** Premier jour encore en mode staffing : le lundi de la semaine en cours. */
  frontier: IsoDate
  /** Fériés, au moins sur les dates saisies. */
  holidays: Set<IsoDate>
  people: { id: string; first_name: string }[]
  /** Semaines saisies (au moins celles concernées). */
  weeks: { person_id: string; week_start: IsoDate }[]
  /** Réalisé saisi : au moins celui des semaines concernées. */
  actual: PersonDayLoad[]
  /** Staffing, toutes ressources confondues : au moins celui des semaines concernées. */
  staffed: PersonDayLoad[]
}

/** Semaine d'une personne : son état et son réalisé (lundi → vendredi). */
export type ActualWeek = { personId: string; monday: IsoDate; state: WeekState; rows: PersonDayLoad[] }

/** Semaine telle qu'avant une saisie (pour Ctrl + Z). */
export type ActualSnapshot = { weeks: ActualWeek[] }

/** Semaines à réécrire : réalisé du lundi au vendredi remplacé, état « saisie » posé ou retiré. */
export type ActualChanges = { weeks: ActualWeek[] }

export type ActualPasteResult = {
  message: string
  changed: number
  missing: { date: IsoDate; q: number; why: string; who: string }[]
  gaps: Map<string, number>
  snapshot: ActualSnapshot
}

export const NEED_PRESTATION = 'prestation à choisir'
const Qa = (d: number) => Math.round(d * 4)
const friday = (monday: IsoDate) => addDays(monday, 4)

/** Réalisé en mémoire, par semaine de personne. */
class ActualModel {
  private entered = new Set<string>() // personne|lundi
  private actual = new Map<string, Map<string, number>>() // personne|date → prestation → jours
  private staffed = new Map<string, Map<string, number>>() // personne|date → prestation → jours
  private touched = new Map<string, { personId: string; monday: IsoDate }>()

  constructor(state: ActualEditState) {
    for (const w of state.weeks) this.entered.add(`${w.person_id}|${w.week_start}`)
    const add = (into: Map<string, Map<string, number>>, r: PersonDayLoad) => {
      const k = `${r.person_id}|${r.date}`
      const m = into.get(k) ?? new Map<string, number>()
      m.set(r.prestation_id, (m.get(r.prestation_id) ?? 0) + r.days)
      into.set(k, m)
    }
    for (const r of state.actual) add(this.actual, r)
    for (const r of state.staffed) add(this.staffed, r)
  }

  state(personId: string, monday: IsoDate): WeekState {
    return this.entered.has(`${personId}|${monday}`) ? 'entered' : 'suggested'
  }

  /** Réalisé saisi d'une semaine (lundi → vendredi). */
  weekRows(personId: string, monday: IsoDate): PersonDayLoad[] {
    const out: PersonDayLoad[] = []
    for (let d = monday; d <= friday(monday); d = addDays(d, 1))
      for (const [prestation_id, days] of this.actual.get(`${personId}|${d}`) ?? []) out.push({ person_id: personId, prestation_id, date: d, days })
    return out
  }

  /** Parts du jour telles qu'affichées : la proposition du staffing tant que la semaine n'est pas saisie. */
  dayParts(personId: string, date: IsoDate): Map<string, number> {
    const src = this.state(personId, mondayOf(date)) === 'suggested' ? this.staffed : this.actual
    return new Map([...(src.get(`${personId}|${date}`) ?? [])].map(([p, d]) => [p, Qa(d)]))
  }

  /** Prestation la plus staffée de la semaine (imputation d'un ajout sur un jour vide). */
  mostStaffed(personId: string, monday: IsoDate): string | null {
    const sum = new Map<string, number>()
    for (let d = monday; d <= friday(monday); d = addDays(d, 1))
      for (const [p, x] of this.staffed.get(`${personId}|${d}`) ?? []) sum.set(p, (sum.get(p) ?? 0) + x)
    let best: string | null = null
    for (const [p, x] of sum) if (best === null || x > sum.get(best)!) best = p
    return best
  }

  /** Passe une semaine suggérée en saisie : le staffing de la semaine est recopié comme réalisé. */
  materialize(personId: string, monday: IsoDate) {
    const k = `${personId}|${monday}`
    this.touched.set(k, { personId, monday })
    if (this.entered.has(k)) return
    for (let d = monday; d <= friday(monday); d = addDays(d, 1)) {
      const s = this.staffed.get(`${personId}|${d}`)
      const into = this.actual.get(`${personId}|${d}`) ?? new Map<string, number>()
      for (const [p, x] of s ?? []) into.set(p, (into.get(p) ?? 0) + x)
      if (into.size) this.actual.set(`${personId}|${d}`, into)
    }
    this.entered.add(k)
  }

  setActual(personId: string, date: IsoDate, prestationId: string, days: number) {
    const k = `${personId}|${date}`
    const m = this.actual.get(k) ?? new Map<string, number>()
    if (days > 0) m.set(prestationId, days)
    else m.delete(prestationId)
    this.actual.set(k, m)
  }

  changes(): ActualChanges {
    return {
      weeks: [...this.touched.values()].map((w) => ({
        ...w,
        state: this.state(w.personId, w.monday),
        rows: this.weekRows(w.personId, w.monday),
      })),
    }
  }
}

/**
 * Écrit du réalisé jour par jour (écrasement, zéros compris). Seules les
 * semaines terminées sont modifiables ; un férié ne reçoit rien ; un congé ne
 * bloque pas. `scope` : prestation imposée (calendrier regroupé par prestation) ;
 * sinon imputation `imputeActual`. Une semaine proposée passe à l'état « saisie »
 * dès qu'une valeur y change.
 */
export function applyActual(
  state: ActualEditState,
  cmd: { cells: { personId: string; date: IsoDate; days: number }[]; scope: string | null },
): ActualPasteResult & { changes: ActualChanges } {
  const { cells, scope } = cmd
  const m = new ActualModel(state)
  const who = new Map(state.people.map((p) => [p.id, p.first_name]))
  const weeks = new Map<string, ActualWeek>()
  const missing: ActualPasteResult['missing'] = []
  const gaps = new Map<string, number>()
  let changed = 0
  for (const c of cells) {
    const name = who.get(c.personId) ?? ''
    const target = Qa(c.days)
    if (target < 0 || target > 4 || c.days * 4 !== Math.trunc(c.days * 4)) throw new Error('Charge au pas de 0,25 j, entre 0 et 1.')
    if (!isActualDay(c.date, state.frontier)) {
      missing.push({ date: c.date, q: c.days, why: 'semaine pas terminée', who: name })
      continue
    }
    if (isWeekend(c.date)) continue
    if (state.holidays.has(c.date)) {
      if (target > 0) missing.push({ date: c.date, q: c.days, why: 'férié', who: name })
      continue
    }
    const monday = mondayOf(c.date)
    const wk = `${c.personId}|${monday}`
    if (!weeks.has(wk)) weeks.set(wk, { personId: c.personId, monday, state: m.state(c.personId, monday), rows: m.weekRows(c.personId, monday) })
    const parts = m.dayParts(c.personId, c.date)
    const before = [...parts.values()].reduce((a, b) => a + b, 0)
    let next: Map<string, number> | null
    if (scope) {
      const others = before - (parts.get(scope) ?? 0)
      if (others + target > 4) {
        missing.push({ date: c.date, q: c.days, why: 'plus de 1 j ce jour-là', who: name })
        continue
      }
      next = new Map(parts).set(scope, target)
    } else {
      next = imputeActual(parts, target, m.mostStaffed(c.personId, monday))
      if (!next) {
        if (target > 0) missing.push({ date: c.date, q: c.days, why: NEED_PRESTATION, who: name })
        continue
      }
    }
    const after = [...next.values()].reduce((a, b) => a + b, 0)
    if ([...next].every(([p, q]) => (parts.get(p) ?? 0) === q)) continue
    m.materialize(c.personId, monday)
    for (const [p, q] of next) {
      if ((parts.get(p) ?? 0) === q) continue
      m.setActual(c.personId, c.date, p, q / 4)
    }
    changed++
    gaps.set(c.personId, (gaps.get(c.personId) ?? 0) + (after - before) / 4)
  }
  const total = [...gaps.values()].reduce((a, b) => a + b, 0)
  return {
    message: `${changed} cellule${changed > 1 ? 's' : ''} de réalisé modifiée${changed > 1 ? 's' : ''} (${total >= 0 ? '+' : '−'}${fmtQ(Qa(total))} j).`,
    changed,
    missing,
    gaps,
    snapshot: { weeks: [...weeks.values()] },
    changes: m.changes(),
  }
}

/** Annule une saisie : les semaines touchées reprennent leur état et leur réalisé d'avant. */
export function restoreActualCells(snap: ActualSnapshot): ActualChanges {
  return { weeks: snap.weeks.map((w) => ({ ...w, rows: w.state === 'suggested' ? [] : w.rows })) }
}

/** Abandonne la saisie d'une semaine : elle reprend la proposition du staffing. */
export function resetWeekToStaffing(personId: string, monday: IsoDate): ActualChanges {
  return { weeks: [{ personId, monday, state: 'suggested', rows: [] }] }
}

/** Passe une semaine suggérée en saisie : son staffing est recopié comme réalisé (rien si déjà saisie). */
export function materializeWeek(state: ActualEditState, personId: string, monday: IsoDate): ActualChanges {
  const m = new ActualModel(state)
  if (m.state(personId, monday) === 'entered') return { weeks: [] }
  m.materialize(personId, monday)
  return m.changes()
}
