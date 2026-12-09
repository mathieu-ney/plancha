/**
 * Sélection dans un calendrier (SPEC §4.6) : cliquer-glisser, Maj + clic ou
 * Maj + flèches pour étendre, Ctrl + clic pour ajouter ou retirer une cellule,
 * clic sur un en-tête de ligne ou de colonne, Échap pour vider.
 * Les cellules sont repérées par (clé de ligne, clé de colonne).
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { mondayOf, type IsoDate } from '../domain/dates'
import {
  coversWholeWeeks,
  describeUnplaced,
  makeBlock,
  planPaste,
  planRepeat,
  selectionStats,
  type Block,
  type CellValue,
} from '../domain/paste'
import { friendlyError } from '../data'
import { showToast } from './actions'
import { fmtNum } from './calendarUtils'

export type Pos = { row: string; col: string }
const key = (p: Pos) => `${p.row}|${p.col}`

/** Bloc copié, partagé entre les calendriers de l'application. */
let clipboard: Block | null = null
export const getClipboard = () => clipboard
export const setClipboard = (b: Block | null) => {
  clipboard = b
}

export function useGridSelection(rows: string[], cols: string[]) {
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<Pos | null>(null)
  const [active, setActive] = useState<Pos | null>(null)
  const dragging = useRef(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  // Fenêtre déplacée ou lignes changées : la sélection ne vaut plus.
  const shape = `${rows.join()}#${cols.join()}`
  const [lastShape, setLastShape] = useState(shape)
  if (shape !== lastShape) {
    setLastShape(shape)
    setSelected(new Set())
    setAnchor(null)
    setActive(null)
  }

  useEffect(() => {
    const up = () => (dragging.current = false)
    window.addEventListener('mouseup', up)
    return () => window.removeEventListener('mouseup', up)
  }, [])

  const rect = useCallback(
    (a: Pos, b: Pos): Set<string> => {
      const r1 = rows.indexOf(a.row)
      const r2 = rows.indexOf(b.row)
      const c1 = cols.indexOf(a.col)
      const c2 = cols.indexOf(b.col)
      const out = new Set<string>()
      if (r1 < 0 || r2 < 0 || c1 < 0 || c2 < 0) return out
      for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++)
        for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) out.add(key({ row: rows[r], col: cols[c] }))
      return out
    },
    [rows, cols],
  )

  const focus = () => wrapRef.current?.focus({ preventScroll: true })

  const cellDown = (p: Pos, e: MouseEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    focus()
    if (e.shiftKey && anchor) {
      setSelected(rect(anchor, p))
      setActive(p)
      return
    }
    if (e.ctrlKey || e.metaKey) {
      const n = new Set(selected)
      if (n.has(key(p))) n.delete(key(p))
      else n.add(key(p))
      setSelected(n)
      setAnchor(p)
      setActive(p)
      return
    }
    setSelected(new Set([key(p)]))
    setAnchor(p)
    setActive(p)
    dragging.current = true
  }

  const cellEnter = (p: Pos) => {
    if (!dragging.current || !anchor) return
    setSelected(rect(anchor, p))
    setActive(p)
  }

  const selectRow = (row: string, e: MouseEvent) => {
    focus()
    const cells = cols.map((col) => key({ row, col }))
    const n = e.ctrlKey || e.metaKey ? new Set(selected) : new Set<string>()
    if (e.shiftKey && anchor) for (const k of rect({ row: anchor.row, col: cols[0] }, { row, col: cols[cols.length - 1] })) n.add(k)
    else cells.forEach((k) => n.add(k))
    setSelected(n)
    if (!e.shiftKey) setAnchor({ row, col: cols[0] })
    setActive({ row, col: cols[0] })
  }

  /** Sélectionne d'un coup une plage d'une ligne (case regroupant plusieurs colonnes, ex. une semaine). */
  const selectRange = (row: string, from: string, to: string, e: MouseEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    focus()
    const a = e.shiftKey && anchor ? anchor : { row, col: from }
    const r = rect(a, { row, col: to })
    const n = e.ctrlKey || e.metaKey ? new Set(selected) : new Set<string>()
    r.forEach((k) => n.add(k))
    setSelected(n)
    if (!e.shiftKey) setAnchor(a)
    setActive({ row, col: to })
    dragging.current = true
  }

  const selectCol = (col: string, e: MouseEvent) => {
    focus()
    const n = e.ctrlKey || e.metaKey ? new Set(selected) : new Set<string>()
    if (e.shiftKey && anchor) for (const k of rect({ row: rows[0], col: anchor.col }, { row: rows[rows.length - 1], col })) n.add(k)
    else rows.forEach((row) => n.add(key({ row, col })))
    setSelected(n)
    if (!e.shiftKey) setAnchor({ row: rows[0], col })
    setActive({ row: rows[0], col })
  }

  const clear = () => {
    setSelected(new Set())
    setAnchor(null)
    setActive(null)
  }

  /** Flèches (Maj pour étendre) et Échap ; renvoie true si la touche est traitée. */
  const navKey = (e: KeyboardEvent): boolean => {
    if (e.key === 'Escape') {
      clear()
      return true
    }
    const moves: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }
    const m = moves[e.key]
    if (!m || !active) return false
    const r = Math.max(0, Math.min(rows.length - 1, rows.indexOf(active.row) + m[0]))
    const c = Math.max(0, Math.min(cols.length - 1, cols.indexOf(active.col) + m[1]))
    const p = { row: rows[r], col: cols[c] }
    setActive(p)
    if (e.shiftKey && anchor) setSelected(rect(anchor, p))
    else {
      setSelected(new Set([key(p)]))
      setAnchor(p)
    }
    return true
  }

  // Seules les cellules affichées comptent (au changement d'échelle, l'ancienne sélection est vidée au rendu suivant).
  const rowSet = new Set(rows)
  const colSet = new Set(cols)
  const cells = (): Pos[] =>
    [...selected]
      .map((k) => {
        const i = k.lastIndexOf('|')
        return { row: k.slice(0, i), col: k.slice(i + 1) }
      })
      .filter((p) => rowSet.has(p.row) && colSet.has(p.col))

  return {
    wrapRef,
    selected,
    active: active && rowSet.has(active.row) && colSet.has(active.col) ? active : null,
    isSelected: (row: string, col: string) => selected.has(`${row}|${col}`),
    isActive: (row: string, col: string) => active?.row === row && active.col === col,
    cellDown,
    cellEnter,
    selectRow,
    selectCol,
    selectRange,
    navKey,
    clear,
    cells,
  }
}

