/**
 * File des enregistrements en arrière-plan (saisie immédiate, docs/PERF-LOTS.md lot D).
 *
 * Une saisie s'affiche tout de suite (store du projet), puis son enregistrement
 * passe dans cette file : un à la fois, dans l'ordre des saisies. Les lectures et
 * les autres écritures (src/data/sql.ts) attendent que la file soit vide : elles
 * voient donc toujours les saisies déjà affichées.
 */
let tail: Promise<void> = Promise.resolve()
let pending = 0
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

/** Enregistrements en attente ou en cours. */
export const pendingWrites = () => pending

export function onPendingWritesChange(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Attend que la file soit vide (enregistrements ajoutés entre-temps compris). */
export async function whenIdle(): Promise<void> {
  while (pending > 0) await tail
}
