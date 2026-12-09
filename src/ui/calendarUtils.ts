/** Outils communs aux calendriers (voir calendar.tsx). */
import { useMemo, useState } from 'react'
import { addDays, isoDow, mondayOf, todayIso, type IsoDate } from '../domain/dates'

export const WEEKS = 7
export const fmtNum = (n: number) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(n)

/** ISO 8601 : numéro de semaine. */
export function weekNumber(d: IsoDate): number {
  const t = new Date(`${addDays(mondayOf(d), 3)}T00:00:00Z`)
  const jan4 = new Date(Date.UTC(t.getUTCFullYear(), 0, 4))
  return 1 + Math.round((t.getTime() - jan4.getTime()) / 86_400_000 / 7 - ((jan4.getUTCDay() + 6) % 7) / 7 + 3 / 7)
}

/** Fenêtre affichée : WEEKS semaines de jours ouvrés (lun → ven) à partir d'un lundi. */
export function useCalendarWindow(project: { start_date: IsoDate; end_date: IsoDate }) {
  const today = todayIso()
  const [start, setStart] = useState<IsoDate>(() =>
    mondayOf(today >= project.start_date && today <= project.end_date ? today : project.start_date),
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

