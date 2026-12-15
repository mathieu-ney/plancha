import { useEffect, useRef, useState } from 'react'
import { addDays, fmtShort, type IsoDate } from '../domain/dates'

/**
 * « Réalisé vérifié jusqu'au … » (SPEC 1.7) : un bouton compact qui résume
 * l'état, et un menu pour poser la date. Repère indicatif, sans effet sur les calculs.
 */
export function ActualCheckButton({
  checked,
  unchecked,
  frontier,
  projectStart,
  onSet,
  onGo,
}: {
  checked: IsoDate | null
  /** Lundis des semaines terminées non vérifiées. */
  unchecked: IsoDate[]
  /** Lundi de la semaine en cours : premier jour du staffing. */
  frontier: IsoDate
  projectStart: IsoDate
  onSet: (date: IsoDate | null) => void
  /** Affiche la grille sur une semaine (lundi). */
  onGo: (monday: IsoDate) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const lastFriday = addDays(frontier, -3)
  const started = projectStart < frontier
  const n = unchecked.length
  const weeks = `${n} sem. à vérifier`
  const [icon, text, tone] = !started
    ? ['', 'Réalisé : rien à vérifier', 'muted']
    : n === 0
      ? ['✓', `Réalisé vérifié au ${fmtShort(checked ?? lastFriday)}`, 'ok']
      : checked
        ? ['◐', `Réalisé vérifié au ${fmtShort(checked)} · ${weeks}`, 'warn']
        : ['⚠', `Réalisé : ${weeks}`, 'warn']
  const act = (f: () => void) => () => {
    setOpen(false)
    f()
  }

  return (
    <div className="actual-check" ref={ref}>
      <button
        type="button"
        className={`chip ${tone} actual-check-btn`}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={!started}
        onClick={() => setOpen((o) => !o)}
      >
        {icon && <span aria-hidden>{icon}</span>}
        {text}
        {started && <span className="caret" aria-hidden>▾</span>}
      </button>
      {open && (
        <div className="actual-check-menu" role="dialog" aria-label="Réalisé vérifié jusqu’au">
          <label>
            Réalisé vérifié jusqu’au
            <input
              type="date"
              className="field boxed"
              autoFocus
              value={checked ?? ''}
              min={projectStart}
              max={addDays(frontier, -1)}
              onChange={(e) => onSet(e.target.value || null)}
            />
          </label>
          <button type="button" disabled={checked === lastFriday} onClick={act(() => onSet(lastFriday))}>
            ✓ Jusqu’à la semaine dernière <span className="muted">({fmtShort(lastFriday)})</span>
          </button>
          {n > 0 && (
            <button type="button" onClick={act(() => onGo(unchecked[0]))}>
              → Voir la 1re semaine à vérifier <span className="muted">({fmtShort(unchecked[0])})</span>
            </button>
          )}
          {checked && (
            <button type="button" onClick={act(() => onSet(null))}>
              Effacer la date
            </button>
          )}
          <p className="muted small">
            Repère indicatif : sans effet sur le consommé ni les alertes. Dans la grille, un clic sur une semaine de la ligne
            « Réalisé » déplace aussi la limite.
          </p>
        </div>
      )}
    </div>
  )
}
