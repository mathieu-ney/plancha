/**
 * Banc de mesure des calendriers (plan de performance, docs/PERF.md).
 *
 * Chargé seulement en développement et dans le build « perf » (npm run perf), jamais
 * dans le build de production. Depuis la console du navigateur :
 *   await planchaPerf.run()   rejoue les scénarios sur le projet de démo volumineux
 *   planchaPerf.hud()         affiche ou masque la durée des vraies interactions
 *   planchaPerf.failNextWrite()  fait échouer le prochain enregistrement d'une saisie (essai du retour arrière)
 *
 * Les scénarios « saisie » modifient des cases du projet de démo volumineux puis leur
 * rendent leur valeur : ils ne tournent sur aucun autre projet.
 */
import { flushSync } from 'react-dom'
import { failNextPersist, LARGE_DEMO, listProjects } from '../data'
import { notifyChange } from '../data/events'
import { pendingQueries } from '../ui/hooks'

type View = 'staffing' | 'plan'
type Grouping = 'role' | 'prestation'
export type PerfRow = { écran: string; scénario: string; médiane: number; max: number; n: number }
export type PerfResult = { mode: string; viewport: string; date: string; cases: Record<string, number>; rows: PerfRow[] }

const SCREENS: [View, Grouping][] = [
  ['staffing', 'role'],
  ['staffing', 'prestation'],
  ['plan', 'role'],
  ['plan', 'prestation'],
]
const GROUPING_KEY = 'plancha.calendar.grouping'
const HUD_KEY = 'plancha.perf.hud'

// ───────────── Mesure ─────────────

const now = () => performance.now()
/** Laisse passer une tâche (canal de messages : pas ralenti dans un onglet en arrière-plan, contrairement aux minuteries). */
const tick = () =>
  new Promise<void>((resolve) => {
    const ch = new MessageChannel()
    ch.port1.onmessage = () => resolve()
    ch.port2.postMessage(null)
  })
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/**
 * Temps de traitement d'une interaction, de l'événement jusqu'à l'écran prêt à être
 * affiché : gestionnaires, rendu React, effets et mise en page. flushSync rend
 * synchrones aussi les mises à jour déclenchées hors des gestionnaires React (souris).
 */
function timed(action: () => void): number {
  const t0 = now()
  flushSync(action)
  void document.body.offsetHeight // style et mise en page, comme avant l'affichage
  return now() - t0
}

/** Attend que `cond` soit vraie ; renvoie le temps écoulé depuis `t0`. */
async function until(cond: () => boolean, t0: number, timeout = 30_000): Promise<number> {
  while (!cond()) {
    if (now() - t0 > timeout) throw new Error('délai dépassé')
    await tick()
  }
  return now() - t0
}

/** Écran stable : plus aucun chargement ni enregistrement en cours (useQuery, store du projet), rendus qui suivent compris. */
async function settled(t0: number): Promise<number> {
  await tick()
  await until(() => pendingQueries() === 0, t0)
  await tick()
  await tick()
  return now() - t0
}

// ───────────── Page ─────────────

const wrap = () => document.querySelector<HTMLElement>('.cal-wrap')
const cells = () => [...(wrap()?.querySelectorAll<HTMLTableCellElement>('tbody td[data-row][data-col]') ?? [])]
const cellAt = (row: string, col: string) =>
  wrap()?.querySelector<HTMLTableCellElement>(`td[data-row="${CSS.escape(row)}"][data-col="${CSS.escape(col)}"]`) ?? null
const button = (group: string, label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>(`[aria-label="${group}"] button`)].find((b) => b.textContent?.trim() === label)

function mouse(type: string, el: Element, init: MouseEventInit = {}) {
  const r = el.getBoundingClientRect()
  el.dispatchEvent(
    new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, ...init }),
  )
}
const key = (target: EventTarget, k: string) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
const mouseUp = () => window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
const input = () => wrap()?.querySelector<HTMLInputElement>('input.cell-input') ?? null

/** Vide la sélection et ferme la saisie éventuelle. */
async function reset() {
  const i = input()
  if (i) flushSync(() => key(i, 'Escape'))
  const w = wrap()
  if (w) flushSync(() => key(w, 'Escape'))
  await tick()
}

