import { useState } from 'react'
import { createPortal } from 'react-dom'
import { fmtShort, type IsoDate } from '../domain/dates'
import { describeUnplaced } from '../domain/paste'
import { fmtNum } from './calendarUtils'
import { useMarquee, useSelectionVersion, type GridClipboard, type GridSelection, type MarqueeStore } from './gridSelection'

type Preview = Awaited<ReturnType<GridClipboard['previewRepeat']>>

/** Rectangle du cliquer-glisser : seul ce composant se redessine quand la souris bouge. */
function MarqueeBox({ store }: { store: MarqueeStore }) {
  const m = useMarquee(store)
  return m && (Math.abs(m.x1 - m.x0) > 4 || Math.abs(m.y1 - m.y0) > 4)
    ? createPortal(
        <div
          className="sel-marquee"
          style={{ left: Math.min(m.x0, m.x1), top: Math.min(m.y0, m.y1), width: Math.abs(m.x1 - m.x0), height: Math.abs(m.y1 - m.y0) }}
        />,
        document.body,
      )
    : null
}

/**
 * Barre de sélection fixe en bas du calendrier (SPEC §4.6) : somme et rappel
 * « Échap sortir » ; « Répéter… jusqu'au » quand la sélection couvre des
 * semaines entières, avec un aperçu avant validation.
 */
export function SelectionBar({
  sel,
  clip,
  labelOf,
  defaultUntil,
}: {
  sel: GridSelection
  clip: GridClipboard
  labelOf: (target: string) => string
  defaultUntil: IsoDate
}) {
  const [until, setUntil] = useState<IsoDate | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState(false)
  // Se redessine à chaque changement de sélection (le calendrier, lui, ne se redessine pas).
  useSelectionVersion(sel)
  const { sum, count } = clip.stats()
  const box = <MarqueeBox store={sel.marqueeStore} />
  if (count === 0) return box

  const runPreview = async (d: IsoDate) => {
    setBusy(true)
    try {
      setPreview(await clip.previewRepeat(d))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="selection-bar" role="status">
      {box}
      <span>
        Somme <strong>{fmtNum(sum)} j</strong>
      </span>
      <span className="muted small">Échap sortir</span>
      {clip.canRepeat() &&
        (until === null ? (
          <button type="button" className="btn small" onClick={() => setUntil(defaultUntil)}>
            Répéter…
          </button>
        ) : (
          <span className="repeat">
            Répéter jusqu’au{' '}
            <input
              type="date"
              className="field boxed"
              aria-label="Répéter jusqu’au"
              value={until}
              onChange={(e) => {
                setUntil(e.target.value)
                setPreview(null)
              }}
            />
            <button type="button" className="btn small" disabled={!until || busy} onClick={() => runPreview(until)}>
              Aperçu
            </button>
            <button
              type="button"
              className="btn ghost small"
              onClick={() => {
                setUntil(null)
                setPreview(null)
              }}
            >
              Fermer
            </button>
          </span>
        ))}
      {preview && until && (
        <div className="repeat-preview">
          <div>
            <strong>{preview.weeks}</strong> semaine{preview.weeks > 1 ? 's' : ''} jusqu’au {fmtShort(until)} ·{' '}
            <strong>{preview.changed}</strong> cellule{preview.changed > 1 ? 's' : ''} modifiée{preview.changed > 1 ? 's' : ''}
          </div>
          {preview.gaps.size > 0 && (
            <div>
              Écart de total par ligne :{' '}
              {[...preview.gaps]
                .filter(([, g]) => Math.abs(g) > 0.001)
                .map(([t, g]) => `${labelOf(t)} ${g > 0 ? '+' : '−'}${fmtNum(Math.abs(g))} j`)
                .join(' · ') || 'aucun'}
            </div>
          )}
          {preview.missing.length > 0 && <div className="warn-text">{describeUnplaced(preview.missing)}</div>}
          <button
            type="button"
            className="btn primary small"
            disabled={busy || preview.changed === 0}
            onClick={async () => {
              setBusy(true)
              await clip.repeat(until)
              setBusy(false)
              setPreview(null)
              setUntil(null)
              sel.clear()
            }}
          >
            Valider la répétition
          </button>
        </div>
      )}
    </div>
  )
}
