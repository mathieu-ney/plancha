import { addDays, mondayOf, type IsoDate } from './dates'

/**
 * Répartition automatique du plan de charge d'un couple phase × rôle
 * (SPEC §4.2). Tous les calculs se font en quarts de jour (entiers) pour
 * éviter les erreurs d'arrondi : 1 j = 4 quarts.
 */

export type Strategy = 'uniform' | 'asap' | 'availability' | 'weekly'

export type AllocInput = {
  strategy: Strategy
  /** Jours ouvrés de la phase, triés. */
  workingDays: IsoDate[]
  /** Lignes de charge du rôle sur les prestations de la phase, dans l'ordre des prestations. */
  lines: { prestationId: string; days: number }[]
  /** Absences par rang de ressource (1 = première) : date → jours absents (0,25 → 1). */
  absences?: Map<number, Map<IsoDate, number>>
  /** Garde-fou sur le nombre de ressources génériques. */
  maxResources?: number
}

export type AllocCell = { rank: number; date: IsoDate; prestationId: string; days: number }

export type AllocResult =
  | { ok: true; resourceCount: number; cells: AllocCell[] }
  | { ok: false; error: string }

type Plan = Map<number, Map<IsoDate, number>> // rang → date → quarts

const Q = (days: number) => Math.round(days * 4)


export function allocate(input: AllocInput): AllocResult {
  const total = input.lines.reduce((s, l) => s + Q(l.days), 0)
  if (input.workingDays.length === 0) {
    return { ok: false, error: 'La phase ne contient aucun jour ouvré : répartition impossible.' }
  }
  if (total === 0) return { ok: true, resourceCount: 0, cells: [] }

  const max = input.maxResources ?? 30
  const capOf = (rank: number, d: IsoDate) => 4 - Q(input.absences?.get(rank)?.get(d) ?? 0)

  let plan: Plan | null = null
  if (input.strategy === 'asap') {
    plan = placeAsap(total, input.workingDays, capOf, max)
  } else {
    // Capacité de chaque ressource sur la phase (absences et charge déjà placée déduites).
    const room = (r: number) => input.workingDays.reduce((s, d) => s + Math.max(0, capOf(r, d)), 0)
    const rooms: number[] = []
    for (let k = 1; k <= max && !plan; k++) {
      rooms.push(room(k))
      const shares = splitShares(total, rooms)
      if (!shares) continue
      plan = new Map()
      for (let r = 1; r <= k && plan; r++) {
        if (shares[r - 1] === 0) continue
        const days =
          input.strategy === 'uniform'
            ? placeUniform(shares[r - 1], input.workingDays, (d) => capOf(r, d))
            : input.strategy === 'availability'
              ? placeAvailability(shares[r - 1], input.workingDays, (d) => capOf(r, d))
              : placeWeekly(shares[r - 1], input.workingDays, (d) => capOf(r, d))
        if (days) plan.set(r, days)
        else plan = null
      }
    }
  }
  if (!plan) {
    return { ok: false, error: `Impossible de placer ${total / 4} j avec ${max} ressources au plus.` }
  }
  return { ok: true, resourceCount: Math.max(0, ...plan.keys()), cells: ventilate(plan, input.lines, total) }
}

/**
 * Parts égales au quart de jour inférieur ; le reliquat va à la ressource de rang 1.
 * Une part ne dépasse pas la capacité de sa ressource (`rooms`, en quarts) : le
 * surplus est rendu aux autres, à parts égales. Null si la capacité totale ne suffit pas.
 */
function splitShares(total: number, rooms: number[]): number[] | null {
  const k = rooms.length
  if (rooms.reduce((s, x) => s + x, 0) < total) return null
  const base = Math.floor(total / k)
  const shares = Array.from({ length: k }, () => base)
  shares[0] += total - base * k
  for (;;) {
    let excess = 0
    for (let r = 0; r < k; r++) {
      if (shares[r] > rooms[r]) {
        excess += shares[r] - rooms[r]
        shares[r] = rooms[r]
      }
    }
    if (excess === 0) return shares
    const open = shares.map((_, r) => r).filter((r) => shares[r] < rooms[r])
    const each = Math.floor(excess / open.length)
    open.forEach((r, i) => (shares[r] += each + (i === 0 ? excess - each * open.length : 0)))
  }
}

