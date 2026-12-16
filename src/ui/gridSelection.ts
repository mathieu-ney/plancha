/**
 * Sélection dans un calendrier (SPEC §4.6) : cliquer-glisser, Maj + clic ou
 * Maj + flèches pour étendre, Ctrl + clic pour ajouter ou retirer une cellule,
 * clic sur un en-tête de ligne ou de colonne, Échap pour vider.
 * Les cellules sont repérées par (clé de ligne, clé de colonne).
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent } from 'react'
import { mondayOf, type IsoDate } from '../domain/dates'
import {
  coversWholeWeeks,
  describeUnplaced,
  eraseWrites,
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

/** Rectangle tracé à la souris pendant un cliquer-glisser (coordonnées écran). */
export type Marquee = { x0: number; y0: number; x1: number; y1: number }

/**
 * Petit état du rectangle, hors du rendu de la grille : un mouvement de la
 * souris ne redessine que le rectangle (useMarquee), pas le calendrier.
 */
export class MarqueeStore {
  private value: Marquee | null = null
  private listeners = new Set<() => void>()
  get = (): Marquee | null => this.value
  set(next: Marquee | null | ((m: Marquee | null) => Marquee | null)): void {
    const v = typeof next === 'function' ? next(this.value) : next
    if (v === this.value) return
    this.value = v
    this.listeners.forEach((l) => l())
  }
  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }
}

/** Rectangle en cours, pour le seul composant qui le dessine. */
export function useMarquee(store: MarqueeStore): Marquee | null {
  return useSyncExternalStore(store.subscribe, store.get)
}

const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((k) => b.has(k))
const samePos = (a: Pos | null, b: Pos | null) => a === b || (!!a && !!b && a.row === b.row && a.col === b.col)

