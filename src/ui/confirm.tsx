import { useSyncExternalStore } from 'react'
import { answerConfirm, pendingConfirm, subscribeConfirm } from './confirmStore'
import { Modal } from './modal'

/** Fenêtre de confirmation de l'application (cf. confirmStore) : à monter une fois, à la racine. */
export function ConfirmHost() {
  const p = useSyncExternalStore(subscribeConfirm, pendingConfirm)
  if (!p) return null
  return (
    <Modal
      title={p.title ?? 'Confirmer'}
      onClose={() => answerConfirm(false)}
      width={440}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={() => answerConfirm(false)}>
            Annuler
          </button>
          <button type="button" className={`btn ${p.danger ? 'danger' : 'primary'}`} autoFocus onClick={() => answerConfirm(true)}>
            {p.confirmLabel ?? 'Confirmer'}
          </button>
        </>
      }
    >
      <p className="confirm-message">{p.message}</p>
    </Modal>
  )
}
