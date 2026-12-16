import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { getOwnership, onDataChange, onOwnershipChange, type DbOwnership } from '../data'

/** Chargements useQuery en cours : le banc de mesure (src/dev/perf.ts) attend qu'il n'y en ait plus. */
let inFlight = 0
export const pendingQueries = () => inFlight

/**
 * Charge une donnée asynchrone et la recharge à chaque écriture en base.
 * `deps` : relance aussi la requête quand ces valeurs changent.
 */
export function useQuery<T>(load: () => Promise<T>, deps: unknown[]): { data: T | undefined; error: string | null } {
  const [data, setData] = useState<T | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  // `deps` porte les paramètres de `load` (liste volontairement dynamique).
  // oxlint-disable-next-line react/use-memo, react-hooks/exhaustive-deps
  const run = useCallback(load, deps)

  useEffect(() => {
    let alive = true
    const go = () => {
      inFlight++
      return run()
        .then((d) => {
          if (alive) {
            setData(d)
            setError(null)
          }
        })
        .catch((e: unknown) => alive && setError(String(e)))
        .finally(() => inFlight--)
    }
    void go()
    const off = onDataChange(() => void go())
    return () => {
      alive = false
      off()
    }
  }, [run])

  return { data, error }
}

// ───────────── Routage par ancre (#/…) ─────────────

function subscribeHash(cb: () => void) {
  window.addEventListener('hashchange', cb)
  return () => window.removeEventListener('hashchange', cb)
}

/** Chemin courant, ex. « /p/123/parametres ». */
export function useRoute(): string {
  return useSyncExternalStore(subscribeHash, () => window.location.hash.replace(/^#/, '') || '/')
}

export function navigate(path: string): void {
  window.location.hash = path
}

/** Cet onglet détient-il la base locale ? (un seul onglet à la fois) */
export function useDbOwnership(): DbOwnership {
  return useSyncExternalStore(onOwnershipChange, getOwnership)
}
