import { PGlite } from '@electric-sql/pglite'
import { LOCAL_SCHEMA, runMigrations } from './migrations'
import seedSql from '../../supabase/seed.sql?raw'

/**
 * Base PostgreSQL locale (PGlite), stockée dans le navigateur (IndexedDB).
 * Réservé à la couche d'accès aux données (src/data) : les écrans ne
 * l'importent jamais directement, pour pouvoir passer à Supabase plus tard
 * sans les modifier.
 *
 * Un seul onglet à la fois : PGlite garde la base en mémoire et la recopie
 * dans IndexedDB ; deux onglets ouverts en même temps s'écraseraient. Un verrou
 * (Web Locks) réserve donc la base au premier onglet. Les autres affichent
 * « ouvert dans un autre onglet » et peuvent la reprendre (« Utiliser ici ») :
 * l'onglet dépossédé ferme alors sa base et n'écrit plus rien.
 */
const DATA_DIR = 'idb://plancha'
const LOCK = 'plancha-db'
const TAKE_OVER_KEY = 'plancha-take-over'

/** owner : cet onglet détient la base ; elsewhere : un autre onglet l'a ; lost : un autre onglet l'a reprise. */
export type DbOwnership = 'pending' | 'owner' | 'elsewhere' | 'lost'

let ownership: DbOwnership = 'pending'
const ownershipListeners = new Set<() => void>()
let resolveOwner: () => void = () => {}
const owned = new Promise<void>((r) => (resolveOwner = r))
let dbPromise: Promise<PGlite> | null = null
let tookOver = false

function setOwnership(s: DbOwnership) {
  ownership = s
  for (const fn of ownershipListeners) fn()
}

export function getOwnership(): DbOwnership {
  return ownership
}

export function onOwnershipChange(fn: () => void): () => void {
  ownershipListeners.add(fn)
  return () => ownershipListeners.delete(fn)
}

/** Reprend la base dans cet onglet : l'onglet qui l'avait passe en « repris ailleurs ». */
export function takeOverDatabase(): void {
  sessionStorage.setItem(TAKE_OVER_KEY, '1')
  location.reload()
}

function acquire() {
  if (typeof navigator === 'undefined' || !navigator.locks) {
    // Navigateur sans Web Locks : pas de protection possible, on ouvre quand même.
    setOwnership('owner')
    resolveOwner()
    return
  }
  tookOver = sessionStorage.getItem(TAKE_OVER_KEY) === '1'
  sessionStorage.removeItem(TAKE_OVER_KEY)
  const options: LockOptions = tookOver ? { steal: true } : { ifAvailable: true }
  navigator.locks
    .request(LOCK, options, async (lock) => {
      if (!lock) {
        setOwnership('elsewhere')
        return
      }
      setOwnership('owner')
      resolveOwner()
      // Garder le verrou tant que l'onglet est ouvert.
      await new Promise<never>(() => {})
    })
    .catch((e: unknown) => {
      // Verrou repris par un autre onglet : fermer la base, ne plus rien écrire.
      if (e instanceof DOMException && e.name === 'AbortError') {
        setOwnership('lost')
        void dbPromise?.then((db) => db.close()).catch(() => {})
      }
    })
}

acquire()

export function getDb(): Promise<PGlite> {
  if (ownership === 'lost') return Promise.reject(new Error('PlanCha est ouvert dans un autre onglet.'))
  dbPromise ??= owned.then(async () => {
    // Après une reprise, laisser à l'ancien onglet le temps de fermer sa base.
    if (tookOver) await new Promise((r) => setTimeout(r, 400))
    // Synchronisation IndexedDB en arrière-plan : sinon chaque requête attend l'écriture disque (≈ 40 ms) et
    // un rechargement d'écran après saisie prenait près de 2 s.
    const db = await PGlite.create(DATA_DIR, { relaxedDurability: true })
    await runMigrations(db)
    return db
  })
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