/** Uniforme : part / jours disponibles, arrondi inférieur ; reliquat par quart sur les premiers jours. */
function placeUniform(share: number, wd: IsoDate[], cap: (d: IsoDate) => number): Map<IsoDate, number> | null {
  const out = new Map<IsoDate, number>()
  const avail = wd.filter((d) => cap(d) > 0)
  if (share === 0) return out
  if (avail.length === 0) return null
  const per = Math.floor(share / avail.length)
  let rem = share
  for (const d of avail) {
    const v = Math.min(per, cap(d))
    if (v > 0) out.set(d, v)
    rem -= v
  }
  return fillFromStart(out, rem, avail, cap) ? out : null
}

/** Ajoute `rem` quarts, un par jour et par passe, depuis le début ; faux si plus de place. */
function fillFromStart(out: Map<IsoDate, number>, rem: number, days: IsoDate[], cap: (d: IsoDate) => number): boolean {
  while (rem > 0) {
    let progressed = false
    for (const d of days) {
      if (rem === 0) break
      const cur = out.get(d) ?? 0
      if (cur < cap(d)) {
        out.set(d, cur + 1)
        rem--
        progressed = true
      }
    }
    if (!progressed) return false
  }
  return true
}

/**
 * Au plus vite : le plus petit nombre de ressources capables de tenir la charge sur la
 * phase, toutes à pleine capacité **en même temps** dès le début, jour après jour, pour
 * finir le plus tôt possible.
 */
function placeAsap(total: number, wd: IsoDate[], capOf: (r: number, d: IsoDate) => number, max: number): Plan | null {
  let k = 0
  for (let room = 0; room < total; ) {
    if (++k > max) return null
    for (const d of wd) room += Math.max(0, capOf(k, d))
  }
  const plan: Plan = new Map(Array.from({ length: k }, (_, i) => [i + 1, new Map<IsoDate, number>()]))
  let rem = total
  for (const d of wd) {
    for (let r = 1; r <= k && rem > 0; r++) {
      const v = Math.min(Math.max(0, capOf(r, d)), rem)
      if (v > 0) {
        plan.get(r)!.set(d, v)
        rem -= v
      }
    }
    if (rem === 0) break
  }
  // Une ressource sans aucun jour (charge finie avant elle) ne compte pas.
  for (const [r, days] of plan) if (days.size === 0) plan.delete(r)
  return plan
}

function weeksOf(days: IsoDate[]): IsoDate[][] {
  const weeks = new Map<IsoDate, IsoDate[]>()
  for (const d of days) {
    const m = mondayOf(d)
    weeks.set(m, [...(weeks.get(m) ?? []), d])
  }
  return [...weeks.values()]
}

/** Disponibilité : quota hebdomadaire groupé sur les premiers jours disponibles de chaque semaine. */
function placeAvailability(share: number, wd: IsoDate[], cap: (d: IsoDate) => number): Map<IsoDate, number> | null {
  const out = new Map<IsoDate, number>()
  if (share === 0) return out
  const weeks = weeksOf(wd.filter((d) => cap(d) > 0))
  if (weeks.length === 0) return null
  const quota = weeks.map(() => Math.floor(share / weeks.length))
  let rem = share - quota[0] * weeks.length
  for (let i = 0; rem > 0; i = (i + 1) % weeks.length, rem--) quota[i]++
  for (let w = 0; w < weeks.length; w++) {
    let q = quota[w]
    for (const d of weeks[w]) {
      if (q === 0) break
      const v = Math.min(cap(d), q)
      out.set(d, v)
      q -= v
    }
    if (q > 0) return null // semaine trop courte pour son quota
  }
  return out
}

