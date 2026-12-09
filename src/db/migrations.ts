import type { PGliteInterface } from '@electric-sql/pglite'

/**
 * Migrations SQL : source unique de vérité du schéma.
 * Les mêmes fichiers (supabase/migrations/*.sql) seront appliqués plus tard
 * sur Supabase avec `supabase db push`. Ils doivent donc rester en SQL
 * PostgreSQL standard (pas de fonctions propres à Supabase comme auth.uid()
 * tant qu'on est en local).
 */
const files = import.meta.glob<string>('../../supabase/migrations/*.sql', {
  query: '?raw',
  import: 'default',
  eager: true,
})

export const migrations = Object.entries(files)
  .map(([path, sql]) => ({ name: path.split('/').pop()!, sql }))
  .sort((a, b) => a.name.localeCompare(b.name))

/** Schéma technique propre à l'exécution locale (n'existe pas sur Supabase). */
export const LOCAL_SCHEMA = 'plancha_local'

/** Applique, dans l'ordre, les migrations pas encore jouées sur cette base. */
export async function runMigrations(db: PGliteInterface): Promise<string[]> {
  await db.exec(`
    create schema if not exists ${LOCAL_SCHEMA};
    create table if not exists ${LOCAL_SCHEMA}.migrations (
      name text primary key,
      applied_at timestamptz not null default now()
    );
  `)

  const { rows } = await db.query<{ name: string }>(
    `select name from ${LOCAL_SCHEMA}.migrations`,
  )
  const applied = new Set(rows.map((r) => r.name))
  const newlyApplied: string[] = []

  for (const m of migrations) {
    if (applied.has(m.name)) continue
    await db.transaction(async (tx) => {
      await tx.exec(m.sql)
      await tx.query(`insert into ${LOCAL_SCHEMA}.migrations (name) values ($1)`, [m.name])
    })
    newlyApplied.push(m.name)
  }
  return newlyApplied
}
