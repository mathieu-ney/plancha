/**
 * Dates « jour » au format ISO (AAAA-MM-JJ), sans fuseau horaire.
 * Tous les calculs passent par l'UTC pour éviter les décalages d'heure d'été.
 */
export type IsoDate = string

export function toIso(d: Date): IsoDate {
  return d.toISOString().slice(0, 10)
}

export function fromIso(s: IsoDate): Date {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d))
}

export function isoFromParts(year: number, month1: number, day: number): IsoDate {
  return toIso(new Date(Date.UTC(year, month1 - 1, day)))
}

export function addDays(s: IsoDate, n: number): IsoDate {
  const d = fromIso(s)
  d.setUTCDate(d.getUTCDate() + n)
  return toIso(d)
}

export function addWeeks(s: IsoDate, n: number): IsoDate {
  return addDays(s, 7 * n)
}

/** Nombre de jours de a à b (b − a). */
export function diffDays(a: IsoDate, b: IsoDate): number {
  return Math.round((fromIso(b).getTime() - fromIso(a).getTime()) / 86_400_000)
}

/** 1 = lundi … 7 = dimanche. */
export function isoDow(s: IsoDate): number {
  const d = fromIso(s).getUTCDay()
  return d === 0 ? 7 : d
}

export function isWeekend(s: IsoDate): boolean {
  return isoDow(s) >= 6
}

/** Lundi de la semaine de la date. */
export function mondayOf(s: IsoDate): IsoDate {
  return addDays(s, 1 - isoDow(s))
}

/** Toutes les dates de from à to inclus. */
export function eachDay(from: IsoDate, to: IsoDate): IsoDate[] {
  const out: IsoDate[] = []
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d)
  return out
}

export function todayIso(): IsoDate {
  const now = new Date()
  return isoFromParts(now.getFullYear(), now.getMonth() + 1, now.getDate())
}

const FR_SHORT = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', timeZone: 'UTC' })
const FR_LONG = new Intl.DateTimeFormat('fr-FR', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})
const FR_WEEKDAY = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', timeZone: 'UTC' })

/** 25/06 */
export function fmtShort(s: IsoDate): string {
  return FR_SHORT.format(fromIso(s))
}

/** 25 juin 2026 */
export function fmtLong(s: IsoDate): string {
  return FR_LONG.format(fromIso(s))
}

/** lun. */
export function fmtWeekday(s: IsoDate): string {
  return FR_WEEKDAY.format(fromIso(s))
}

/** Numéro de semaine ISO 8601 (la semaine 1 contient le 4 janvier). */
export function isoWeek(d: IsoDate): number {
  const thursday = new Date(`${addDays(mondayOf(d), 3)}T00:00:00Z`)
  const jan4 = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 4))
  const days = (thursday.getTime() - jan4.getTime()) / 86_400_000
  return 1 + Math.round((days - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7)
}