/**
 * Jours fixes pour le projet : 1 à 5 jours entiers par semaine, toujours les mêmes
 * (lundi, puis mardi…). Rythme = plus petit nombre de jours ≥ part / semaines, appliqué
 * dès le début de la phase. Un jour du rythme férié ou absent n'est pas déplacé sur un
 * autre jour de la semaine : la charge glisse sur les semaines suivantes. Si la phase
 * ne suffit pas, rythme supérieur ; au-delà de 5 j, une ressource de plus.
 */
function placeWeekly(share: number, wd: IsoDate[], cap: (d: IsoDate) => number): Map<IsoDate, number> | null {
  if (share === 0) return new Map()
  const working = new Set(wd)
  const mondays = [...new Set(wd.map(mondayOf))]
  const first = Math.max(1, Math.ceil(share / 4 / mondays.length))
  for (let n = first; n <= 5; n++) {
    const out = new Map<IsoDate, number>()
    let rem = share
    for (const monday of mondays) {
      for (let i = 0; i < n && rem > 0; i++) {
        const d = addDays(monday, i)
        const v = working.has(d) ? Math.min(cap(d), rem) : 0
        if (v > 0) {
          out.set(d, v)
          rem -= v
        }
      }
      if (rem === 0) return out
    }
  }
  return null
}

/**
 * Ventilation par prestation (étape 6) : chaque quart de jour, dans l'ordre
 * chronologique, va à la prestation la plus en retard sur sa part au prorata ;
 * à égalité, la première. Les totaux par prestation sont exactement les lignes.
 */
function ventilate(plan: Plan, lines: AllocInput['lines'], total: number): AllocCell[] {
  const target = lines.map((l) => Q(l.days))
  const placed = lines.map(() => 0)
  const slots: { rank: number; date: IsoDate; q: number }[] = []
  for (const [rank, days] of plan) for (const [date, q] of days) slots.push({ rank, date, q })
  slots.sort((a, b) => a.date.localeCompare(b.date) || a.rank - b.rank)

  const cells: AllocCell[] = []
  let cum = 0
  for (const s of slots) {
    const parts = lines.map(() => 0)
    for (let i = 0; i < s.q; i++) {
      cum++
      let best = -1
      let bestGap = -Infinity
      for (let p = 0; p < lines.length; p++) {
        if (placed[p] >= target[p]) continue
        const gap = (target[p] * cum) / total - placed[p]
        if (gap > bestGap + 1e-9) {
          bestGap = gap
          best = p
        }
      }
      placed[best]++
      parts[best]++
    }
    parts.forEach((q, p) => {
      if (q > 0) cells.push({ rank: s.rank, date: s.date, prestationId: lines[p].prestationId, days: q / 4 })
    })
  }
  return cells
}

// ───────────── Absences des ressources génériques (SPEC 1.5, §4.2) ─────────────

export type AbsenceCell = { rank: number; date: IsoDate; days: number }

/** Jours d'absence d'une ressource sur la phase : taux × jours ouvrés, arrondi au jour le plus proche. */
export function leaveDays(rate: number, workingDayCount: number): number {
  if (rate <= 0 || workingDayCount === 0) return 0
  return Math.min(workingDayCount, Math.round(Math.round(rate * workingDayCount * 1000) / 1000))
}

/**
 * Absences d'une ressource générique : `count` jours entiers régulièrement espacés sur
 * les jours ouvrés de la phase (au milieu de chaque intervalle). Chaque ressource est
 * traitée seule : aucun décalage entre ressources, leurs absences peuvent tomber les mêmes
 * jours ; le plan se réajuste à la main (SPEC 1.5).
 */
export function placeLeave(count: number, wd: IsoDate[]): Map<IsoDate, number> {
  const out = new Map<IsoDate, number>()
  const n = wd.length
  if (count <= 0 || n === 0) return out
  const k = Math.min(count, n)
  for (let i = 0; i < k; i++) out.set(wd[Math.floor(((i + 0.5) * n) / k)], 1)
  return out
}

