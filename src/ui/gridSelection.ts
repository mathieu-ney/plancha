/**
 * Sélection dans un calendrier (SPEC §4.6) : cliquer-glisser, Maj + clic ou
 * Maj + flèches pour étendre, Ctrl + clic pour ajouter ou retirer une cellule,
 * clic sur un en-tête de ligne ou de colonne, Échap pour vider.
 * Les cellules sont repérées par (clé de ligne, clé de colonne).
 */
import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type RefObject } from 'react'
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

/** Cellule en saisie : sa position et le texte de départ (frappe d'un chiffre). */
export type Editing = { row: string; col: string; init: string | undefined }

/**
 * État de la sélection d'un calendrier, hors de React : cellules sélectionnées,
 * ancre, cellule active, cellule en saisie. Chaque ligne du calendrier s'y abonne
 * (useRowSelection) et ne se redessine que si sa part de sélection change ; le
 * calendrier lui-même ne se redessine pas quand la sélection bouge.
 */
export class SelectionStore {
  rows: string[] = []
  cols: string[] = []
  private rowPos = new Map<string, number>()
  private colPos = new Map<string, number>()
  private shape = ''
  selected = new Set<string>()
  anchor: Pos | null = null
  active: Pos | null = null
  editing: Editing | null = null
  /** Numéro de version : change à chaque modification (abonnements). */
  version = 0
  private byRow: Map<string, string[]> | null = null
  private listeners = new Set<() => void>()
  readonly marquee = new MarqueeStore()

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }
  getVersion = (): number => this.version

  /** Lignes et colonnes affichées ; renvoie true si elles ont changé. */
  setShape(rows: string[], cols: string[]): boolean {
    this.rows = rows
    this.cols = cols
    const shape = `${rows.join()}#${cols.join()}`
    if (shape === this.shape) return false
    this.shape = shape
    this.rowPos = new Map(rows.map((r, i) => [r, i]))
    this.colPos = new Map(cols.map((c, i) => [c, i]))
    return true
  }

  set(patch: Partial<Pick<SelectionStore, 'selected' | 'anchor' | 'active' | 'editing'>>): void {
    let changed = false
    if (patch.selected !== undefined && patch.selected !== this.selected) {
      this.selected = patch.selected
      this.byRow = null
      changed = true
    }
    if (patch.anchor !== undefined && !samePos(patch.anchor, this.anchor)) {
      this.anchor = patch.anchor
      changed = true
    }
    if (patch.active !== undefined && !samePos(patch.active, this.active)) {
      this.active = patch.active
      changed = true
    }
    if (patch.editing !== undefined && patch.editing !== this.editing) {
      this.editing = patch.editing
      changed = true
    }
    if (!changed) return
    this.version++
    this.listeners.forEach((l) => l())
  }

  shown(p: Pos): boolean {
    return this.rowPos.has(p.row) && this.colPos.has(p.col)
  }

  isSelected(row: string, col: string): boolean {
    return this.selected.has(`${row}|${col}`)
  }

  /** Bords extérieurs du bloc sélectionné autour d'une cellule : classes « sel-t sel-b sel-l sel-r ». */
  edges(row: string, col: string): string {
    if (!this.selected.has(`${row}|${col}`)) return ''
    const r = this.rowPos.get(row) ?? -1
    const c = this.colPos.get(col) ?? -1
    const { rows, cols, selected } = this
    const has = (rr: number, cc: number) =>
      rr >= 0 && cc >= 0 && rr < rows.length && cc < cols.length && selected.has(`${rows[rr]}|${cols[cc]}`)
    return `${has(r - 1, c) ? '' : ' sel-t'}${has(r + 1, c) ? '' : ' sel-b'}${has(r, c - 1) ? '' : ' sel-l'}${has(r, c + 1) ? '' : ' sel-r'}`
  }

  isActive(row: string, col: string): boolean {
    return this.active?.row === row && this.active.col === col
  }

  /** Classes de sélection d'une cellule (même texte que l'ancien rendu). */
  cellClasses(row: string, col: string): string {
    return `${this.isSelected(row, col) ? ' sel' + this.edges(row, col) : ''}${this.isActive(row, col) ? ' active-cell' : ''}`
  }

  /**
   * Part d'une ligne dans la sélection, sous forme de texte (comparé par valeur :
   * la ligne ne se redessine que s'il change) : classes des cellules concernées,
   * cellule en saisie.
   */
  rowSnapshot = (row: string): string => {
    if (!this.byRow) {
      this.byRow = new Map()
      for (const k of this.selected) {
        const i = k.lastIndexOf('|')
        const r = k.slice(0, i)
        const list = this.byRow.get(r)
        if (list) list.push(k.slice(i + 1))
        else this.byRow.set(r, [k.slice(i + 1)])
      }
    }
    const cols = [...(this.byRow.get(row) ?? [])]
    if (this.active?.row === row && !cols.includes(this.active.col)) cols.push(this.active.col)
    let s = ''
    for (const col of cols) if (this.colPos.has(col)) s += `${col}\u0001${this.cellClasses(row, col)}\u0002`
    const e = this.editing
    if (e && e.row === row) s += `\u0003${e.col}\u0003${e.init === undefined ? '' : '=' + e.init}`
    return s
  }

  /** Cellules sélectionnées parmi celles affichées. */
  cells(): Pos[] {
    return [...this.selected]
      .map((k) => {
        const i = k.lastIndexOf('|')
        return { row: k.slice(0, i), col: k.slice(i + 1) }
      })
      .filter((p) => this.shown(p))
  }
}