/** Cases modifiables, hors congé et hors réalisé (dates à venir). */
function editableCells(): HTMLTableCellElement[] {
  const today = new Date().toISOString().slice(0, 10)
  return cells().filter(
    (td) => td.classList.contains('editable') && !td.classList.contains('absent') && !td.classList.contains('past') && td.dataset.col! > today,
  )
}

/** Lignes du calendrier (cases sélectionnables), dans l'ordre d'affichage. */
function grid(): HTMLTableCellElement[][] {
  const rows = new Map<string, HTMLTableCellElement[]>()
  for (const td of cells()) rows.set(td.dataset.row!, [...(rows.get(td.dataset.row!) ?? []), td])
  return [...rows.values()]
}

async function open(projectId: string, view: View, grouping: Grouping): Promise<number> {
  // Le regroupement est relu au montage du calendrier : on démonte l'écran en passant par l'accueil.
  localStorage.setItem(GROUPING_KEY, grouping)
  location.hash = '#/'
  await sleep(50)
  await settled(now())
  const t0 = now()
  location.hash = `#/p/${projectId}/${view}`
  if (view === 'plan') {
    await until(() => !!button('Vue', 'Calendrier'), t0)
    flushSync(() => button('Vue', 'Calendrier')!.click())
  }
  await until(() => cells().length > 0, t0)
  return settled(t0)
}

/** Répète une mesure synchrone ; la première, qui chauffe le code, n'est pas gardée. */
async function repeat(n: number, fn: (i: number) => number | null): Promise<number[]> {
  const out: number[] = []
  for (let i = 0; i <= n; i++) {
    const ms = fn(i)
    if (i > 0 && ms !== null) out.push(ms)
    await tick()
    await sleep(20)
  }
  return out
}

// ───────────── Scénarios ─────────────

/** Semaine suivante / précédente (flèches du clavier), en nombre pair pour revenir au départ. */
function weekNav(n: number) {
  return repeat(n % 2 ? n : n + 1, (i) => timed(() => key(document, i % 2 ? 'ArrowLeft' : 'ArrowRight')))
}

/** Clic sur une case modifiable : sélection (appui), puis ouverture de la saisie (clic). */
async function clickCell(n: number) {
  const pool = editableCells()
  if (pool.length === 0) return []
  return repeat(n, (i) => {
    const td = pool[(i * 7) % pool.length]
    const { row, col } = td.dataset
    const select = timed(() => {
      mouse('mousedown', td)
      mouseUp()
    })
    const target = cellAt(row!, col!)
    if (!target) return null
    const openInput = timed(() => mouse('click', target))
    const i2 = input()
    if (i2) flushSync(() => key(i2, 'Escape'))
    return select + openInput
  })
}

/** Flèche du clavier dans la grille : la case active se déplace. */
async function arrowInGrid(n: number) {
  const td = editableCells()[0] ?? cells()[0]
  if (!td) return []
  flushSync(() => {
    mouse('mousedown', td)
    mouseUp()
  })
  const out = await repeat(n % 2 ? n : n + 1, (i) => timed(() => key(wrap()!, i % 2 ? 'ArrowLeft' : 'ArrowRight')))
  await reset()
  return out
}

/** Cliquer-glisser : chaque pas (case suivante + mouvement de la souris), sur 4 cases à droite puis 4 vers le bas. */
async function drag(n: number) {
  const g = grid()
  const r0 = g.findIndex((row, i) => row.length >= 8 && i + 4 < g.length && g[i + 4].length >= 8)
  if (r0 < 0) return []
  const path: HTMLTableCellElement[] = [0, 1, 2, 3, 4].map((c) => g[r0][1 + c])
  for (let r = 1; r <= 4; r++) path.push(g[r0 + r][5])
  const out: number[] = []
  for (let k = 0; k < Math.max(1, Math.ceil(n / 8)); k++) {
    flushSync(() => mouse('mousedown', path[0]))
    for (let s = 1; s < path.length; s++) {
      const prev = path[s - 1]
      const next = path[s]
      out.push(
        timed(() => {
          prev.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: next }))
          next.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: prev }))
          const r = next.getBoundingClientRect()
          window.dispatchEvent(new MouseEvent('mousemove', { clientX: r.left + 2, clientY: r.top + 2 }))
        }),
      )
      await tick()
    }
    mouseUp()
    await reset()
  }
  return out
}

