/**
 * Couche d'accès aux données : SEUL point d'entrée des écrans vers la base.
 *
 * Aujourd'hui elle s'appuie sur PGlite (base locale dans le navigateur).
 * Lors du déploiement sur Supabase, seule l'implémentation de ce dossier
 * changera (client supabase-js) ; les signatures exposées restent les mêmes.
 * Règle : chaque fonction renvoie des objets métier typés, jamais des lignes
 * SQL brutes ni le client de base.
 */
import { getDb, resetWithDemoData as resetDb } from '../db/client'
export { getOwnership, onOwnershipChange, takeOverDatabase, type DbOwnership } from '../db/client'
import { LOCAL_SCHEMA } from '../db/migrations'
import { spreadAllVersionsForDemo } from './allocation'
import { lateLeaveDemo, staffDemo, staffLargeDemo } from './staffing'
import { actualsDemo, actualsLargeDemo } from './actuals'
import { createDraftVersion } from './plan'
import { selectOne } from './sql'
import { notifyChange } from './events'

/** Projet de démo volumineux (supabase/seed.sql) : banc de mesure des calendriers, docs/PERF.md. */
export const LARGE_DEMO = 'Programme Atlas (démo volumineuse)'

export * from './types'
export * from './referential'
export * from './projects'
export * from './plan'
export * from './allocation'
export * from './staffing'
export * from './actuals'
export * from './synthesis'
export * from './projectStore'
export { onPendingWritesChange, pendingWrites } from './writeQueue'
export { onDataChange } from './events'
export { friendlyError } from './sql'

export type DatabaseStatus = {
  postgresVersion: string
  appliedMigrations: string[]
}

export async function getDatabaseStatus(): Promise<DatabaseStatus> {
  const db = await getDb()
  const version = await db.query<{ v: string }>(`select current_setting('server_version') as v`)
  const migrations = await db.query<{ name: string }>(
    `select name from ${LOCAL_SCHEMA}.migrations order by name`,
  )
  return {
    postgresVersion: version.rows[0].v,
    appliedMigrations: migrations.rows.map((r) => r.name),
  }
}

export async function resetWithDemoData(): Promise<void> {
  await resetDb()
  // Le plan détaillé des versions de démo est calculé par le moteur de répartition.
  await spreadAllVersionsForDemo()
  // Staffing de démo : des personnes reprennent les ressources génériques de la V2.
  await staffDemo()
  // Congé saisi après le staffing : alerte « Charge sur un congé ».
  await lateLeaveDemo()
  // Réalisé de démo : semaines saisies et vérifiées jusqu’au 27/11, issues du staffing avec quelques écarts.
  await actualsDemo()
  // Démo volumineuse : staffing complet, réalisé, puis un brouillon V2 pour retoucher le plan.
  await staffLargeDemo(LARGE_DEMO)
  await actualsLargeDemo(LARGE_DEMO)
  const large = await selectOne<{ id: string }>(`select id from project where name = $1`, [LARGE_DEMO])
  if (large) await createDraftVersion(large.id)
  notifyChange()
}
