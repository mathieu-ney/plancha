/**
 * Imputation d'une retouche à la main d'une cellule du calendrier du plan
 * (SPEC §4.2, « Retouches à la main et imputation par prestation »).
 * Calcul en quarts de jour.
 */

export type ImputationInput = {
  /** Prestations de la phase portant une ligne pour le rôle, dans l'ordre de la phase. */
  order: string[]
  /** Manque par prestation (ligne de charge − jours planifiés, toute la phase), en quarts. */
  deficit: Map<string, number>
  /** Part de chaque prestation dans la cellule avant retouche, en quarts. */
  parts: Map<string, number>
  /** Variation demandée, en quarts (positive = ajout). */
  delta: number
}

export type ImputationResult = {
  parts: Map<string, number>
  /** Variation par prestation, en quarts. */
  moves: Map<string, number>
}

export function imputeEdit({ order, deficit, parts, delta }: ImputationInput): ImputationResult {
  const p = new Map(parts)
  const def = new Map(deficit)
  const moves = new Map<string, number>()
  const move = (id: string, q: number) => {
    p.set(id, (p.get(id) ?? 0) + q)
    def.set(id, (def.get(id) ?? 0) - q)
    moves.set(id, (moves.get(id) ?? 0) + q)
  }
  // Ordre de départage : prestations de la phase d'abord, puis les autres présentes dans la cellule.
  const rank = (id: string) => {
    const i = order.indexOf(id)
    return i < 0 ? order.length : i
  }

  for (let i = 0; i < delta; i++) {
    // Ajout : à la prestation de la phase qui a le plus grand manque.
    let best = order[0]
    for (const id of order) if ((def.get(id) ?? 0) > (def.get(best) ?? 0)) best = id
    move(best, 1)
  }
  for (let i = 0; i < -delta; i++) {
    // Retrait : sur la prestation qui a le plus grand excédent, à défaut la plus grosse part du jour.
    const present = [...p.entries()].filter(([, q]) => q > 0).map(([id]) => id)
    if (present.length === 0) break
    present.sort((a, b) => rank(a) - rank(b))
    let best = present[0]
    const excess = (id: string) => -(def.get(id) ?? 0)
    for (const id of present) if (excess(id) > excess(best)) best = id
    if (excess(best) <= 0) {
      best = present[0]
      for (const id of present) if ((p.get(id) ?? 0) > (p.get(best) ?? 0)) best = id
    }
    move(best, -1)
  }
  for (const [id, q] of p) if (q === 0) p.delete(id)
  return { parts: p, moves }
}
