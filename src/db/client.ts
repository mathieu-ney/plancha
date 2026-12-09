import { PGlite } from '@electric-sql/pglite'
import { LOCAL_SCHEMA, runMigrations } from './migrations'
import seedSql from '../../supabase/seed.sql?raw'

/**
 * Base PostgreSQL locale (PGlite), stockée dans le navigateur (IndexedDB).
 * Réservé à la couche d'accès aux données (src/data) : les écrans ne
 * l'importent jamais directement, pour pouvoir passer à Supabase plus tard
 * sans les modifier.
 */
const DATA_DIR = 'idb://plancha'

let dbPromise: Promise<PGlite> | null = null

export function getDb(): Promise<PGlite> {
  dbPromise ??= (async () => {
    const db = await PGlite.create(DATA_DIR)
    await runMigrations(db)
    return db
  })()
  return dbPromise
}

/**
 * Efface toutes les données locales, rejoue les migrations puis charge le jeu
 * de démonstration (supabase/seed.sql). Usage local uniquement.
 */
export async function resetWithDemoData(): Promise<void> {
  const db = await getDb()
  await db.exec(`
    drop schema if exists public cascade;
    drop schema if exists ${LOCAL_SCHEMA} cascade;
    create schema public;
  `)
  await runMigrations(db)
  await db.exec(seedSql)
}
