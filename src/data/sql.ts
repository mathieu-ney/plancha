import type { Transaction } from '@electric-sql/pglite'
import { getDb } from '../db/client'
import { notifyChange } from './events'
import { whenIdle } from './writeQueue'

type Params = unknown[]

/**
 * Base prête, une fois enregistrées les saisies déjà affichées (src/data/writeQueue.ts) :
 * lectures et écritures voient toujours ce que l'écran montre.
 */
export async function readyDb() {
  await whenIdle()
  return getDb()
}

/** Lecture : renvoie les lignes typées. */
export async function select<T>(sql: string, params: Params = []): Promise<T[]> {
  const db = await readyDb()
  const res = await db.query<T>(sql, params)
  return res.rows
}

export async function selectOne<T>(sql: string, params: Params = []): Promise<T | undefined> {
  return (await select<T>(sql, params))[0]
}

/** Écriture simple (une requête), puis notification. */
export async function write(sql: string, params: Params = []): Promise<void> {
  const db = await readyDb()
  await db.query(sql, params)
  notifyChange()
}

/** Écriture en plusieurs requêtes dans une transaction, puis notification. */
export async function writeTx<R>(fn: (tx: Transaction) => Promise<R>): Promise<R> {
  const db = await readyDb()
  const r = await db.transaction(fn)
  notifyChange()
  return r
}

/** Messages lisibles pour les erreurs de contrainte PostgreSQL. */
export function friendlyError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  if (/duplicate key/.test(msg)) return 'Cette valeur existe déjà.'
  if (/foreign key/.test(msg)) return 'Élément encore utilisé ailleurs : suppression impossible.'
  if (/check constraint|violates check/.test(msg)) return 'Valeur invalide.'
  return msg
}
