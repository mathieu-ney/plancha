/** Outils communs aux calendriers (voir calendar.tsx). */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { addDays, addWeeks, fmtShort, isoDow, isoWeek, mondayOf, todayIso, type IsoDate } from '../domain/dates'

/** Regroupement des lignes d'un calendrier (Plan de charge, Staffing). */
export type Grouping = 'role' | 'prestation'
const GROUPING_KEY = 'plancha.calendar.grouping'

/** Regroupement choisi, commun aux deux calendriers et conservé d'une visite à l'autre. */
export function useGrouping(): [Grouping, (g: Grouping) => void] {
  const [g, setG] = useState<Grouping>(() => (localStorage.getItem(GROUPING_KEY) === 'prestation' ? 'prestation' : 'role'))
  const set = useCallback((v: Grouping) => {
    localStorage.setItem(GROUPING_KEY, v)
    setG(v)
  }, [])
  return [g, set]
}

/**
 * Clé de ligne d'un calendrier : `${type}:${id}`, suivie de `@${prestationId}`
 * quand la ligne est limitée à une prestation (regroupement par prestation).
 */
export function parseRowKey(row: string): { kind: string; id: string; scope: string | null } {
  const [head, scope] = row.split('@')
  return { kind: head.slice(0, 1), id: head.slice(2), scope: scope ?? null }
}

/** Nombre de semaines affichées avant la première mesure de la largeur disponible. */
export const WEEKS = 7
export { fmtNum } from '../domain/format'

/** Numéro de semaine ISO 8601. */
export const weekNumber = isoWeek

/**
 * Fenêtre affichée : des semaines entières de jours ouvrés (lun → ven) à partir
 * d'un lundi. Leur nombre s'ajuste à la largeur du calendrier (useFitWeeks) :
 * pas de défilement horizontal, on avance par fenêtre.
 */
export function useCalendarWindow(project: { start_date: IsoDate; end_date: IsoDate }, focus?: IsoDate) {
  const today = todayIso()
  const [start, setStart] = useState<IsoDate>(() =>
    mondayOf(focus ?? (today >= project.start_date && today <= project.end_date ? today : project.start_date)),
  )
  const [weeks, setWeeks] = useState(WEEKS)
  const days = useMemo(() => {
    const out: IsoDate[] = []
    for (let d = start; out.length < weeks * 5; d = addDays(d, 1)) if (isoDow(d) <= 5) out.push(d)
    return out
  }, [start, weeks])
  return { start, setStart, days, today, weeks, setWeeks }
}

/**
 * Ajuste le nombre de semaines à la largeur du conteneur du calendrier : mesure
 * le pas d'une colonne jour et la largeur fixe (colonne des noms, etc.) dans le
 * tableau rendu, puis garde autant de semaines entières que la place le permet.
 * Sans en-tête au jour (échelles Sprint, Mois, Phases), ne change rien.
 *
 * Mesuré au montage, quand `layoutKey` change (échelle, lignes affichées, nombre
 * de jours) et quand le conteneur ou le tableau change de taille, mais pas à
 * chaque rendu : la lecture des positions forcerait une mise en page à chaque clic.
 */
export function useFitWeeks(wrapRef: RefObject<HTMLElement | null>, setWeeks: (n: number) => void, layoutKey: string) {
  const fit = useCallback(() => {
    const wrap = wrapRef.current
    const table = wrap?.querySelector('table')
    const dayCells = wrap?.querySelectorAll<HTMLElement>('thead tr.h-day th:not(.sticky):not(.nav-end)')
    if (!wrap || !table || !dayCells || dayCells.length < 2) return
    const pitch = dayCells[1].offsetLeft - dayCells[0].offsetLeft
    if (pitch <= 0) return
    const fixed = table.offsetWidth - dayCells.length * pitch
    const style = getComputedStyle(wrap)
    const available = wrap.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    setWeeks(Math.max(1, Math.floor((available - fixed) / (5 * pitch))))
  }, [wrapRef, setWeeks])

  // Changement d'échelle, de lignes… : sans effet si le nombre ne change pas.
  useLayoutEffect(fit, [fit, layoutKey])

  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    const ro = new ResizeObserver(() => fit())
    ro.observe(wrap)
    // Largeur du tableau (colonne des noms qui s'élargit, etc.).
    const table = wrap.querySelector('table')
    if (table) ro.observe(table)
    return () => ro.disconnect()
  }, [wrapRef, fit, layoutKey])
}

