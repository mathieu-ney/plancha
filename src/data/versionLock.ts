/**
 * Verrou des versions du plan de charge côté données (règle : domain/versionLock).
 */
import type { Transaction } from '@electric-sql/pglite'
import { isEditable, versionEditState, type VersionEditState } from '../domain/versionLock'

/** Le projet `$p` (expression SQL) a du staffing ou du réalisé. */
export const projectStartedSql = (p: string) => `(
  exists (select 1 from staffed_load lk_s where lk_s.project_id = ${p})
  or exists (select 1 from actual_load lk_a where lk_a.project_id = ${p})
  or exists (select 1 from actual_week lk_w where lk_w.project_id = ${p})
  or exists (select 1 from extra_cost_actual lk_x join extra_cost lk_e on lk_e.id = lk_x.extra_cost_id
             join prestation lk_p on lk_p.id = lk_e.prestation_id where lk_p.project_id = ${p}))`

/** La version d'alias `v` n'a pas de version de numéro supérieur. */
export const isLatestSql = (v: string) =>
  `(not exists (select 1 from plan_version lk_n where lk_n.project_id = ${v}.project_id and lk_n.number > ${v}.number))`

/** Prédicat SQL : la version d'alias `v` est modifiable (même règle que versionEditState). */
export const editableVersionSql = (v: string) =>
  `(${v}.status = 'draft' or (${isLatestSql(v)} and not ${projectStartedSql(`${v}.project_id`)}))`

export async function versionStateInTx(tx: Transaction, versionId: string): Promise<VersionEditState | null> {
  const { rows } = await tx.query<{ status: 'draft' | 'saved'; is_latest: boolean; started: boolean }>(
    `select v.status, ${isLatestSql('v')} as is_latest, ${projectStartedSql('v.project_id')} as started
     from plan_version v where v.id = $1`,
    [versionId],
  )
  const r = rows[0]
  return r ? versionEditState({ status: r.status, isLatest: r.is_latest, projectStarted: r.started }) : null
}

const REFUSALS: Record<VersionEditState, string> = {
  draft: '',
  open: '',
  frozen: 'Version figée : du staffing ou du réalisé est saisi. Créez une nouvelle version.',
  archived: 'Version enregistrée : elle n’est plus modifiable.',
}

/** Refuse une écriture sur une version non modifiable (état déjà connu : store du projet). */
export function checkEditable(state: VersionEditState | null | undefined): VersionEditState {
  if (!state) throw new Error('Version introuvable.')
  if (!isEditable(state)) throw new Error(REFUSALS[state])
  return state
}

/** Refuse toute écriture sur une version non modifiable. */
export async function assertEditable(tx: Transaction, versionId: string): Promise<VersionEditState> {
  return checkEditable(await versionStateInTx(tx, versionId))
}
