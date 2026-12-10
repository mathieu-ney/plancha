import { friendlyError } from '../data'
import { requestConfirm, type ConfirmOptions } from './confirmStore'

// ───────────── Messages (toast) ─────────────

/** Bouton du message (ex. « Annuler ») : un clic l'exécute et ferme le message. */
export type ToastAction = { label: string; run: () => unknown }
export type Toast = { kind: 'info' | 'error'; text: string; action?: ToastAction } | null
let toast: Toast = null
const toastListeners = new Set<() => void>()
let toastTimer: ReturnType<typeof setTimeout> | undefined

function emit() {
  toastListeners.forEach((l) => l())
}

export function subscribeToast(cb: () => void): () => void {
  toastListeners.add(cb)
  return () => toastListeners.delete(cb)
}

export const currentToast = (): Toast => toast

export function dismissToast(): void {
  toast = null
  emit()
}

export function showToast(text: string, kind: 'info' | 'error' = 'info', action?: ToastAction): void {
  toast = { kind, text, action }
  emit()
  clearTimeout(toastTimer)
  // Un message avec action reste plus longtemps, le temps de cliquer.
  toastTimer = setTimeout(dismissToast, action ? 10000 : kind === 'error' ? 6000 : 3000)
}

/** Exécute une écriture ; une erreur est affichée en message, jamais levée. */
export async function act(p: Promise<unknown>, success?: string): Promise<boolean> {
  try {
    await p
    if (success) showToast(success)
    return true
  } catch (e) {
    showToast(friendlyError(e), 'error')
    return false
  }
}

/** Demande une confirmation dans l'application (fenêtre modale, pas window.confirm). */
export function confirmAction(message: string, options?: ConfirmOptions): Promise<boolean> {
  return requestConfirm(message, options)
}

// ───────────── Formats ─────────────

/** Montant en euros, sans décimales : 12 500 €. */
export const fmtEur = (n: number) =>
  new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n)

/** Jours : 12,5 j */
export const fmtDays = (n: number) => `${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(n)} j`

/** Parse un nombre saisi à la française (virgule acceptée). */
export function parseNum(v: string): number {
  return Number(v.replace(/\s/g, '').replace(',', '.'))
}
