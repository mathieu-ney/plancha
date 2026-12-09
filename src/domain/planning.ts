import { addDays, addWeeks, isoDow, type IsoDate } from './dates'

/**
 * Règles de paramétrage d'un projet : génération des sprints (SPEC §3.2)
 * et cohérence des phases (décision 9).
 */

export type DateRange = { start_date: IsoDate; end_date: IsoDate }

/**
 * Sprints successifs de `weeks` semaines à partir du Sprint 1, jusqu'à `until`
 * inclus (un sprint qui dépasse est conservé, tronqué à `until`). Un sprint
 * commençant un lundi finit le vendredi de sa dernière semaine.
 */
export function generateSprints(
  sprint1Start: IsoDate,
  weeks: number,
  until: IsoDate,
): { number: number; start_date: IsoDate; end_date: IsoDate }[] {
  if (weeks < 1 || sprint1Start > until) return []
  const out = []
  const endOffset = isoDow(sprint1Start) === 1 ? 7 * weeks - 3 : 7 * weeks - 1
  for (let n = 1, start = sprint1Start; start <= until; n++, start = addWeeks(start, weeks)) {
    const end = addDays(start, endOffset)
    out.push({ number: n, start_date: start, end_date: end > until ? until : end })
  }
  return out
}

export type PhaseIssue = { phaseIndex: number; message: string }

/**
 * Décision 9 : les phases sont contiguës, sans chevauchement, et couvrent toute
 * la période du projet. Deux phases sont contiguës si la seconde commence le
 * lendemain de la fin de la première, ou le lundi suivant quand la première
 * finit un vendredi (ou un samedi).
 */
export function checkPhases(project: DateRange, phases: (DateRange & { name: string })[]): PhaseIssue[] {
  const issues: PhaseIssue[] = []
  if (phases.length === 0) return [{ phaseIndex: -1, message: 'Aucune phase : ajoutez-en au moins une.' }]

  phases.forEach((p, i) => {
    if (p.end_date < p.start_date) issues.push({ phaseIndex: i, message: `${p.name} : la fin précède le début.` })
  })
  if (phases[0].start_date > project.start_date) {
    issues.push({ phaseIndex: 0, message: `Le début du projet n'est couvert par aucune phase.` })
  }
  if (phases[0].start_date < project.start_date) {
    issues.push({ phaseIndex: 0, message: `${phases[0].name} commence avant le projet.` })
  }
  const last = phases[phases.length - 1]
  if (!isContiguous(last.end_date, addDays(project.end_date, 1)) && last.end_date < project.end_date) {
    issues.push({ phaseIndex: phases.length - 1, message: `La fin du projet n'est couverte par aucune phase.` })
  }
  if (last.end_date > project.end_date) {
    issues.push({ phaseIndex: phases.length - 1, message: `${last.name} finit après le projet.` })
  }
  for (let i = 1; i < phases.length; i++) {
    const prev = phases[i - 1]
    const cur = phases[i]
    if (cur.start_date <= prev.end_date) {
      issues.push({ phaseIndex: i, message: `${cur.name} chevauche ${prev.name}.` })
    } else if (!isContiguous(prev.end_date, cur.start_date)) {
      issues.push({ phaseIndex: i, message: `Trou entre ${prev.name} et ${cur.name}.` })
    }
  }
  return issues
}

/** `next` commence juste après `end` (lendemain, ou après le week-end). */
export function isContiguous(end: IsoDate, next: IsoDate): boolean {
  let d = addDays(end, 1)
  while (isoDow(d) >= 6 && d < next) d = addDays(d, 1)
  return d === next
}

/** Phase qui contient une date. */
export function phaseAt<T extends DateRange>(phases: T[], d: IsoDate): T | undefined {
  return phases.find((p) => p.start_date <= d && d <= p.end_date)
}
