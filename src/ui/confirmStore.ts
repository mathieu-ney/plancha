/**
 * Confirmation intégrée à l'application (remplace window.confirm) : une demande à
 * la fois, affichée par ConfirmHost (ui/confirm.tsx). `requestConfirm` renvoie une
 * promesse résolue par le choix de l'utilisateur ; Échap, un clic sur le voile ou
 * « Annuler » valent non.
 */
export type ConfirmOptions = {
  /** Titre de la fenêtre (défaut : « Confirmer »). */
  title?: string
  /** Libellé du bouton de confirmation (défaut : « Confirmer »). */
  confirmLabel?: string
  /** Action destructrice : bouton rouge. */
  danger?: boolean
}

export type PendingConfirm = ConfirmOptions & { message: string; resolve: (ok: boolean) => void }

let pending: PendingConfirm | null = null
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

export function requestConfirm(message: string, options: ConfirmOptions = {}): Promise<boolean> {
  // Une nouvelle demande remplace (et refuse) celle encore ouverte.
  pending?.resolve(false)
  return new Promise((resolve) => {
    pending = { ...options, message, resolve }
    emit()
  })
}

export function answerConfirm(ok: boolean) {
  const p = pending
  pending = null
  emit()
  p?.resolve(ok)
}

export const subscribeConfirm = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

export const pendingConfirm = () => pending
