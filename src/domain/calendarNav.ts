/**
 * Navigation des calendriers au jour par phase, sprint ou mois. La fenêtre
 * commence toujours un lundi et montre un nombre entier de semaines : une
 * destination est donc le lundi de la semaine visée.
 */
import { addDays, addWeeks, isoFromParts, mondayOf, type IsoDate } from './dates'

export type Span = { start: IsoDate; end: IsoDate }

/**
 * ‹ : début de la période coupée à gauche de la fenêtre, sinon de la
 * précédente. `null` s'il n'y en a pas.
 */
export function prevStart(periods: Span[], start: IsoDate): IsoDate | null {
  let best: IsoDate | null = null
  for (const p of periods) {
    const m = mondayOf(p.start)
    if (m < start && (best === null || m > best)) best = m
  }
  return best
}

/**
 * › : fenêtre qui fait apparaître la période suivante (coupée à droite, ou pas
 * encore affichée), en avançant le moins possible. `minDays` : partie à montrer
 * depuis son début (toute la période sinon). Une période plus longue que la
 * fenêtre est placée à gauche. `null` s'il n'y en a pas.
 */
export function nextStart(periods: Span[], start: IsoDate, last: IsoDate, weeks: number, minDays?: number): IsoDate | null {
  // Dimanche de la dernière semaine affichée : le week-end compte comme vu.
  const end = addDays(mondayOf(last), 6)
  const sorted = [...periods].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0))
  for (const p of sorted) {
    if (p.end <= end) continue
    // Les semaines à montrer se comptent depuis le lundi de la semaine où la période commence.
    const cap = minDays ? addDays(mondayOf(p.start), minDays - 1) : p.end
    const need = cap < p.end ? cap : p.end
    if (need <= end) continue
    const first = mondayOf(p.start)
    let s = addWeeks(mondayOf(need), -(weeks - 1))
    if (first < s) {
      // Trop longue pour la fenêtre : déjà commencée à l'écran, on passe à la suivante ; sinon, à gauche.
      if (first <= start) continue
      s = first
    }
    return s > start ? s : addWeeks(start, 1)
  }
  return null
}

/** Mois calendaires couvrant une période. */
export function monthsOf(from: IsoDate, to: IsoDate): Span[] {
  const out: Span[] = []
  let y = Number(from.slice(0, 4))
  let m = Number(from.slice(5, 7))
  for (;;) {
    const start = isoFromParts(y, m, 1)
    if (start > to) break
    const [ny, nm] = m === 12 ? [y + 1, 1] : [y, m + 1]
    out.push({ start, end: addDays(isoFromParts(ny, nm, 1), -1) })
    y = ny
    m = nm
  }
  return out
}