/** Part d'une ligne dans la sélection, lue par la ligne elle-même. */
export type RowSelection = {
  /** Classes de sélection d'une cellule de la ligne (« » si aucune). */
  cls: (col: string) => string
  /** Colonne en saisie dans cette ligne, sinon null. */
  editing: string | null
  /** Texte de départ de la saisie (frappe d'un chiffre), sinon undefined. */
  editInit: string | undefined
}

const NO_SELECTION: RowSelection = { cls: () => '', editing: null, editInit: undefined }

/** Abonne une ligne à sa part de sélection : elle ne se redessine que si celle-ci change. */
export function useRowSelection(sel: GridSelection, row: string): RowSelection {
  const store = sel.store
  const snap = useSyncExternalStore(store.subscribe, () => store.rowSnapshot(row))
  return useMemo(() => {
    if (snap === '') return NO_SELECTION
    const [cells, editCol, init] = snap.split('\u0003')
    const byCol = new Map<string, string>()
    for (const part of cells.split('\u0002')) {
      if (!part) continue
      const [col, cls] = part.split('\u0001')
      byCol.set(col, cls)
    }
    return {
      cls: (col: string) => byCol.get(col) ?? '',
      editing: editCol || null,
      editInit: init ? init.slice(1) : undefined,
    }
  }, [snap])
}

/** Se redessine à chaque changement de sélection (barre de sélection). */
export function useSelectionVersion(sel: GridSelection): number {
  return useSyncExternalStore(sel.store.subscribe, sel.store.getVersion)
}

const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((k) => b.has(k))
const samePos = (a: Pos | null, b: Pos | null) => a === b || (!!a && !!b && a.row === b.row && a.col === b.col)

/**
 * Sélection d'un calendrier. L'objet renvoyé est stable (mêmes fonctions d'un rendu
 * à l'autre) et lit l'état au moment de l'appel : un changement de sélection ne
 * redessine pas le calendrier, seulement les lignes concernées (useRowSelection).
 */
export function useGridSelection(rows: string[], cols: string[]) {
  const [store] = useState(() => new SelectionStore())
  // Fenêtre déplacée ou lignes changées : la sélection ne vaut plus (vidée juste après le rendu).
  const reshaped = store.setShape(rows, cols)
  const [sel] = useState(() => makeSelection(store))
  useLayoutEffect(() => {
    if (reshaped && (store.selected.size > 0 || store.anchor || store.active)) store.set({ selected: new Set(), anchor: null, active: null })
  })

  useEffect(() => {
    const up = () => {
      sel.dragging.current = false
      sel.free.current = null
      store.marquee.set(null)
    }
    const move = (e: globalThis.MouseEvent) => {
      if (!sel.dragging.current) return
      store.marquee.set((m) => (m ? { ...m, x1: e.clientX, y1: e.clientY } : m))
      const f = sel.free.current
      if (!f || !sel.wrapRef.current) return
      // Cellules recouvertes par le rectangle (repérées par data-row / data-col).
      const l = Math.min(f.x0, e.clientX)
      const r = Math.max(f.x0, e.clientX)
      const t = Math.min(f.y0, e.clientY)
      const b = Math.max(f.y0, e.clientY)
      const hits: Pos[] = []
      for (const el of sel.wrapRef.current.querySelectorAll<HTMLElement>('[data-row][data-col]')) {
        const box = el.getBoundingClientRect()
        if (box.right > l && box.left < r && box.bottom > t && box.top < b) hits.push({ row: el.dataset.row!, col: el.dataset.col! })
      }
      const n = new Set(f.base)
      for (const p of hits) n.add(key(p))
      // Rien de changé (la souris reste sur les mêmes cellules) : pas de nouveau rendu.
      store.set({
        selected: sameSet(store.selected, n) ? store.selected : n,
        ...(hits.length ? { anchor: hits[0], active: hits[hits.length - 1] } : {}),
      })
    }
    window.addEventListener('mouseup', up)
    window.addEventListener('mousemove', move)
    return () => {
      window.removeEventListener('mouseup', up)
      window.removeEventListener('mousemove', move)
    }
  }, [store, sel])

  return sel
}