export type GridSelection = ReturnType<typeof useGridSelection>

// ───────────── Copier-coller, annulation, semaine type ─────────────

export type PasteOutcome<S> = {
  message: string
  changed: number
  missing: { date: IsoDate; q: number; why: string; who: string }[]
  gaps: Map<string, number>
  snapshot: S
}

/** Ce que chaque calendrier fournit pour le copier-coller. */
export type GridAdapter<S> = {
  /** Lignes dans l'ordre d'affichage. */
  rows: string[]
  /** Copier-coller possible (échelle Jour, calendrier modifiable). */
  canPaste: boolean
  valueOf: (row: string, col: string) => number
  parentOf: (row: string) => string | undefined
  /** Identifiant à écrire pour une ligne modifiable (personne, ressource), sinon null. */
  targetOf: (row: string) => string | null
  labelOf: (target: string) => string
  paste: (cells: { target: string; date: IsoDate; days: number }[], dryRun: boolean) => Promise<PasteOutcome<S>>
  restore: (snapshot: S) => Promise<void>
  /** Ouvre la saisie d'une cellule (Entrée, F2 ou frappe d'un chiffre). */
  edit: (row: string, col: string, initial?: string) => void
  /** Écriture en cours (pour l'état « Enregistrement… »). */
  track: <T>(p: Promise<T>) => Promise<T>
}