/**
 * Saisie d'une valeur puis Entrée : temps jusqu'à la nouvelle valeur affichée, et jusqu'à
 * l'écran stable. La valeur affichée peut différer de la valeur tapée (plafond d'une
 * journée, autres prestations) : on attend que la case change, ou à défaut que
 * l'écriture et le rechargement qui la suit soient terminés.
 */
async function editCell(row: string, col: string, value: string): Promise<{ visible: number; stable: number }> {
  const td = cellAt(row, col)
  if (!td) throw new Error('case introuvable')
  const before = td.textContent?.trim()
  flushSync(() => {
    mouse('mousedown', td)
    mouseUp()
  })
  flushSync(() => mouse('click', cellAt(row, col)!))
  const field = input()
  if (!field) throw new Error('saisie non ouverte')
  field.focus()
  field.value = value
  const t0 = now()
  flushSync(() => key(field, 'Enter'))
  // Fenêtre sans le focus système : blur() ne déclenche pas toujours la sortie du champ.
  if (field.isConnected && !field.dataset.done) flushSync(() => field.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
  let reloading = false
  const visible = await until(() => {
    if (pendingQueries() > 0) reloading = true
    const text = cellAt(row, col)?.textContent?.trim()
    return (text !== undefined && text !== before) || (reloading && pendingQueries() === 0)
  }, t0)
  const stable = await settled(t0)
  await reset()
  return { visible, stable }
}

/**
 * Alterne une case chargée entre 0,25 j et sa valeur de départ (qu'elle retrouve à la fin).
 * Baisser la charge ne peut pas dépasser 1 j ce jour-là : la saisie n'est jamais refusée.
 */
async function edits(n: number) {
  const td = editableCells().find((c) => /^(1|0,5|0,75)$/.test(c.textContent?.trim() ?? ''))
  if (!td) return { visible: [], stable: [] }
  const { row, col } = td.dataset as { row: string; col: string }
  const before = td.textContent!.trim()
  const other = '0,25'
  const visible: number[] = []
  const stable: number[] = []
  for (let i = 0; i < Math.max(1, Math.ceil(n / 2)); i++) {
    for (const v of [other, before]) {
      const r = await editCell(row, col, v)
      visible.push(r.visible)
      stable.push(r.stable)
    }
  }
  return { visible, stable }
}

/** Rechargement qui suit toute écriture (notification « données modifiées »), sans rien modifier. */
async function reload(n: number) {
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    const t0 = now()
    notifyChange()
    out.push(await settled(t0))
  }
  return out
}

/** Changement d'échelle du Staffing : Jour → Mois, puis Mois → Jour. */
async function scales(n: number) {
  const toMonth: number[] = []
  const toDay: number[] = []
  for (let i = 0; i <= n; i++) {
    const a = timed(() => button('Échelle', 'Mois')!.click())
    await tick()
    const b = timed(() => button('Échelle', 'Jour')!.click())
    await tick()
    if (i > 0) {
      toMonth.push(a)
      toDay.push(b)
    }
  }
  return { toMonth, toDay }
}

// ───────────── Campagne ─────────────

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}
const round = (ms: number) => (ms < 10 ? Math.round(ms * 10) / 10 : Math.round(ms))

/**
 * Rejoue tous les scénarios sur les quatre calendriers du projet de démo volumineux.
 * `repeat` : nombre de mesures par scénario (médiane et maximum).
 */
