import { addDays, isoFromParts, isWeekend, type IsoDate } from './dates'

/**
 * Jours fériés (SPEC §3.1, §4.1) : fériés français calculés automatiquement,
 * corrigés par des ajouts et retraits manuels.
 */
export type HolidayOverride = { date: IsoDate; kind: 'added' | 'removed'; label: string }

export type Holiday = {
  date: IsoDate
  label: string
  /** computed : calculé ; added : ajouté à la main ; removed : calculé mais retiré. */
  kind: 'computed' | 'added' | 'removed'
}

/** Dimanche de Pâques (algorithme de Meeus / Jones / Butcher, calendrier grégorien). */
export function easterSunday(year: number): IsoDate {
  const a = year % 19
  const b = Math.floor(year / 100)
  const c = year % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31)
  const day = ((h + l - 7 * m + 114) % 31) + 1
  return isoFromParts(year, month, day)
}

/** Les 11 fériés légaux de France métropolitaine pour une année. */
export function frenchHolidays(year: number): { date: IsoDate; label: string }[] {
  const easter = easterSunday(year)
  return [
    { date: isoFromParts(year, 1, 1), label: "Jour de l'an" },
    { date: addDays(easter, 1), label: 'Lundi de Pâques' },
    { date: isoFromParts(year, 5, 1), label: 'Fête du Travail' },
    { date: isoFromParts(year, 5, 8), label: 'Victoire 1945' },
    { date: addDays(easter, 39), label: 'Ascension' },
    { date: addDays(easter, 50), label: 'Lundi de Pentecôte' },
    { date: isoFromParts(year, 7, 14), label: 'Fête nationale' },
    { date: isoFromParts(year, 8, 15), label: 'Assomption' },
    { date: isoFromParts(year, 11, 1), label: 'Toussaint' },
    { date: isoFromParts(year, 11, 11), label: 'Armistice 1918' },
    { date: isoFromParts(year, 12, 25), label: 'Noël' },
  ].sort((x, y) => x.date.localeCompare(y.date))
}

/** Liste complète d'une année : calculés (éventuellement retirés) + ajoutés. */
export function holidaysOfYear(year: number, overrides: HolidayOverride[]): Holiday[] {
  const byDate = new Map(overrides.map((o) => [o.date, o]))
  const list: Holiday[] = frenchHolidays(year).map((h) => ({
    ...h,
    kind: byDate.get(h.date)?.kind === 'removed' ? 'removed' : 'computed',
  }))
  const computedDates = new Set(list.map((h) => h.date))
  for (const o of overrides) {
    if (o.kind === 'added' && o.date.startsWith(`${year}-`) && !computedDates.has(o.date)) {
      list.push({ date: o.date, label: o.label || 'Jour férié', kind: 'added' })
    }
  }
  return list.sort((x, y) => x.date.localeCompare(y.date))
}

/** Ensemble des dates fériées effectives sur une période (bornes incluses). */
export function holidaySet(from: IsoDate, to: IsoDate, overrides: HolidayOverride[]): Set<IsoDate> {
  const set = new Set<IsoDate>()
  const y0 = Number(from.slice(0, 4))
  const y1 = Number(to.slice(0, 4))
  for (let y = y0; y <= y1; y++) {
    for (const h of holidaysOfYear(y, overrides)) {
      if (h.kind !== 'removed' && h.date >= from && h.date <= to) set.add(h.date)
    }
  }
  return set
}

/** Jour ouvré : du lundi au vendredi, non férié (SPEC §4.1). */
export function isWorkingDay(d: IsoDate, holidays: Set<IsoDate>): boolean {
  return !isWeekend(d) && !holidays.has(d)
}

export function workingDays(from: IsoDate, to: IsoDate, holidays: Set<IsoDate>): IsoDate[] {
  const out: IsoDate[] = []
  for (let d = from; d <= to; d = addDays(d, 1)) if (isWorkingDay(d, holidays)) out.push(d)
  return out
}
