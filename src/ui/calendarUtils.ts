/** Outils communs aux calendriers (voir calendar.tsx). */
import { useMemo, useState } from 'react'
import { addDays, isoDow, isoWeek, mondayOf, todayIso, type IsoDate } from '../domain/dates'

export const WEEKS = 7
export const fmtNum = (n: number) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(n)

/** Numéro de semaine ISO 8601. */
export const weekNumber = isoWeek

/** Fenêtre affichée : WEEKS semaines de jours ouvrés (lun → ven) à partir d'un lundi. */
export function useCalendarWindow(project: { start_date: IsoDate; end_date: IsoDate }, focus?: IsoDate) {
  const today = todayIso()
  const [start, setStart] = useState<IsoDate>(() =>
    mondayOf(focus ?? (today >= project.start_date && today <= project.end_date ? today : project.start_date)),
  )
  const days = useMemo(() => {
    const out: IsoDate[] = []
    for (let d = start; out.length < WEEKS * 5; d = addDays(d, 1)) if (isoDow(d) <= 5) out.push(d)
    return out
  }, [start])
  return { start, setStart, days, today }
}

export function dayClass(d: IsoDate, holidays: Set<IsoDate>, today: IsoDate): string {
  return [holidays.has(d) ? 'holiday' : '', d === today ? 'today' : '', d < today ? 'past' : '', isoDow(d) === 1 ? 'week-start' : '']
    .filter(Boolean)
    .join(' ')
}

/** Date par défaut de « Répéter jusqu'au » : fin de la phase en cours, sinon 4 semaines plus tard. */
export function defaultRepeatUntil(from: IsoDate, phases: { start_date: IsoDate; end_date: IsoDate }[]): IsoDate {
  return phases.find((p) => p.start_date <= from && from <= p.end_date)?.end_date ?? addDays(from, 28)
}