export type LinesAllocInput = Omit<AllocInput, 'strategy' | 'lines'> & {
  /** Lignes de charge du rôle dans la phase, dans l'ordre des prestations, chacune avec son mode. */
  lines: { prestationId: string; days: number; strategy: Strategy }[]
  /** Taux de congés : chaque ressource chargée dans la phase y reçoit ses absences (posées avant la charge). */
  leaveRate?: number
}

export type LinesAllocResult =
  | { ok: true; resourceCount: number; cells: AllocCell[]; absences: AbsenceCell[] }
  | { ok: false; error: string; prestationId?: string }

/**
 * Répartition d'un couple phase × rôle prestation par prestation (SPEC §4.2) :
 * chaque ligne de charge est placée avec son propre mode, dans l'ordre des
 * prestations. Les ressources génériques sont partagées : une prestation
 * utilise d'abord la capacité laissée libre (1 j/jour, absences déduites) par
 * les précédentes, puis ajoute des ressources de rang supérieur si besoin.
 */
export function allocateLines(input: LinesAllocInput): LinesAllocResult {
  const max = input.maxResources ?? 30
  // Rang → date → jours occupés (absences, puis charge déjà placée dans la phase).
  const busy = new Map<number, Map<IsoDate, number>>()
  for (const [rank, days] of input.absences ?? []) busy.set(rank, new Map(days))
  // Absences calculées d'après le taux, pour chaque rang possible (seuls les rangs chargés les gardent).
  const count = leaveDays(input.leaveRate ?? 0, input.workingDays.length)
  const leave = new Map<number, Map<IsoDate, number>>()
  if (count > 0) {
    for (let r = 1; r <= max; r++) {
      const l = placeLeave(count, input.workingDays)
      leave.set(r, l)
      const m = busy.get(r) ?? new Map<IsoDate, number>()
      for (const [d, v] of l) m.set(d, Math.min(1, (m.get(d) ?? 0) + v))
      busy.set(r, m)
    }
  }
  const busyOn = (rank: number, d: IsoDate) => Q(busy.get(rank)?.get(d) ?? 0)
  const cells: AllocCell[] = []
  let top = 0 // plus haut rang utilisé dans la phase

  for (const line of input.lines) {
    if (Q(line.days) === 0) continue
    // Ressources candidates : celles déjà utilisées qui ont encore de la place, puis de nouvelles.
    const candidates: number[] = []
    for (let r = 1; r <= top; r++) if (input.workingDays.some((d) => busyOn(r, d) < 4)) candidates.push(r)
    for (let r = top + 1; r <= max; r++) candidates.push(r)
    if (candidates.length === 0) {
      return { ok: false, error: `Impossible de placer ${line.days} j avec ${max} ressources au plus.`, prestationId: line.prestationId }
    }

    const res = allocate({
      strategy: line.strategy,
      workingDays: input.workingDays,
      lines: [{ prestationId: line.prestationId, days: line.days }],
      absences: new Map(candidates.map((r, i) => [i + 1, busy.get(r) ?? new Map<IsoDate, number>()])),
      maxResources: candidates.length,
    })
    if (!res.ok) return { ok: false, error: res.error, prestationId: line.prestationId }

    for (const c of res.cells) {
      const rank = candidates[c.rank - 1]
      cells.push({ ...c, rank })
      const m = busy.get(rank) ?? new Map<IsoDate, number>()
      m.set(c.date, (m.get(c.date) ?? 0) + c.days)
      busy.set(rank, m)
      top = Math.max(top, rank)
    }
  }
  const used = new Set(cells.map((c) => c.rank))
  const absences: AbsenceCell[] = []
  for (const [rank, l] of leave) if (used.has(rank)) for (const [date, days] of l) absences.push({ rank, date, days })
  return { ok: true, resourceCount: top, cells, absences }
}