export function useGridClipboard<S>(sel: GridSelection, a: GridAdapter<S>) {
  const [undo, setUndo] = useState<S[]>([])

  const report = (r: PasteOutcome<S>) => {
    const miss = describeUnplaced(r.missing)
    showToast(miss ? `${r.message} ${miss}.` : r.message, miss ? 'error' : 'info')
  }

  /** Écrit des cellules (indices de ligne) ; garde l'instantané pour Ctrl + Z. */
  const apply = async (writes: CellValue[]) => {
    const cells = writes
      .map((w) => ({ target: a.targetOf(a.rows[w.row]), date: w.date, days: w.value }))
      .filter((c): c is { target: string; date: IsoDate; days: number } => c.target !== null)
    if (cells.length === 0) {
      showToast('Rien à coller sur ces lignes (non modifiables).', 'error')
      return
    }
    try {
      const r = await a.track(a.paste(cells, false))
      if (r.changed > 0) setUndo((u) => [...u.slice(-19), r.snapshot])
      report(r)
    } catch (e) {
      showToast(friendlyError(e), 'error')
    }
  }

  const blockOfSelection = () =>
    makeBlock(
      sel
        .cells()
        .filter((c) => a.rows.includes(c.row))
        .map((c) => ({ row: a.rows.indexOf(c.row), date: c.col, value: a.valueOf(c.row, c.col) })),
    )

  const copy = () => {
    const b = blockOfSelection()
    if (!b) return
    setClipboard(b)
    // Aussi dans le presse-papiers du système (tableur), au mieux.
    const byRow = new Map<number, Map<IsoDate, number>>()
    for (const e of b.entries) byRow.set(e.dr, (byRow.get(e.dr) ?? new Map()).set(e.date, e.value))
    const dates = [...new Set(b.entries.map((e) => e.date))].sort()
    const tsv = [...byRow.keys()]
      .sort((x, y) => x - y)
      .map((r) => dates.map((d) => fmtNum(byRow.get(r)?.get(d) ?? 0)).join('\t'))
      .join('\n')
    void navigator.clipboard?.writeText(tsv).catch(() => undefined)
    showToast(`${b.entries.length} cellule${b.entries.length > 1 ? 's' : ''} copiée${b.entries.length > 1 ? 's' : ''}.`)
  }

  const paste = async () => {
    const block = getClipboard()
    if (!block) return showToast('Rien à coller : copiez d’abord des cellules (Ctrl + C).', 'error')
    if (!a.canPaste) return showToast('Le collage se fait à l’échelle Jour, sur un calendrier modifiable.', 'error')
    if (!sel.active) return
    const cells = sel.cells()
    const rowIdx = cells.map((c) => a.rows.indexOf(c.row))
    const dates = cells.map((c) => c.col).sort()
    const dest =
      cells.length > 1
        ? { rowFrom: Math.min(...rowIdx), rowTo: Math.max(...rowIdx), dateFrom: dates[0], dateTo: dates[dates.length - 1] }
        : undefined
    await apply(planPaste(block, { row: a.rows.indexOf(sel.active.row), date: sel.active.col }, a.rows.length, dest))
  }

  const undoLast = async () => {
    const last = undo[undo.length - 1]
    if (last === undefined) return showToast('Rien à annuler.')
    try {
      await a.track(a.restore(last))
      setUndo((u) => u.slice(0, -1))
      showToast('Collage annulé.')
    } catch (e) {
      showToast(friendlyError(e), 'error')
    }
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return
    const mod = e.ctrlKey || e.metaKey
    if (mod && e.key.toLowerCase() === 'c') {
      e.preventDefault()
      copy()
    } else if (mod && e.key.toLowerCase() === 'v') {
      e.preventDefault()
      void paste()
    } else if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault()
      void undoLast()
    } else if (sel.navKey(e)) {
      e.preventDefault()
    } else if (sel.active && (e.key === 'Enter' || e.key === 'F2')) {
      e.preventDefault()
      a.edit(sel.active.row, sel.active.col)
    } else if (sel.active && !mod && /^[0-9,.]$/.test(e.key)) {
      e.preventDefault()
      a.edit(sel.active.row, sel.active.col, e.key)
    }
  }

  const stats = selectionStats(sel.cells(), a.valueOf, a.parentOf)

  // Semaine type : la sélection couvre des semaines entières sur des lignes modifiables.
  const gridCells = sel
    .cells()
    .filter((c) => a.rows.includes(c.row))
    .map((c) => ({ row: a.rows.indexOf(c.row), date: c.col }))
  const canRepeat =
    a.canPaste && gridCells.length > 0 && coversWholeWeeks(gridCells) && sel.cells().some((c) => a.targetOf(c.row) !== null)

  /** Cellules d'une répétition jusqu'à une date. */
  const repeatWrites = (until: IsoDate) => {
    const b = blockOfSelection()
    if (!b) return { writes: [] as CellValue[], weeks: 0 }
    const writes = planRepeat(b, Math.min(...gridCells.map((c) => c.row)), until)
    return { writes, weeks: new Set(writes.map((w) => mondayOf(w.date))).size }
  }

  const previewRepeat = async (until: IsoDate) => {
    const { writes, weeks } = repeatWrites(until)
    const cells = writes
      .map((w) => ({ target: a.targetOf(a.rows[w.row]), date: w.date, days: w.value }))
      .filter((c): c is { target: string; date: IsoDate; days: number } => c.target !== null)
    const r = await a.paste(cells, true)
    return { ...r, weeks }
  }

  const repeat = async (until: IsoDate) => apply(repeatWrites(until).writes)

  return { onKeyDown, copy, paste, undoLast, undoCount: undo.length, stats, canRepeat, previewRepeat, repeat }
}

export type GridClipboard = ReturnType<typeof useGridClipboard>
