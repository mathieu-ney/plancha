import { useState, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/**
 * Pastille d'état placée dans l'en-tête d'une ligne de rôle (Staffing, calendrier du
 * Plan de charge). Sans menu : simple repère, ou bouton si `onClick`. Avec menu : un clic
 * ouvre un menu flottant (rendu dans le body pour passer au-dessus de la grille).
 */
export function StatusPill({
  tone,
  label,
  title,
  onClick,
  menu,
}: {
  tone: 'ok' | 'off' | 'accent'
  label: ReactNode
  title?: string
  onClick?: () => void
  menu?: (close: () => void) => ReactNode
}) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const stop = (e: MouseEvent) => e.stopPropagation()
  if (!onClick && !menu)
    return (
      <span className={`phase-status ${tone}`} title={title}>
        {label}
      </span>
    )
  return (
    <>
      <button
        type="button"
        className={`phase-status ${tone}`}
        title={title}
        aria-expanded={menu ? !!at : undefined}
        onClick={(e) => {
          stop(e)
          if (!menu) return onClick?.()
          const r = e.currentTarget.getBoundingClientRect()
          setAt(at ? null : { x: r.left, y: r.bottom + 4 })
        }}
      >
        {label}
        {menu && ' ▾'}
      </button>
      {menu &&
        at &&
        createPortal(
          <>
            <span className="phase-menu-backdrop" onClick={() => setAt(null)} />
            <span className="phase-menu" style={{ left: at.x, top: at.y }} role="menu">
              {menu(() => setAt(null))}
            </span>
          </>,
          document.body,
        )}
    </>
  )
}
