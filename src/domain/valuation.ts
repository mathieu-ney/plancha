import type { IsoDate } from './dates'

/**
 * Valorisation (SPEC §4.5) : coût équipe = Σ jours × CJM du rôle à la date du jour.
 */
export type CjmEntry = { amount: number; effective_date: IsoDate }

/** CJM applicable un jour : date d'effet la plus récente ≤ ce jour (SPEC §3.2). */
export function cjmAt(cjms: CjmEntry[], d: IsoDate): number | undefined {
  let found: CjmEntry | undefined
  for (const c of cjms) {
    if (c.effective_date <= d && (!found || c.effective_date > found.effective_date)) found = c
  }
  return found?.amount
}

/**
 * CJM moyen d'une ligne de charge non datée : on suppose ses jours répartis
 * uniformément sur les jours ouvrés de la phase. `missing` signale des jours
 * sans CJM applicable (comptés à 0 €).
 */
export function averageCjm(
  cjms: CjmEntry[],
  days: IsoDate[],
  fallbackDate: IsoDate,
): { value: number; missing: boolean } {
  const list = days.length > 0 ? days : [fallbackDate]
  let sum = 0
  let missing = false
  for (const d of list) {
    const c = cjmAt(cjms, d)
    if (c === undefined) missing = true
    sum += c ?? 0
  }
  return { value: sum / list.length, missing }
}

/** Marge et taux de marge (taux non défini si le budget est nul). */
export function margin(budget: number, teamCost: number, extraCost: number): { value: number; rate: number | null } {
  const value = budget - teamCost - extraCost
  return { value, rate: budget > 0 ? value / budget : null }
}
