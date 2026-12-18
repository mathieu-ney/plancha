/**
 * File des enregistrements en arrière-plan (saisie immédiate, docs/PERF-LOTS.md lot D).
 *
 * Une saisie s'affiche tout de suite (store du projet), puis son enregistrement
 * passe dans cette file : un à la fois, dans l'ordre des saisies. Les lectures et
 * les autres écritures (src/data/sql.ts) attendent que la file soit vide : elles
 * voient donc toujours les saisies déjà affichées.
 *
 * La recopie sur disque (IndexedDB) suit l'enregistrement sans bloquer la file
 * (`trackSync`) : l'état « Enregistrement… » dure jusqu'à ce qu'elle soit faite.
 */
let tail: Promise<void> = Promise.resolve()
let pending = 0
let syncing = 0
const listeners = new Set<() => void>()

const emit = () => {
  for (const fn of listeners) fn()
}

/** Ajoute un enregistrement à la file ; la promesse renvoyée échoue s'il échoue. */
export function enqueue(job: () => Promise<void>): Promise<void> {
  pending++
  emit()
  const run = tail.then(job).finally(() => {
    pending--
    emit()
  })
  tail = run.catch(() => undefined)
  return run
}

/** Enregistrements en attente ou en cours, recopie sur disque comprise (état « Enregistrement… »). */
export const pendingWrites = () => pending + syncing

/** Enregistrements de la file seulement (les lectures n'attendent qu'eux). */
export const queuedWrites = () => pending

/** Suit une recopie sur disque : comptée dans pendingWrites jusqu'à sa fin, sans bloquer la file. */
export function trackSync(p: Promise<unknown>): void {
  syncing++
  emit()
  void p.then(
    () => undefined,
    () => undefined,
  ).finally(() => {
    syncing--
    emit()
  })
}

export function onPendingWritesChange(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Attend que la file soit vide (enregistrements ajoutés entre-temps compris). */
export async function whenIdle(): Promise<void> {
  while (pending > 0) await tail
}
