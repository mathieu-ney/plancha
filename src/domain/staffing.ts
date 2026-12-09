/**
 * Règles du staffing (SPEC §3.4, §4.3, §4.4) : imputation d'une saisie par
 * prestation, couverture des ressources génériques et échelles d'affichage.
 * Calculs en quarts de jour (entiers).
 */
import type { IsoDate } from './dates'
import { imputeEdit, type ImputationResult } from './imputation'

export type StaffingImputationInput = {
  /** Prestations candidates (lignes du rôle dans la version de référence), dans l'ordre. */
  order: string[]
  /** Reste à pourvoir du jour par prestation (ressources génériques du rôle), en quarts. */
  dayRemaining: Map<string, number>
  /** Manque par prestation sur toute la ligne (plan de référence − staffé), en quarts. */
  deficit: Map<string, number>
  /** Part de chaque prestation dans la cellule avant saisie, en quarts. */
  parts: Map<string, number>
  /** Variation demandée, en quarts. */
  delta: number
}

/**
 * Imputation d'une saisie dans le staffing. Un ajout va d'abord à ce qui
 * reste à pourvoir ce jour-là (la personne remplace une ressource générique),
 * puis à la prestation qui manque le plus de jours staffés. Un retrait suit
 * les règles du plan (plus grand excédent, à défaut plus grosse part du jour).
 */
export function imputeStaffing({ order, dayRemaining, deficit, parts, delta }: StaffingImputationInput): ImputationResult {
  if (delta <= 0) return imputeEdit({ order, deficit, parts, delta })
  const today = order.filter((id) => (dayRemaining.get(id) ?? 0) > 0)
  const first = Math.min(
    delta,
    today.reduce((s, id) => s + (dayRemaining.get(id) ?? 0), 0),
  )
  const r1 = first > 0 ? imputeEdit({ order: today, deficit: dayRemaining, parts, delta: first }) : { parts, moves: new Map() }
  if (first === delta) return r1
  const def = new Map(deficit)
  for (const [id, q] of r1.moves) def.set(id, (def.get(id) ?? 0) - q)
  const r2 = imputeEdit({ order, deficit: def, parts: r1.parts, delta: delta - first })
  const moves = new Map(r1.moves)
  for (const [id, q] of r2.moves) moves.set(id, (moves.get(id) ?? 0) + q)
  return { parts: r2.parts, moves }
}

export type CoverageSlot = { genericId: string; q: number }
export type StaffedPart = { prestationId: string; genericId: string | null; q: number }

/**
 * Découpe la charge d'une personne un jour donné (par prestation) entre les
 * ressources génériques qu'elle couvre et une part hors couverture. `free` :
 * pour chaque prestation, ce que chaque ressource générique a encore à pourvoir
 * ce jour-là (hors cette personne), dans l'ordre de préférence.
 */
export function coverDay(parts: Map<string, number>, free: Map<string, CoverageSlot[]>): StaffedPart[] {
  const out: StaffedPart[] = []
  for (const [prestationId, total] of parts) {
    let left = total
    for (const slot of free.get(prestationId) ?? []) {
      if (left <= 0) break
      const q = Math.min(left, slot.q)
      if (q <= 0) continue
      out.push({ prestationId, genericId: slot.genericId, q })
      left -= q
    }
    if (left > 0) out.push({ prestationId, genericId: null, q: left })
  }
  return out
}

// ───────────── Échelles ─────────────

export type Scale = 'day' | 'sprint' | 'month' | 'phase'

/** Colonne agrégée ; days = nombre de jours ouvrés (une colonne « hors » n'est pas d'un seul tenant). */
export type Period = { key: string; label: string; start: IsoDate; end: IsoDate; days: number }

const MONTH = new Intl.DateTimeFormat('fr-FR', { month: 'short', year: '2-digit', timeZone: 'UTC' })

/**
 * Colonnes d'une échelle agrégée et rattachement de chaque jour à sa colonne.
 * En Sprint, les jours hors sprints forment une colonne « Hors sprints » en tête.
 */
export function bucketsOf(
  scale: Exclude<Scale, 'day'>,
  days: IsoDate[],
  sprints: { id: string; number: number; start_date: IsoDate; end_date: IsoDate }[],
  phases: { id: string; name: string; start_date: IsoDate; end_date: IsoDate }[],
): { periods: Period[]; keyOf: (d: IsoDate) => string } {
  const keyOf = (d: IsoDate): string => {
    if (scale === 'month') return d.slice(0, 7)
    if (scale === 'sprint') return sprints.find((s) => s.start_date <= d && d <= s.end_date)?.id ?? 'hors'
    return phases.find((p) => p.start_date <= d && d <= p.end_date)?.id ?? 'hors'
  }
  const byKey = new Map<string, Period>()
  for (const d of days) {
    const k = keyOf(d)
    const p = byKey.get(k)
    if (p) {
      if (d < p.start) p.start = d
      if (d > p.end) p.end = d
      p.days++
      continue
    }
    let label: string
    if (scale === 'month') label = MONTH.format(new Date(`${k}-01T00:00:00Z`))
    else if (k === 'hors') label = scale === 'sprint' ? 'Hors sprints' : 'Hors phases'
    else if (scale === 'sprint') label = `S${sprints.find((s) => s.id === k)?.number}`
    else label = phases.find((p) => p.id === k)?.name ?? '?'
    byKey.set(k, { key: k, label, start: d, end: d, days: 1 })
  }
  const periods = [...byKey.values()]
  // « Hors sprints » en tête, puis l'ordre chronologique.
  periods.sort((a, b) => (a.key === 'hors' ? -1 : b.key === 'hors' ? 1 : a.start.localeCompare(b.start)))
  return { periods, keyOf }
}