export async function run({ repeat: n = 5 }: { repeat?: number } = {}): Promise<PerfResult> {
  const project = (await listProjects()).find((p) => p.name === LARGE_DEMO)
  if (!project) throw new Error(`Projet « ${LARGE_DEMO} » introuvable : rechargez les données de démo.`)
  const savedGrouping = localStorage.getItem(GROUPING_KEY)
  const savedHash = location.hash
  const rows: PerfRow[] = []
  const cases: Record<string, number> = {}
  const add = (écran: string, scénario: string, ms: number[]) => {
    if (ms.length) rows.push({ écran, scénario, médiane: round(median(ms)), max: round(Math.max(...ms)), n: ms.length })
  }
  const step = async (écran: string, scénario: string, fn: () => Promise<number[]>) => {
    try {
      add(écran, scénario, await fn())
    } catch (e) {
      console.warn(`[perf] ${écran} · ${scénario} : ${e instanceof Error ? e.message : String(e)}`)
      await reset()
    }
  }
  try {
    for (const [view, grouping] of SCREENS) {
      const écran = `${view === 'staffing' ? 'Staffing' : 'Plan de charge'} · par ${grouping === 'role' ? 'rôle' : 'prestation'}`
      console.info(`[perf] ${écran}…`)
      const openings: number[] = []
      for (let i = 0; i < Math.min(n, 3); i++) openings.push(await open(project.id, view, grouping))
      add(écran, 'Ouvrir le calendrier', openings)
      cases[écran] = cells().length
      await step(écran, 'Semaine suivante / précédente', () => weekNav(n))
      await step(écran, 'Clic sur une case (sélection + saisie ouverte)', () => clickCell(n))
      await step(écran, 'Flèche dans la grille', () => arrowInGrid(n))
      await step(écran, 'Cliquer-glisser (par pas)', () => drag(n))
      if (view === 'staffing' && grouping === 'role') {
        const s = await scales(n).catch(() => ({ toMonth: [], toDay: [] }))
        add(écran, 'Échelle Jour → Mois', s.toMonth)
        add(écran, 'Échelle Mois → Jour', s.toDay)
      }
      try {
        const e = await edits(n)
        add(écran, 'Saisie + Entrée : valeur affichée', e.visible)
        add(écran, 'Saisie + Entrée : écran stable', e.stable)
      } catch (e) {
        console.warn(`[perf] ${écran} · saisie : ${e instanceof Error ? e.message : String(e)}`)
        await reset()
      }
      await step(écran, 'Rechargement après une écriture', () => reload(n))
    }
  } finally {
    if (savedGrouping === null) localStorage.removeItem(GROUPING_KEY)
    else localStorage.setItem(GROUPING_KEY, savedGrouping)
    location.hash = savedHash
  }
  console.table(rows)
  return { mode: import.meta.env.MODE, viewport: `${innerWidth}×${innerHeight}`, date: new Date().toISOString(), cases, rows }
}

// ───────────── Badge des interactions réelles ─────────────

let observer: PerformanceObserver | null = null

/**
 * Badge en bas à gauche : durée des vraies interactions (clic, frappe) jusqu'à
 * l'affichage, d'après le navigateur (Event Timing ; seules celles de 16 ms ou plus
 * sont signalées), et la pire depuis la remise à zéro (clic sur le badge).
 * Le choix est conservé d'une visite à l'autre.
 */
export function hud(on = observer === null): void {
  document.getElementById('perf-hud')?.remove()
  observer?.disconnect()
  observer = null
  localStorage.setItem(HUD_KEY, on ? '1' : '0')
  if (!on) return
  const el = document.createElement('div')
  el.id = 'perf-hud'
  el.title = 'Durée des interactions jusqu’à l’affichage (16 ms ou plus) · cliquer pour remettre à zéro'
  Object.assign(el.style, {
    position: 'fixed',
    left: '8px',
    bottom: '8px',
    zIndex: '9999',
    font: '12px/1.4 ui-monospace, monospace',
    background: 'rgba(17, 24, 39, 0.85)',
    color: '#fff',
    padding: '4px 8px',
    borderRadius: '6px',
    cursor: 'pointer',
  })
  let worst = 0
  const show = (last = 'aucune interaction lente') => (el.textContent = `${last} · pire ${Math.round(worst)} ms`)
  el.onclick = () => {
    worst = 0
    show()
  }
  show()
  document.body.append(el)
  observer = new PerformanceObserver((list) => {
    for (const e of list.getEntries() as PerformanceEventTiming[]) {
      if (!e.interactionId) continue
      worst = Math.max(worst, e.duration)
      show(`${e.name} ${Math.round(e.duration)} ms`)
    }
  })
  observer.observe({ type: 'event', durationThreshold: 16 } as PerformanceObserverInit)
}

declare global {
  interface Window {
    planchaPerf?: { run: typeof run; hud: typeof hud; failNextWrite: typeof failNextPersist }
  }
}

window.planchaPerf = { run, hud, failNextWrite: failNextPersist }
if (localStorage.getItem(HUD_KEY) === '1') hud(true)
if (import.meta.env.MODE === 'perf') console.info('[perf] Banc de mesure prêt : await planchaPerf.run() · planchaPerf.hud()')
