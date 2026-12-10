/**
 * Modification d'une version du plan de charge (SPEC §3.4, décision 4).
 *
 * - Le brouillon est toujours modifiable.
 * - La version de référence (dernière enregistrée, sans brouillon en cours)
 *   reste modifiable tant que le projet n'a ni staffing ni réalisé : personne
 *   n'est encore affecté, rien n'est consommé, il n'y a rien à protéger.
 * - Dès le premier jour staffé ou réalisé (ou coût hors équipe réel), elle est
 *   figée : on passe par « Nouvelle version ». Si staffing et réalisé sont
 *   entièrement effacés, elle redevient modifiable (règle calculée à la volée).
 * - Les versions plus anciennes sont toujours figées.
 */
export type VersionEditState =
  /** Brouillon : modifiable. */
  | 'draft'
  /** Référence enregistrée, projet sans staffing ni réalisé : modifiable. */
  | 'open'
  /** Référence enregistrée, staffing ou réalisé saisi : figée. */
  | 'frozen'
  /** Version enregistrée qui n'est plus la dernière : figée. */
  | 'archived'

export type VersionFacts = {
  status: 'draft' | 'saved'
  /** Aucune version (brouillon compris) de numéro supérieur. */
  isLatest: boolean
  /** Le projet a du staffing ou du réalisé (jours, semaines saisies, coûts hors équipe réels). */
  projectStarted: boolean
}

export function versionEditState(f: VersionFacts): VersionEditState {
  if (f.status === 'draft') return 'draft'
  if (!f.isLatest) return 'archived'
  return f.projectStarted ? 'frozen' : 'open'
}

export function isEditable(state: VersionEditState): boolean {
  return state === 'draft' || state === 'open'
}