export function useGridSelection(rows: string[], cols: string[]) {
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<Pos | null>(null)
  const [active, setActive] = useState<Pos | null>(null)
  const dragging = useRef(false)
  const [marqueeStore] = useState(() => new MarqueeStore())

  const wrapRef = useRef<HTMLDivElement>(null)
  /** Rectangle démarré hors d'une cellule sélectionnable (ligne de rôle) : la sélection suit sa géométrie. */
  const free = useRef<{ x0: number; y0: number; base: Set<string> } | null>(null)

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
    const up = () => {
      dragging.current = false
      free.current = null
      marqueeStore.set(null)
    }
    const move = (e: globalThis.MouseEvent) => {
      if (!dragging.current) return
      marqueeStore.set((m) => (m ? { ...m, x1: e.clientX, y1: e.clientY } : m))
      const f = free.current
      if (!f || !wrapRef.current) return
      // Cellules recouvertes par le rectangle (repérées par data-row / data-col).
      const l = Math.min(f.x0, e.clientX)
      const r = Math.max(f.x0, e.clientX)
      const t = Math.min(f.y0, e.clientY)
      const b = Math.max(f.y0, e.clientY)
      const hits: Pos[] = []
      for (const el of wrapRef.current.querySelectorAll<HTMLElement>('[data-row][data-col]')) {
        const box = el.getBoundingClientRect()
        if (box.right > l && box.left < r && box.bottom > t && box.top < b) hits.push({ row: el.dataset.row!, col: el.dataset.col! })
      }
      const n = new Set(f.base)
      for (const p of hits) n.add(key(p))
      // Rien de changé (la souris reste sur les mêmes cellules) : pas de nouveau rendu.
      setSelected((s) => (sameSet(s, n) ? s : n))
      if (hits.length) {
        setAnchor((a) => (samePos(a, hits[0]) ? a : hits[0]))
        setActive((a) => (samePos(a, hits[hits.length - 1]) ? a : hits[hits.length - 1]))
      }
    }
    window.addEventListener('mouseup', up)
    window.addEventListener('mousemove', move)
    return () => {
      window.removeEventListener('mouseup', up)
      window.removeEventListener('mousemove', move)
    }
  }, [marqueeStore])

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
    marqueeStore.set({ x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY })
  }

  /** Cliquer-glisser démarré sur une ligne non sélectionnable (ligne de rôle) : rectangle libre. */
  const startFree = (e: MouseEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    focus()
    const base = e.ctrlKey || e.metaKey ? new Set(selected) : new Set<string>()
    setSelected(base)
    free.current = { x0: e.clientX, y0: e.clientY, base }
    dragging.current = true
    marqueeStore.set({ x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY })
  }

  const cellEnter = (p: Pos) => {
    if (!dragging.current || !anchor || free.current) return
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
    if (!e.shiftKey) marqueeStore.set({ x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY })
  }

  /** Ctrl+A : étend la sélection à toutes les colonnes des lignes déjà touchées (ou de la cellule active). */
  const selectWholeRows = (): boolean => {
    const touched = new Set<string>()
    for (const k of selected) {
      const row = k.slice(0, k.lastIndexOf('|'))
      if (rows.includes(row)) touched.add(row)
    }
    if (active && rows.includes(active.row)) touched.add(active.row)
    if (touched.size === 0 || cols.length === 0) return false
    const n = new Set<string>()
    for (const row of touched) for (const col of cols) n.add(key({ row, col }))
    setSelected(n)
    const first = rows.find((r) => touched.has(r))!
    setAnchor({ row: first, col: cols[0] })
    if (!active || !touched.has(active.row)) setActive({ row: first, col: cols[0] })
    focus()
    return true
  }

  /** Clic sur une période d'en-tête (mois, semaine, sprint, phase) : toutes les lignes sur ces colonnes. */
  const selectCols = (list: string[], e: MouseEvent) => {
    const shown = list.filter((c) => cols.includes(c))
    if (shown.length === 0 || rows.length === 0) return
    focus()
    const n = e.ctrlKey || e.metaKey ? new Set(selected) : new Set<string>()
    for (const row of rows) for (const col of shown) n.add(key({ row, col }))
    setSelected(n)
    setAnchor({ row: rows[0], col: shown[0] })
    setActive({ row: rows[0], col: shown[0] })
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
    /** Bords extérieurs du bloc sélectionné autour d'une cellule : classes « sel-t sel-b sel-l sel-r ». */
    edges: (row: string, col: string) => {
      if (!selected.has(`${row}|${col}`)) return ''
      const r = rows.indexOf(row)
      const c = cols.indexOf(col)
      const has = (rr: number, cc: number) => rr >= 0 && cc >= 0 && rr < rows.length && cc < cols.length && selected.has(`${rows[rr]}|${cols[cc]}`)
      return `${has(r - 1, c) ? '' : ' sel-t'}${has(r + 1, c) ? '' : ' sel-b'}${has(r, c - 1) ? '' : ' sel-l'}${has(r, c + 1) ? '' : ' sel-r'}`
    },
    /** Rectangle du cliquer-glisser : à lire avec useMarquee (hors du rendu de la grille). */
    marqueeStore,
    isActive: (row: string, col: string) => active?.row === row && active.col === col,
    cellDown,
    cellEnter,
    selectRow,
    selectCol,
    selectRange,
    selectWholeRows,
    selectCols,
    startFree,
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
  /** Semaine type possible sur ces dates (par défaut : oui). */
  repeatable?: (dates: IsoDate[]) => boolean
  /**
   * Contrôle d'une modification sur ces dates (sélection entière, cellules
   * vides comprises) : message de refus, ou null.
   */
  guard?: (dates: IsoDate[]) => string | null
  valueOf: (row: string, col: string) => number
  parentOf: (row: string) => string | undefined
  /** Identifiant à écrire pour une ligne modifiable (personne, ressource), sinon null. */
  targetOf: (row: string) => string | null
  labelOf: (target: string) => string
  /** `clear` : effacement par Suppr (le calendrier du plan retire aussi les congés des cellules). */
  paste: (cells: { target: string; date: IsoDate; days: number }[], dryRun: boolean, opts?: { clear?: boolean }) => Promise<PasteOutcome<S>>
  /** Congés saisis à la main (« C ») : absent si le calendrier n'en a pas. */
  absence?: (cells: { target: string; date: IsoDate }[], days: number) => Promise<PasteOutcome<S>>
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
  /** Lance une écriture ; garde l'instantané pour Ctrl + Z. */
  const run = async (p: () => Promise<PasteOutcome<S>>) => {
    try {
      const r = await a.track(p())
      if (r.changed > 0) setUndo((u) => [...u.slice(-19), r.snapshot])
      report(r)
    } catch (e) {
      showToast(friendlyError(e), 'error')
    }
  }

  const apply = async (writes: CellValue[], nothing = 'Rien à coller sur ces lignes (non modifiables).', opts?: { clear?: boolean }) => {
    const cells = writes
      .map((w) => ({ target: a.targetOf(a.rows[w.row]), date: w.date, days: w.value }))
      .filter((c): c is { target: string; date: IsoDate; days: number } => c.target !== null)
    if (cells.length === 0) {
      showToast(nothing, 'error')
      return
    }
    const refused = a.guard?.(cells.map((c) => c.date))
    if (refused) return showToast(refused, 'error')
    await run(() => a.paste(cells, false, opts))
  }

  /** « C » (1 j) ou « 0,5C » sur les cellules sélectionnées ; 0 retire le congé. */
  const markAbsence = async (days: number) => {
    const absence = a.absence
    if (!absence) return
    if (!a.canPaste) return showToast('La saisie se fait à l’échelle Jour, sur un calendrier modifiable.', 'error')
    const cells = sel
      .cells()
      .map((c) => ({ target: a.targetOf(c.row), date: c.col }))
      .filter((c): c is { target: string; date: IsoDate } => c.target !== null)
    if (cells.length === 0) return showToast('Pas de congé sur ces lignes (non modifiables).', 'error')
    await run(() => absence(cells, days))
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

  /** Retour arrière : − 0,25 j par cellule sélectionnée ; Suppr : remise à 0. */
  const erase = async (mode: 'step' | 'clear') => {
    if (!a.canPaste) return showToast('La saisie se fait à l’échelle Jour, sur un calendrier modifiable.', 'error')
    const cells = sel
      .cells()
      .filter((c) => a.rows.includes(c.row) && a.targetOf(c.row) !== null)
      .map((c) => ({ row: a.rows.indexOf(c.row), date: c.col, value: a.valueOf(c.row, c.col) }))
    const refused = a.guard?.(cells.map((c) => c.date))
    if (refused) return showToast(refused, 'error')
    // Suppr remet tout à 0 (congés compris) : même les cellules déjà vides passent, pour leurs congés.
    const writes =
      mode === 'clear' && a.absence ? cells.map((c) => ({ row: c.row, date: c.date, value: 0 })) : eraseWrites(cells, mode)
    if (cells.length > 0 && writes.length === 0) return
    await apply(writes, 'Rien à effacer sur ces lignes (non modifiables).', { clear: mode === 'clear' })
  }

  const undoLast = async () => {
    const last = undo[undo.length - 1]
    if (last === undefined) return showToast('Rien à annuler.')
    try {
      await a.track(a.restore(last))
      setUndo((u) => u.slice(0, -1))
      showToast('Dernière modification annulée.')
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
    } else if (mod && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      sel.selectWholeRows()
    } else if (sel.navKey(e)) {
      e.preventDefault()
    } else if (sel.active && !mod && (e.key === 'Backspace' || e.key === 'Delete')) {
      e.preventDefault()
      void erase(e.key === 'Delete' ? 'clear' : 'step')
    } else if (sel.active && (e.key === 'Enter' || e.key === 'F2')) {
      e.preventDefault()
      a.edit(sel.active.row, sel.active.col)
    } else if (sel.active && !mod && /^[0-9,.]$/.test(e.key)) {
      e.preventDefault()
      a.edit(sel.active.row, sel.active.col, e.key)
    } else if (sel.active && !mod && a.absence && (e.key === 'c' || e.key === 'C')) {
      e.preventDefault()
      void markAbsence(1)
    }
  }

  const stats = selectionStats(sel.cells(), a.valueOf, a.parentOf)

  // Semaine type : la sélection couvre des semaines entières sur des lignes modifiables.
  const gridCells = sel
    .cells()
    .filter((c) => a.rows.includes(c.row))
    .map((c) => ({ row: a.rows.indexOf(c.row), date: c.col }))
  const canRepeat =
    a.canPaste &&
    gridCells.length > 0 &&
    coversWholeWeeks(gridCells) &&
    sel.cells().some((c) => a.targetOf(c.row) !== null) &&
    (a.repeatable?.(gridCells.map((c) => c.date)) ?? true)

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

  return { onKeyDown, copy, paste, undoLast, undoCount: undo.length, stats, canRepeat, previewRepeat, repeat, markAbsence }
}

export type GridClipboard = ReturnType<typeof useGridClipboard>
