/**
 * Saisie du plan en ETP (équivalent temps plein) : 1 ETP = tous les jours
 * ouvrés (hors fériés) de la période. Le plan reste stocké en jours, au pas de 0,25 j.
 */

/** Jours correspondant à `fte` ETP sur `workingDays` jours ouvrés, arrondis au 0,25 j. */
export function fteToDays(fte: number, workingDays: number): number {
  return Math.round(fte * workingDays * 4) / 4
}

/** ETP moyen de `days` jours sur `workingDays` jours ouvrés (0 si la période est vide). */
export function daysToFte(days: number, workingDays: number): number {
  return workingDays > 0 ? days / workingDays : 0
}
