/**
 * Sélection, copier-coller et semaine type dans les calendriers (SPEC §4.6).
 * Calculs purs : les écrans fournissent les cellules (indice de ligne × date)
 * et reçoivent la liste des cellules à écrire.
 */
import { addDays, diffDays, isWeekend, mondayOf, type IsoDate } from './dates'

export type GridCell = { row: number; date: IsoDate }
export type CellValue = GridCell & { value: number }

/** Bloc copié : lignes relatives à la première ligne, dates d'origine. */
export type Block = {
  rowCount: number
  /** Lundi de la première semaine du bloc. */
  monday: IsoDate
  /** Nombre de semaines couvertes (pour la répétition). */
  weeks: number
  entries: { dr: number; date: IsoDate; value: number }[]
}

export function makeBlock(cells: CellValue[]): Block | null {
  if (cells.length === 0) return null
  const minRow = Math.min(...cells.map((c) => c.row))
  const maxRow = Math.max(...cells.map((c) => c.row))
  const dates = cells.map((c) => c.date).sort()
  const monday = mondayOf(dates[0])
  const weeks = Math.floor(diffDays(monday, mondayOf(dates[dates.length - 1])) / 7) + 1
  return {
    rowCount: maxRow - minRow + 1,
    monday,
    weeks,
    entries: cells.map((c) => ({ dr: c.row - minRow, date: c.date, value: c.value })),
  }
}

export type Dest = { rowFrom: number; rowTo: number; dateFrom: IsoDate; dateTo: IsoDate }

/**
 * Cellules à écrire pour un collage à partir de la cellule active, aligné sur
 * les jours de la semaine (un lundi se colle sur un lundi). Si une destination
 * plus grande que le bloc est sélectionnée, le bloc est répété pour la remplir
 * (lignes et semaines). `rowCount` borne les lignes existantes.
 */
export function planPaste(block: Block, active: GridCell, rowCount: number, dest?: Dest): CellValue[] {
  const firstWeek = mondayOf(active.date)
  const out = new Map<string, CellValue>()
  const put = (row: number, date: IsoDate, value: number) => {
    if (row < 0 || row >= rowCount || isWeekend(date)) return
    out.set(`${row}|${date}`, { row, date, value })
  }
  const big = dest && (dest.rowTo - dest.rowFrom + 1 > block.rowCount || weeksBetween(dest.dateFrom, dest.dateTo) > block.weeks)
  if (!dest || !big) {
    const shift = diffDays(block.monday, firstWeek)
    for (const e of block.entries) put(active.row + e.dr, addDays(e.date, shift), e.value)
    return [...out.values()]
  }
  // Répétition : lignes cycliques depuis la première ligne de la destination, semaines par pas du bloc.
  const startWeek = mondayOf(dest.dateFrom)
  for (let w = 0; addDays(startWeek, w * 7) <= dest.dateTo; w += block.weeks) {
    const shift = diffDays(block.monday, addDays(startWeek, w * 7))
    for (let row = dest.rowFrom; row <= dest.rowTo; row++) {
      const dr = (row - dest.rowFrom) % block.rowCount
      for (const e of block.entries) {
        if (e.dr !== dr) continue
        const d = addDays(e.date, shift)
        if (d >= dest.dateFrom && d <= dest.dateTo) put(row, d, e.value)
      }
    }
  }
  return [...out.values()]
}

const weeksBetween = (a: IsoDate, b: IsoDate) => Math.floor(diffDays(mondayOf(a), mondayOf(b)) / 7) + 1

/** La sélection couvre-t-elle des semaines entières (lundi → vendredi) sur chacune de ses lignes ? */
export function coversWholeWeeks(cells: GridCell[]): boolean {
  if (cells.length === 0) return false
  const byRow = new Map<number, Set<IsoDate>>()
  for (const c of cells) byRow.set(c.row, (byRow.get(c.row) ?? new Set()).add(c.date))
  const dates = cells.map((c) => c.date).sort()
  const first = mondayOf(dates[0])
  const last = mondayOf(dates[dates.length - 1])
  for (const set of byRow.values()) {
    for (let w = first; w <= last; w = addDays(w, 7)) {
      for (let i = 0; i < 5; i++) if (!set.has(addDays(w, i))) return false
    }
  }
  return true
}