export function dayClass(d: IsoDate, holidays: Set<IsoDate>, today: IsoDate): string {
  return [holidays.has(d) ? 'holiday' : '', d === today ? 'today' : '', d < today ? 'past' : '', isoDow(d) === 1 ? 'week-start' : '']
    .filter(Boolean)
    .join(' ')
}

/** Ce que les cases d'une colonne jour affichent de leur date, calculé une fois par fenêtre. */
export type DayInfo = { cls: string; monday: IsoDate; short: string }

/**
 * Infos des jours de la fenêtre (classe de la colonne, lundi, date courte) :
 * calculées une fois quand la fenêtre change, et non pour chaque case à chaque rendu.
 * Les fonctions renvoyées retombent sur le calcul direct pour une date hors fenêtre.
 */
export function useDayInfo(days: IsoDate[], holidays: Set<IsoDate>, today: IsoDate) {
  return useMemo(() => {
    const info = new Map<IsoDate, DayInfo>(
      days.map((d) => [d, { cls: dayClass(d, holidays, today), monday: mondayOf(d), short: fmtShort(d) }]),
    )
    return {
      /** La date fait partie de la fenêtre affichée. */
      has: (d: IsoDate) => info.has(d),
      dayClass: (d: IsoDate) => info.get(d)?.cls ?? dayClass(d, holidays, today),
      mondayOf: (d: IsoDate) => info.get(d)?.monday ?? mondayOf(d),
      fmtShort: (d: IsoDate) => info.get(d)?.short ?? fmtShort(d),
    }
  }, [days, holidays, today])
}

export type DayInfoFns = ReturnType<typeof useDayInfo>

/**
 * Fonctions stables (même identité d'un rendu à l'autre) qui appellent toujours la
 * dernière version reçue : à passer aux lignes mémorisées sans les redessiner.
 * À n'appeler que dans des gestionnaires d'événements, pas pendant le rendu.
 */
export function useStableEvents<T extends object>(fns: T): T {
  const latest = useRef(fns)
  useLayoutEffect(() => {
    latest.current = fns
  })
  const [stable] = useState(() => {
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(fns))
      out[k] = (...args: unknown[]) => (latest.current as Record<string, (...a: unknown[]) => unknown>)[k](...args)
    return out as T
  })
  return stable
}

/**
 * Infobulles des cases (attribut `title`), calculées au survol par `titleOf`
 * (clé de ligne, clé de colonne) plutôt qu'à chaque rendu pour chaque case.
 */
export function useCellTitles(wrapRef: RefObject<HTMLElement | null>, titleOf: (row: string, col: string) => string | undefined) {
  const latest = useRef(titleOf)
  useLayoutEffect(() => {
    latest.current = titleOf
  })
  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    const over = (e: Event) => {
      const td = (e.target as Element | null)?.closest?.<HTMLElement>('td[data-row][data-col]')
      if (!td || !wrap.contains(td)) return
      const t = latest.current(td.dataset.row!, td.dataset.col!)
      if (t) td.setAttribute('title', t)
      else td.removeAttribute('title')
    }
    wrap.addEventListener('mouseover', over)
    return () => wrap.removeEventListener('mouseover', over)
  }, [wrapRef])
}

/** Date par défaut de « Répéter jusqu'au » : fin de la phase en cours, sinon 4 semaines plus tard. */
export function defaultRepeatUntil(from: IsoDate, phases: { start_date: IsoDate; end_date: IsoDate }[]): IsoDate {
  return phases.find((p) => p.start_date <= from && from <= p.end_date)?.end_date ?? addDays(from, 28)
}

/**
 * Flèches gauche / droite du clavier : semaine précédente / suivante, quand
 * `enabled` (aucune cellule sélectionnée, aucun champ en saisie). `enabled` peut
 * être une fonction, lue au moment de la touche (sélection hors du rendu).
 */
export function useWeekArrowKeys(start: IsoDate, setStart: (d: IsoDate) => void, enabled: boolean | (() => boolean) = true) {
  const latest = useRef({ start, setStart, enabled })
  latest.current = { start, setStart, enabled }
  const on = enabled !== false
  useEffect(() => {
    if (!on) return
    const onKey = (e: KeyboardEvent) => {
      const en = latest.current.enabled
      if (typeof en === 'function' ? !en() : !en) return
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return
      if (document.querySelector('.modal-backdrop')) return
      e.preventDefault()
      // Appuis rapprochés (touche maintenue) : chacun compte, même avant le rendu suivant.
      const next = addWeeks(latest.current.start, e.key === 'ArrowLeft' ? -1 : 1)
      latest.current.start = next
      latest.current.setStart(next)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [on])
}
