/**
 * Réalisé (SPEC §3.5, décisions 5 et 6) : semaine d'une personne, pré-remplie
 * depuis le staffing tant qu'elle n'est pas saisie.
 */
import type { IsoDate } from './dates'

export type DayLoad = { prestationId: string; date: IsoDate; days: number }

/** suggested : rien de saisi, le staffing est proposé ; entered : saisie en cours ; validated : validée. */
export type WeekState = 'suggested' | 'entered' | 'validated'

export type WeekLine = {
  prestationId: string
  /** Valeur affichée par jour (saisie, ou suggestion du staffing). */
  days: Map<IsoDate, number>
  total: number
  /** Staffé sur la semaine pour cette prestation (repère). */
  staffed: number
}

/**
 * Lignes d'une personne pour une semaine : une par prestation présente dans le
 * staffing ou dans la saisie. Une semaine non saisie montre le staffing.
 */
export function personWeek(state: WeekState, staffed: DayLoad[], actual: DayLoad[], extra: string[] = []): WeekLine[] {
  const source = state === 'suggested' ? staffed : actual
  const order: string[] = []
  const lines = new Map<string, WeekLine>()
  const line = (id: string) => {
    let l = lines.get(id)
    if (!l) {
      l = { prestationId: id, days: new Map(), total: 0, staffed: 0 }
      lines.set(id, l)
      order.push(id)
    }
    return l
  }
  for (const s of staffed) line(s.prestationId).staffed += s.days
  for (const a of source) {
    const l = line(a.prestationId)
    l.days.set(a.date, (l.days.get(a.date) ?? 0) + a.days)
    l.total += a.days
  }
  for (const id of extra) line(id)
  return order.map((id) => lines.get(id)!)
}

/** Un réalisé saisi : 0 à 1 j par jour, au pas de 0,25 j ; total du jour ≤ 1 j. */
export function checkDay(otherLinesOfDay: number, value: number): string | null {
  if (!Number.isFinite(value) || value < 0 || value > 1 || value * 4 !== Math.trunc(value * 4)) {
    return 'Charge au pas de 0,25 j, entre 0 et 1.'
  }
  if (otherLinesOfDay + value > 1 + 1e-9) return 'Plus de 1 j ce jour-là pour cette personne.'
  return null
}
