/**
 * Couche d'accès aux données : SEUL point d'entrée des écrans vers la base.
 *
 * Aujourd'hui elle s'appuie sur PGlite (base locale dans le navigateur).
 * Lors du déploiement sur Supabase, seule l'implémentation de ce dossier
 * changera (client supabase-js) ; les signatures exposées restent les mêmes.
 * Règle : chaque fonction renvoie des objets métier typés, jamais des lignes
 * SQL brutes ni le client de base.
 */
import { getDb, resetWithDemoData } from '../db/client'
import { LOCAL_SCHEMA } from '../db/migrations'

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

export { resetWithDemoData }