function makeSelection(store: SelectionStore) {
  const wrapRef: RefObject<HTMLDivElement | null> = { current: null }
  const dragging: { current: boolean } = { current: false }
  /** Rectangle démarré hors d'une cellule sélectionnable (ligne de rôle) : la sélection suit sa géométrie. */
  const free: { current: { x0: number; y0: number; base: Set<string> } | null } = { current: null }

  const rect = (a: Pos, b: Pos): Set<string> => {
    const { rows, cols } = store
    const r1 = rows.indexOf(a.row)
    const r2 = rows.indexOf(b.row)
    const c1 = cols.indexOf(a.col)
    const c2 = cols.indexOf(b.col)
    const out = new Set<string>()
    if (r1 < 0 || r2 < 0 || c1 < 0 || c2 < 0) return out
    for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++)
      for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) out.add(key({ row: rows[r], col: cols[c] }))
    return out
  }

  const focus = () => wrapRef.current?.focus({ preventScroll: true })
  const startMarquee = (e: MouseEvent) => store.marquee.set({ x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY })

  const cellDown = (p: Pos, e: MouseEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    focus()
    const { anchor, selected } = store
    if (e.shiftKey && anchor) {
      store.set({ selected: rect(anchor, p), active: p })
      return
    }
    if (e.ctrlKey || e.metaKey) {
      const n = new Set(selected)
      if (n.has(key(p))) n.delete(key(p))
      else n.add(key(p))
      store.set({ selected: n, anchor: p, active: p })
      return
    }
    store.set({ selected: new Set([key(p)]), anchor: p, active: p })
    dragging.current = true
    startMarquee(e)
  }

  /** Cliquer-glisser démarré sur une ligne non sélectionnable (ligne de rôle) : rectangle libre. */
  const startFree = (e: MouseEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    focus()
    const base = e.ctrlKey || e.metaKey ? new Set(store.selected) : new Set<string>()
    store.set({ selected: base })
    free.current = { x0: e.clientX, y0: e.clientY, base }
    dragging.current = true
    startMarquee(e)
  }

  const cellEnter = (p: Pos) => {
    if (!dragging.current || !store.anchor || free.current) return
    store.set({ selected: rect(store.anchor, p), active: p })
  }

  const selectRow = (row: string, e: MouseEvent) => {
    focus()
    const { cols, anchor } = store
    const cells = cols.map((col) => key({ row, col }))
    const n = e.ctrlKey || e.metaKey ? new Set(store.selected) : new Set<string>()
    if (e.shiftKey && anchor) for (const k of rect({ row: anchor.row, col: cols[0] }, { row, col: cols[cols.length - 1] })) n.add(k)
    else cells.forEach((k) => n.add(k))
    store.set({ selected: n, ...(e.shiftKey ? {} : { anchor: { row, col: cols[0] } }), active: { row, col: cols[0] } })
  }

  /** Sélectionne d'un coup une plage d'une ligne (case regroupant plusieurs colonnes, ex. une semaine). */
  const selectRange = (row: string, from: string, to: string, e: MouseEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    focus()
    const a = e.shiftKey && store.anchor ? store.anchor : { row, col: from }
    const r = rect(a, { row, col: to })
    const n = e.ctrlKey || e.metaKey ? new Set(store.selected) : new Set<string>()
    r.forEach((k) => n.add(k))
    store.set({ selected: n, ...(e.shiftKey ? {} : { anchor: a }), active: { row, col: to } })
    dragging.current = true
    if (!e.shiftKey) startMarquee(e)
  }

  /** Ctrl+A : étend la sélection à toutes les colonnes des lignes déjà touchées (ou de la cellule active). */
  const selectWholeRows = (): boolean => {
    const { rows, cols, active } = store
    const touched = new Set<string>()
    for (const k of store.selected) {
      const row = k.slice(0, k.lastIndexOf('|'))
      if (rows.includes(row)) touched.add(row)
    }
    if (active && rows.includes(active.row)) touched.add(active.row)
    if (touched.size === 0 || cols.length === 0) return false
    const n = new Set<string>()
    for (const row of touched) for (const col of cols) n.add(key({ row, col }))
    const first = rows.find((r) => touched.has(r))!
    store.set({
      selected: n,
      anchor: { row: first, col: cols[0] },
      ...(!active || !touched.has(active.row) ? { active: { row: first, col: cols[0] } } : {}),
    })
    focus()
    return true
  }

  /** Clic sur une période d'en-tête (mois, semaine, sprint, phase) : toutes les lignes sur ces colonnes. */
  const selectCols = (list: string[], e: MouseEvent) => {
    const { rows, cols } = store
    const shown = list.filter((c) => cols.includes(c))
    if (shown.length === 0 || rows.length === 0) return
    focus()
    const n = e.ctrlKey || e.metaKey ? new Set(store.selected) : new Set<string>()
    for (const row of rows) for (const col of shown) n.add(key({ row, col }))
    store.set({ selected: n, anchor: { row: rows[0], col: shown[0] }, active: { row: rows[0], col: shown[0] } })
  }

  const selectCol = (col: string, e: MouseEvent) => {
    focus()
    const { rows, anchor } = store
    const n = e.ctrlKey || e.metaKey ? new Set(store.selected) : new Set<string>()
    if (e.shiftKey && anchor) for (const k of rect({ row: rows[0], col: anchor.col }, { row: rows[rows.length - 1], col })) n.add(k)
    else rows.forEach((row) => n.add(key({ row, col })))
    store.set({ selected: n, ...(e.shiftKey ? {} : { anchor: { row: rows[0], col } }), active: { row: rows[0], col } })
  }

  const clear = () => store.set({ selected: new Set(), anchor: null, active: null })

  /** Flèches (Maj pour étendre) et Échap ; renvoie true si la touche est traitée. */
  const navKey = (e: KeyboardEvent): boolean => {
    if (e.key === 'Escape') {
      clear()
      return true
    }
    const moves: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }
    const m = moves[e.key]
    const { rows, cols, active, anchor } = store
    if (!m || !active) return false
    const r = Math.max(0, Math.min(rows.length - 1, rows.indexOf(active.row) + m[0]))
    const c = Math.max(0, Math.min(cols.length - 1, cols.indexOf(active.col) + m[1]))
    const p = { row: rows[r], col: cols[c] }
    if (e.shiftKey && anchor) store.set({ active: p, selected: rect(anchor, p) })
    else store.set({ active: p, selected: new Set([key(p)]), anchor: p })
    return true
  }

  return {
    store,
    wrapRef,
    dragging,
    free,
    /** Cellule active, si elle est affichée. */
    get active(): Pos | null {
      const a = store.active
      return a && store.shown(a) ? a : null
    },
    isSelected: (row: string, col: string) => store.isSelected(row, col),
    /** Bords extérieurs du bloc sélectionné autour d'une cellule : classes « sel-t sel-b sel-l sel-r ». */
    edges: (row: string, col: string) => store.edges(row, col),
    /** Rectangle du cliquer-glisser : à lire avec useMarquee (hors du rendu de la grille). */
    marqueeStore: store.marquee,
    isActive: (row: string, col: string) => store.isActive(row, col),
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
    // Seules les cellules affichées comptent (au changement d'échelle, l'ancienne sélection est vidée juste après).
    cells: () => store.cells(),
    /** Ouvre la saisie d'une cellule (`init` : texte de départ). */
    startEdit: (row: string, col: string, init?: string) => store.set({ editing: { row, col, init } }),
    /** Ferme la saisie en cours. */
    stopEdit: () => store.set({ editing: null }),
  }
}

export type GridSelection = ReturnType<typeof makeSelection>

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

  /** Somme et nombre de cellules de la sélection (lus au moment de l'appel : barre de sélection). */
  const stats = () => selectionStats(sel.cells(), a.valueOf, a.parentOf)

  // Semaine type : la sélection couvre des semaines entières sur des lignes modifiables.
  const gridCells = () =>
    sel
      .cells()
      .filter((c) => a.rows.includes(c.row))
      .map((c) => ({ row: a.rows.indexOf(c.row), date: c.col }))
  const canRepeat = () => {
    const cells = gridCells()
    return (
      a.canPaste &&
      cells.length > 0 &&
      coversWholeWeeks(cells) &&
      sel.cells().some((c) => a.targetOf(c.row) !== null) &&
      (a.repeatable?.(cells.map((c) => c.date)) ?? true)
    )
  }

  /** Cellules d'une répétition jusqu'à une date. */
  const repeatWrites = (until: IsoDate) => {
    const b = blockOfSelection()
    if (!b) return { writes: [] as CellValue[], weeks: 0 }
    const writes = planRepeat(b, Math.min(...gridCells().map((c) => c.row)), until)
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
