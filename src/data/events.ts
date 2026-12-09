/**
 * Notification « les données ont changé » : chaque écriture la déclenche et les
 * écrans abonnés (hook useQuery) se rechargent. Enregistrement automatique =
 * pas de bouton Enregistrer, la vue reflète toujours la base.
 */
type Listener = () => void
const listeners = new Set<Listener>()

export function onDataChange(fn: Listener): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function notifyChange(): void {
  for (const fn of listeners) fn()
}
