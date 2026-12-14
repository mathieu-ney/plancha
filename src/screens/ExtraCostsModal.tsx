import { Fragment, useState } from 'react'
import {
  addExtraCostActual,
  deleteExtraCostActual,
  getExtraCostActuals,
  updateExtraCostActual,
  type ExtraCostActualRow,
  type PrestationInfo,
} from '../data'
import { todayIso, type IsoDate } from '../domain/dates'
import { act, fmtEur, parseNum } from '../ui/actions'
import { Field, IconButton } from '../ui/components'
import { useQuery } from '../ui/hooks'
import { Modal } from '../ui/modal'

/**
 * Coûts hors équipe réels (SPEC §3.5, 1.6), ouverts depuis l'écran Staffing :
 * montants engagés en regard du budget de la version de référence.
 */
export function ExtraCostsModal({
  projectId,
  prestations,
  onClose,
}: {
  projectId: string
  prestations: PrestationInfo[]
  onClose: () => void
}) {
  const { data: costs } = useQuery(() => getExtraCostActuals(projectId), [projectId])
  const [adding, setAdding] = useState<{ id: string; date: IsoDate; amount: string; label: string } | null>(null)
  const label = (c: ExtraCostActualRow) => prestations.find((p) => p.id === c.prestation_id)?.label ?? '?'
  const totals = (costs ?? []).reduce(
    (t, c) => ({ budget: t.budget + (c.budget ?? 0), actual: t.actual + c.entries.reduce((s, e) => s + e.amount, 0) }),
    { budget: 0, actual: 0 },
  )
  return (
    <Modal
      title="Coûts hors équipe réels"
      width={860}
      onClose={onClose}
      footer={
        <button type="button" className="btn primary" onClick={onClose}>
          Fermer
        </button>
      }
    >
      <p className="muted small">Montants engagés, en regard du budget de la version de référence. Enregistrement automatique.</p>
      {!costs ? (
        <p className="muted">Chargement…</p>
      ) : costs.length === 0 ? (
        <p className="muted">Aucun coût hors équipe dans la version de référence (ils se budgètent dans le Plan de charge).</p>
      ) : (
        <table className="t">
          <thead>
            <tr>
              <th>Coût · prestation</th>
              <th>Date</th>
              <th>Libellé</th>
              <th className="num">Montant</th>
              <th className="num">Budgété</th>
              <th className="num" title="Budget − réel ; en rouge, un dépassement">Reste</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {costs.map((c) => {
              const actual = c.entries.reduce((s, e) => s + e.amount, 0)
              const left = (c.budget ?? 0) - actual
              return (
                <Fragment key={c.id}>
                  <tr className="phase-row">
                    <td colSpan={3}>
                      <strong>{c.label}</strong> <span className="muted">{label(c)}</span>
                    </td>
                    <td className="num">
                      <strong>{fmtEur(actual)}</strong>
                    </td>
                    <td className="num">{c.budget === null ? <span className="muted">hors version</span> : fmtEur(c.budget)}</td>
                    <td className={`num ${left < 0 ? 'neg' : ''}`}>{c.budget === null ? '' : fmtEur(left)}</td>
                    <td className="actions">
                      <button
                        type="button"
                        className="btn ghost small"
                        onClick={() => setAdding({ id: c.id, date: todayIso(), amount: '', label: '' })}
                      >
                        + Montant
                      </button>
                    </td>
                  </tr>
                  {c.entries.map((e) => (
                    <tr key={e.id}>
                      <td />
                      <td>
                        <Field type="date" value={e.date} boxed ariaLabel="Date" onCommit={(v) => act(updateExtraCostActual(e.id, { date: v }))} />
                      </td>
                      <td>
                        <Field value={e.label} boxed placeholder="Libellé" onCommit={(v) => act(updateExtraCostActual(e.id, { label: v }))} />
                      </td>
                      <td className="num">
                        <Field
                          value={String(e.amount)}
                          boxed
                          width={100}
                          className="num"
                          ariaLabel="Montant"
                          validate={(v) => (Number.isFinite(parseNum(v)) && parseNum(v) >= 0 ? null : 'Montant invalide.')}
                          onCommit={(v) => act(updateExtraCostActual(e.id, { amount: parseNum(v) }))}
                        />
                      </td>
                      <td colSpan={2} />
                      <td className="actions">
                        <IconButton label="Supprimer ce montant" danger onClick={() => act(deleteExtraCostActual(e.id))}>
                          ✕
                        </IconButton>
                      </td>
                    </tr>
                  ))}
                  {adding?.id === c.id && (
                    <tr>
                      <td />
                      <td>
                        <input
                          className="field boxed"
                          type="date"
                          aria-label="Date"
                          value={adding.date}
                          onChange={(ev) => setAdding({ ...adding, date: ev.target.value })}
                        />
                      </td>
                      <td>
                        <input
                          className="field boxed"
                          placeholder="Libellé (facture, commande…)"
                          value={adding.label}
                          onChange={(ev) => setAdding({ ...adding, label: ev.target.value })}
                        />
                      </td>
                      <td className="num">
                        <input
                          className="field boxed num"
                          style={{ width: 100 }}
                          placeholder="Montant €"
                          aria-label="Montant"
                          value={adding.amount}
                          onChange={(ev) => setAdding({ ...adding, amount: ev.target.value })}
                        />
                      </td>
                      <td colSpan={3} className="actions">
                        <button
                          type="button"
                          className="btn primary small"
                          disabled={!adding.date || !(parseNum(adding.amount) > 0)}
                          onClick={async () => {
                            if (await act(addExtraCostActual(c.id, adding.date, parseNum(adding.amount), adding.label))) setAdding(null)
                          }}
                        >
                          Ajouter
                        </button>
                        <button type="button" className="btn ghost small" onClick={() => setAdding(null)}>
                          Annuler
                        </button>
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
            <tr className="total-row">
              <td colSpan={3}>Total</td>
              <td className="num">
                <strong>{fmtEur(totals.actual)}</strong>
              </td>
              <td className="num">{fmtEur(totals.budget)}</td>
              <td className={`num ${totals.actual > totals.budget ? 'neg' : ''}`}>{fmtEur(totals.budget - totals.actual)}</td>
              <td />
            </tr>
          </tbody>
        </table>
      )}
    </Modal>
  )
}