export type LocalAllocInput = {
  workingDays: IsoDate[]
  prestationId: string
  days: number
  strategy: Strategy
  /** Rang → date → jours déjà occupés (absences, charge des autres prestations). */
  busy: Map<number, Map<IsoDate, number>>
  /** Rangs déjà utilisés par la prestation : essayés en premier, dans cet ordre. */
  preferred: number[]
  /** Plus haut rang de ressource générique existant pour le rôle. */
  existingTop: number
  maxResources?: number
  /**
   * Taux de congés : un rang qui n'a encore ni charge ni absence dans la phase (hors `settled`)
   * reçoit ses absences calculées avant la charge.
   */
  leaveRate?: number
  /** Rangs déjà présents dans la phase (charge ou absences) : leurs absences sont dans `busy`. */
  settled?: Set<number>
}

export type LocalAllocResult = (AllocResult & { ok: true; absences: AbsenceCell[] }) | { ok: false; error: string }

/**
 * Répartition locale d'une ligne de charge (une prestation × un rôle), les
 * autres prestations restant en place : leur charge compte comme occupée.
 * Ressources candidates : celles de la prestation, puis les autres ressources
 * existantes qui ont encore de la place, puis de nouvelles de rang supérieur.
 */
export function allocateLocal(input: LocalAllocInput): LocalAllocResult {
  if (Q(input.days) === 0) return { ok: true, resourceCount: 0, cells: [], absences: [] }
  const max = input.maxResources ?? 30
  const count = leaveDays(input.leaveRate ?? 0, input.workingDays.length)
  const leave = new Map<number, Map<IsoDate, number>>()
  if (count > 0) for (let r = 1; r <= max; r++) if (!input.settled?.has(r)) leave.set(r, placeLeave(count, input.workingDays))
  const busyOn = (r: number, d: IsoDate) => Math.min(4, Q((input.busy.get(r)?.get(d) ?? 0) + (leave.get(r)?.get(d) ?? 0)))
  const hasRoom = (r: number) => input.workingDays.some((d) => busyOn(r, d) < 4)
  const candidates: number[] = []
  for (const r of input.preferred) if (!candidates.includes(r) && hasRoom(r)) candidates.push(r)
  for (let r = 1; r <= input.existingTop; r++) if (!candidates.includes(r) && hasRoom(r)) candidates.push(r)
  for (let r = input.existingTop + 1; r <= max; r++) candidates.push(r)
  if (candidates.length === 0) return { ok: false, error: `Impossible de placer ${input.days} j avec ${max} ressources au plus.` }

  const res = allocate({
    strategy: input.strategy,
    workingDays: input.workingDays,
    lines: [{ prestationId: input.prestationId, days: input.days }],
    absences: new Map(
      candidates.map((r, i) => [i + 1, new Map(input.workingDays.map((d) => [d, busyOn(r, d) / 4] as [IsoDate, number]))]),
    ),
    maxResources: candidates.length,
  })
  if (!res.ok) return res
  const cells = res.cells.map((c) => ({ ...c, rank: candidates[c.rank - 1] }))
  const used = new Set(cells.map((c) => c.rank))
  const absences: AbsenceCell[] = []
  for (const [rank, l] of leave) if (used.has(rank)) for (const [date, days] of l) absences.push({ rank, date, days })
  return { ok: true, resourceCount: cells.reduce((m, c) => Math.max(m, c.rank), 0), cells, absences }
}

/**
 * Jours d'absence d'une ressource générique répartis uniformément sur une
 * période (décision 2 : sa période de présence) : jours entiers espacés
 * régulièrement, le reliquat (< 1 j) sur un jour de plus.
 */
export function spreadAbsence(days: number, period: IsoDate[]): Map<IsoDate, number> {
  const out = new Map<IsoDate, number>()
  const quarters = Q(days)
  if (quarters === 0 || period.length === 0) return out
  const full = Math.min(Math.floor(quarters / 4), period.length)
  const rest = quarters - full * 4
  const slots = full + (rest > 0 ? 1 : 0)
  for (let i = 0; i < slots && i < period.length; i++) {
    const d = period[Math.floor(((i + 0.5) * period.length) / slots)]
    out.set(d, i < full ? 1 : rest / 4)
  }
  return out
}
