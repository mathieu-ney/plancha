// Vérifie que les migrations et le seed s'exécutent sur PGlite (en mémoire).
// Usage : npm run check:sql
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = 'supabase/migrations'
const db = await PGlite.create()
for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
  await db.exec(readFileSync(join(dir, f), 'utf8'))
  console.log('migration OK :', f)
}
await db.exec(readFileSync('supabase/seed.sql', 'utf8'))
console.log('seed OK')
const { rows } = await db.query(`
  select (select count(*) from role) roles, (select count(*) from person) persons,
         (select count(*) from project) projects, (select count(*) from phase) phases,
         (select count(*) from sprint) sprints, (select count(*) from member) members,
         (select count(*) from prestation) prestations,
         (select count(*) from load_line) load_lines,
         (select string_agg(v.number || ':' || (select sum(amount) from prestation_budget b where b.version_id = v.id), ' ')
            from plan_version v) budgets_by_version`)
console.log(rows[0])
await db.close()
