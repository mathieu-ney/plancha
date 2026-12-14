/**
 * Réalisé (SPEC §3.5, décisions 5 et 6) : semaine d'une personne, pré-remplie
 * depuis le staffing tant qu'elle n'est pas saisie ; saisie dans le calendrier du Staffing (1.6).
 */
import type { IsoDate } from './dates'

/** suggested : rien de saisi, le staffing est proposé ; entered : saisie en cours ; validated : validée. */
export type WeekState = 'suggested' | 'entered' | 'validated'

/**
 * Frontière staffing / réalisé (SPEC §3.5, 1.6) : le réalisé se saisit sur les
 * semaines terminées, avant le lundi de la semaine en cours.
 */
export const isActualDay = (date: IsoDate, frontier: IsoDate) => date < frontier

/**
 * Imputation d'une saisie de réalisé sans prestation désignée (calendrier
 * regroupé par rôle), en quarts de jour. Un ajout va à la plus grosse part du
 * jour, à défaut à `fallback` (prestation la plus staffée de la semaine) ; un
 * retrait est pris sur les plus grosses parts. Renvoie les nouvelles parts
 * (zéros compris, pour effacer), ou null s'il faut choisir la prestation.
 */
export function imputeActual(parts: Map<string, number>, target: number, fallback: string | null): Map<string, number> | null {
  const next = new Map(parts)
  const total = [...parts.values()].reduce((a, b) => a + b, 0)
  let delta = target - total
  const largest = () => [...next].filter(([, q]) => q > 0).sort((a, b) => b[1] - a[1])[0]?.[0]
  if (delta > 0) {
    const to = largest() ?? fallback
    if (!to) return null
    next.set(to, (next.get(to) ?? 0) + delta)
    return next
  }
  while (delta < 0) {
    const from = largest()
    if (!from) break
    const take = Math.min(next.get(from)!, -delta)
    next.set(from, next.get(from)! - take)
    delta += take
  }
  return next
}