/** Semaine type : répète le bloc semaine après semaine jusqu'à une date (incluse). */
export function planRepeat(block: Block, firstRow: number, until: IsoDate): CellValue[] {
  const out: CellValue[] = []
  for (let k = 1; ; k++) {
    const shift = k * block.weeks * 7
    if (addDays(block.monday, shift) > until) break
    for (const e of block.entries) {
      const d = addDays(e.date, shift)
      if (d <= until) out.push({ row: firstRow + e.dr, date: d, value: e.value })
    }
  }
  return out
}

/**
 * Somme d'une sélection : une ligne de total n'est pas recomptée, sur une
 * colonne, quand une de ses lignes de détail y est aussi sélectionnée.
 */
export function selectionStats(
  cells: { row: string; col: string }[],
  valueOf: (row: string, col: string) => number,
  parentOf: (row: string) => string | undefined,
): { sum: number; count: number; mean: number } {
  const selected = new Set(cells.map((c) => `${c.row}|${c.col}`))
  const hasChildIn = new Set<string>()
  for (const c of cells) {
    const p = parentOf(c.row)
    if (p) hasChildIn.add(`${p}|${c.col}`)
  }
  let sum = 0
  let summed = 0
  for (const k of selected) {
    if (hasChildIn.has(k)) continue
    const i = k.lastIndexOf('|')
    sum += valueOf(k.slice(0, i), k.slice(i + 1))
    summed++
  }
  return { sum, count: selected.size, mean: summed ? sum / summed : 0 }
}

/**
 * Résumé des jours non placés : « 3 j non placés : 14/07 férié, congé de Hugo
 * du 10/08 au 14/08 ». Les jours consécutifs d'un même motif sont regroupés.
 */
export function describeUnplaced(missing: { date: IsoDate; q: number; why: string; who: string }[]): string {
  if (missing.length === 0) return ''
  const total = missing.reduce((s, m) => s + m.q, 0)
  const fmt = (d: IsoDate) => `${d.slice(8)}/${d.slice(5, 7)}`
  const groups: { why: string; who: string; from: IsoDate; to: IsoDate }[] = []
  const sorted = [...missing].sort((a, b) => a.why.localeCompare(b.why) || a.who.localeCompare(b.who) || a.date.localeCompare(b.date))
  for (const m of sorted) {
    const g = groups[groups.length - 1]
    // Consécutif : jour ouvré suivant (le week-end ne coupe pas une période).
    let next = g ? addDays(g.to, 1) : ''
    while (next && isWeekend(next)) next = addDays(next, 1)
    if (g && g.why === m.why && g.who === m.who && next === m.date) g.to = m.date
    else groups.push({ why: m.why, who: m.who, from: m.date, to: m.date })
  }
  const parts = groups.map((g) => {
    const when = g.from === g.to ? fmt(g.from) : `du ${fmt(g.from)} au ${fmt(g.to)}`
    return g.why === 'férié' ? `${when} férié` : `${g.why}${g.who ? ` de ${g.who}` : ''} ${g.from === g.to ? `le ${when}` : when}`
  })
  const n = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(total)
  return `${n} j non placé${total > 1 ? 's' : ''} : ${parts.slice(0, 6).join(', ')}${parts.length > 6 ? '…' : ''}`
}

/**
 * Effacement au clavier : Retour arrière retire un quart de journée à chaque
 * cellule (1 → 0,75 → … → 0), Suppr la met à 0. Les cellules déjà vides sont ignorées.
 */
export function eraseWrites(cells: CellValue[], mode: 'step' | 'clear'): CellValue[] {
  return cells
    .filter((c) => c.value > 0.001)
    .map((c) => ({ ...c, value: mode === 'clear' ? 0 : Math.max(0, Math.round(c.value * 4 - 1) / 4) }))
}
