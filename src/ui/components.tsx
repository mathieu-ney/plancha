import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { currentToast, dismissToast, showToast, subscribeToast } from './actions'

export function ToastHost() {
  const t = useSyncExternalStore(subscribeToast, currentToast)
  if (!t) return null
  return (
    <div className={`toast ${t.kind === 'error' ? 'error' : ''}`} role="status">
      {t.text}
      {t.action && (
        <button
          type="button"
          className="toast-action"
          onClick={() => {
            const run = t.action!.run
            dismissToast()
            run()
          }}
        >
          {t.action.label}
        </button>
      )}
      <button
        type="button"
        aria-label="Fermer"
        onClick={dismissToast}
      >
        ✕
      </button>
    </div>
  )
}

// ───────────── Champ à enregistrement automatique ─────────────

type FieldProps = {
  value: string | number
  onCommit: (v: string) => unknown
  type?: 'text' | 'date' | 'number'
  /** Renvoie un message si la valeur est invalide (rien n'est enregistré). */
  validate?: (v: string) => string | null
  placeholder?: string
  className?: string
  step?: number
  min?: number
  ariaLabel?: string
  boxed?: boolean
  width?: number
}

/**
 * Champ enregistré à la sortie (perte du focus ou Entrée) ; Échap annule.
 * Rien n'est écrit si la valeur n'a pas changé.
 */
export function Field({
  value,
  onCommit,
  type = 'text',
  validate,
  placeholder,
  className = '',
  step,
  min,
  ariaLabel,
  boxed,
  width,
}: FieldProps) {
  const initial = String(value ?? '')
  const [draft, setDraft] = useState(initial)
  const [base, setBase] = useState(initial)
  const [invalid, setInvalid] = useState<string | null>(null)
  // Valeur relue depuis la base : on remplace le brouillon (pendant le rendu).
  if (base !== initial) {
    setBase(initial)
    setDraft(initial)
  }

  const commit = () => {
    if (draft === initial) return
    const err = validate?.(draft) ?? (type !== 'text' && draft.trim() === '' ? 'Valeur requise' : null)
    if (err) {
      setInvalid(err)
      showToast(err, 'error')
      setDraft(initial)
      return
    }
    setInvalid(null)
    onCommit(draft)
  }

  const cls = ['field', type === 'number' ? 'num' : '', type === 'date' ? 'date' : '', boxed ? 'boxed' : '', invalid ? 'invalid' : '', className]
    .filter(Boolean)
    .join(' ')
  return (
    <input
      className={cls}
      style={width ? { width } : undefined}
      type={type}
      value={draft}
      step={step}
      min={min}
      placeholder={placeholder}
      aria-label={ariaLabel ?? placeholder}
      title={invalid ?? undefined}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') {
          setDraft(initial)
          setInvalid(null)
        }
      }}
    />
  )
}

// ───────────── Cartes et petits éléments ─────────────

export function Card({
  title,
  hint,
  actions,
  children,
  flush,
  spanAll,
}: {
  title: ReactNode
  hint?: ReactNode
  actions?: ReactNode
  children: ReactNode
  flush?: boolean
  spanAll?: boolean
}) {
  return (
    <section className={`card ${spanAll ? 'span-all' : ''}`}>
      <div className="card-head">
        <h2>{title}</h2>
        {hint && <span className="hint">{hint}</span>}
        {actions && <div className="actions">{actions}</div>}
      </div>
      <div className={`card-body ${flush ? 'flush' : ''}`}>{children}</div>
    </section>
  )
}

export function IconButton({
  label,
  onClick,
  children,
  danger,
  disabled,
}: {
  label: string
  onClick: () => void
  children: ReactNode
  danger?: boolean
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      className={`icon-btn ${danger ? 'danger' : ''}`}
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  )
}

/**
 * Aide « ? » : les règles s'affichent au survol ou au focus clavier, pour garder
 * les écrans sobres. `rules` : une règle par ligne ; `up` : bulle au-dessus.
 */
export function Hint({ title, rules, up }: { title?: string; rules: ReactNode[]; up?: boolean }) {
  return (
    <span className={`hint${up ? ' up' : ''}`}>
      <button type="button" className="hint-btn" aria-label={title ? `Aide : ${title}` : 'Aide'}>
        ?
      </button>
      <span className="hint-pop" role="tooltip">
        {title && <strong>{title}</strong>}
        <ul>
          {rules.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      </span>
    </span>
  )
}
