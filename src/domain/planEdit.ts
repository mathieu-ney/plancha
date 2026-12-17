/**
 * Retouches du plan de charge détaillé (SPEC §4.2, §4.6, 1.5), en code pur :
 * saisie d'une case, création d'une ressource générique, collage, congés
 * saisis « C » et leur annulation. Chaque commande s'applique à la version
 * chargée en mémoire (PlanEditState) et renvoie les changements à écrire ; la
 * couche src/data charge l'état, appelle la commande et écrit (docs/PERF-LOTS.md,
 * lot C). La répartition automatique reste dans allocation.ts.
 */
import { isWeekend, type IsoDate } from './dates'
import { fmtQ } from './format'
import { imputeEdit } from './imputation'

export type GenericResource = {
  id: string
  role_id: string
  rank: number
  label: string
}

export type PlannedLoad = { prestation_id: string; generic_resource_id: string; date: IsoDate; days: number }

/** Absence d'une ressource générique un jour donné (SPEC 1.5) : calculée, ou saisie « C » (manual). */
export type PlannedAbsence = { generic_resource_id: string; date: IsoDate; days: number; manual: boolean }

/** État de répartition d'un couple phase × rôle. */
export type AllocationRow = { phase_id: string; role_id: string; status: string; strategy: string | null }

/** Version du plan telle que les retouches en ont besoin. */
export type PlanEditState = {
  /** Fériés du projet. */
  holidays: Set<IsoDate>
  phases: { id: string; s: IsoDate; e: IsoDate }[]
  /** Prestations du projet, dans l'ordre (ordre de la phase, puis libellé). */
  prestations: { id: string; phase_id: string; label: string }[]
  roles: { id: string; label: string }[]
  resources: GenericResource[]
  lines: { prestation_id: string; role_id: string; days: number }[]
  /** Charge planifiée : au moins celle des cases touchées par la commande. */
  loads: PlannedLoad[]
  /** Charge planifiée de toute la version, par prestation × rôle (jours). */
  totals: { prestation_id: string; role_id: string; days: number }[]
  /** Absences : au moins celles des cases touchées par la commande. */
  absences: PlannedAbsence[]
  /** États de répartition de tous les couples de la version. */
  allocations: AllocationRow[]
}

type CellKey = { resourceId: string; date: IsoDate }

/** Ce qu'une commande change dans la version. */
export type PlanChanges = {
  /** Ressources génériques créées (avant toute charge). */
  resources: GenericResource[]
  /** Cases réécrites : leur charge est remplacée par `loads`. */
  cells: CellKey[]
  loads: PlannedLoad[]
  /** Absences réécrites : celles de `absenceCells` sont remplacées par `absences`. */
  absenceCells: CellKey[]
  absences: PlannedAbsence[]
  /** États de répartition à écrire (insérés ou mis à jour). */
  allocations: AllocationRow[]
  /** États de répartition à supprimer. */
  removedAllocations: { phase_id: string; role_id: string }[]
}

export type PlannedSnapshot = {
  keys: CellKey[]
  rows: PlannedLoad[]
  /** Absences des cellules avant l'opération. */
  absences: PlannedAbsence[]
  /**
   * Couples phase × rôle dont l'opération a changé l'état (avant → après) : l'annulation
   * remet l'état d'avant (« retouché à la main » disparaît) si personne ne l'a changé depuis.
   */
  statuses: { phase_id: string; role_id: string; before: string | null; strategy: string | null; after: string }[]
}

export type PasteResult = {
  message: string
  /** Cellules dont la valeur change. */
  changed: number
  /** Jours non placés (férié, congé, semaine validée). */
  missing: { date: IsoDate; q: number; why: string; who: string }[]
  /** Écart de total par ligne (clé de ligne → jours). */
  gaps: Map<string, number>
  snapshot: PlannedSnapshot
}

const ck = (resourceId: string, date: IsoDate) => `${resourceId}|${date}`

const checkQuarter = (days: number, what: string) => {
  if (days < 0 || days > 1 || days * 4 !== Math.trunc(days * 4)) throw new Error(`${what} au pas de 0,25 j, 1 j au plus.`)
}

/** Vérifie un congé saisi (« C », « 0,5C ») : au pas de 0,25 j, 1 j au plus. */
export const checkPlannedLeaveDays = (days: number) => checkQuarter(days, 'Congé')

/** Version en mémoire : les retouches s'y appliquent, `changes()` dit quoi écrire. */
export class PlanEditModel {
  private cells = new Map<string, Map<string, number>>() // ressource|date → prestation → jours
  private absences = new Map<string, { days: number; manual: boolean }>()
  private totals = new Map<string, number>() // prestation|rôle → jours
  private allocs = new Map<string, AllocationRow>() // phase|rôle
  private lineDays = new Map<string, number>() // prestation|rôle → jours
  private resources = new Map<string, GenericResource>()
  private prestations = new Map<string, { id: string; phase_id: string; label: string }>()
  private touchedCells = new Set<string>()
  private touchedAbsences = new Set<string>()
  private touchedAllocs = new Set<string>()
  private removedAllocs = new Set<string>()
  private created: GenericResource[] = []
  private readonly state: PlanEditState

  constructor(state: PlanEditState) {
    this.state = state
    for (const l of state.loads) {
      const k = ck(l.generic_resource_id, l.date)
      const m = this.cells.get(k) ?? new Map<string, number>()
      m.set(l.prestation_id, (m.get(l.prestation_id) ?? 0) + l.days)
      this.cells.set(k, m)
    }
    for (const a of state.absences) this.absences.set(ck(a.generic_resource_id, a.date), { days: a.days, manual: a.manual })
    for (const t of state.totals) this.totals.set(`${t.prestation_id}|${t.role_id}`, t.days)
    for (const a of state.allocations) this.allocs.set(`${a.phase_id}|${a.role_id}`, { ...a })
    for (const l of state.lines) this.lineDays.set(`${l.prestation_id}|${l.role_id}`, l.days)
    for (const r of state.resources) this.resources.set(r.id, r)
    for (const p of state.prestations) this.prestations.set(p.id, p)
  }

  get holidays(): Set<IsoDate> {
    return this.state.holidays
  }

  resourceLabel(id: string): string {
    return this.resources.get(id)?.label ?? ''
  }

  prestationLabel(id: string): string | undefined {
    return this.prestations.get(id)?.label
  }

  absenceOn(resourceId: string, date: IsoDate): number {
    return this.absences.get(ck(resourceId, date))?.days ?? 0
  }

  absence(resourceId: string, date: IsoDate): { days: number; manual: boolean } | undefined {
    return this.absences.get(ck(resourceId, date))
  }

  /** Charge d'une case par prestation (jours). */
  parts(resourceId: string, date: IsoDate): Map<string, number> {
    return new Map(this.cells.get(ck(resourceId, date)) ?? [])
  }

  /** Lignes d'une case, pour l'instantané d'annulation. */
  cellRows(resourceId: string, date: IsoDate): PlannedLoad[] {
    return [...(this.cells.get(ck(resourceId, date)) ?? [])].map(([prestation_id, days]) => ({
      prestation_id,
      generic_resource_id: resourceId,
      date,
      days,
    }))
  }

  allocationList(): AllocationRow[] {
    return [...this.allocs.values()].map((a) => ({ ...a }))
  }

  private setPart(resourceId: string, date: IsoDate, prestationId: string, days: number) {
    const k = ck(resourceId, date)
    const cell = this.cells.get(k) ?? new Map<string, number>()
    const role = this.resources.get(resourceId)?.role_id
    const before = cell.get(prestationId) ?? 0
    if (days > 0) cell.set(prestationId, days)
    else cell.delete(prestationId)
    this.cells.set(k, cell)
    if (role) {
      const tk = `${prestationId}|${role}`
      this.totals.set(tk, (this.totals.get(tk) ?? 0) + days - before)
    }
    this.touchedCells.add(k)
  }

  /** Remplace toute la charge d'une case (annulation). */
  replaceCell(resourceId: string, date: IsoDate, rows: PlannedLoad[]) {
    for (const p of this.parts(resourceId, date).keys()) this.setPart(resourceId, date, p, 0)
    for (const r of rows) {
      const cur = this.cells.get(ck(resourceId, date))?.get(r.prestation_id) ?? 0
      this.setPart(resourceId, date, r.prestation_id, cur + r.days)
    }
    this.touchedCells.add(ck(resourceId, date))
  }

  /** Pose (days > 0) ou retire (0) une absence. */
  setAbsence(resourceId: string, date: IsoDate, days: number, manual: boolean) {
    const k = ck(resourceId, date)
    if (days > 0) this.absences.set(k, { days, manual })
    else this.absences.delete(k)
    this.touchedAbsences.add(k)
  }

  private setStatus(phaseId: string, roleId: string, status: string, strategy?: string | null) {
    const k = `${phaseId}|${roleId}`
    const cur = this.allocs.get(k)
    // Comme en base : la stratégie n'est remplacée que si elle est donnée.
    this.allocs.set(k, { phase_id: phaseId, role_id: roleId, status, strategy: strategy === undefined ? (cur?.strategy ?? null) : strategy })
    this.touchedAllocs.add(k)
    this.removedAllocs.delete(k)
  }

  private removeStatus(phaseId: string, roleId: string) {
    const k = `${phaseId}|${roleId}`
    this.allocs.delete(k)
    this.touchedAllocs.delete(k)
    this.removedAllocs.add(k)
  }

  /** Annulation : remet l'état d'un couple s'il n'a pas changé depuis l'opération annulée. */
  restoreStatus(x: PlannedSnapshot['statuses'][number]) {
    const cur = this.allocs.get(`${x.phase_id}|${x.role_id}`)
    if (cur?.status !== x.after) return
    if (x.before === null) this.removeStatus(x.phase_id, x.role_id)
    else this.setStatus(x.phase_id, x.role_id, x.before, x.strategy)
  }

  /** Crée une ressource générique du rôle, au rang suivant. */
  addResource(id: string, roleId: string): GenericResource {
    const role = this.state.roles.find((r) => r.id === roleId)
    if (!role) throw new Error('Rôle introuvable.')
    const rank = [...this.resources.values()].filter((g) => g.role_id === roleId).reduce((m, g) => Math.max(m, g.rank), 0) + 1
    const res = { id, role_id: roleId, rank, label: `${role.label} ${rank}` }
    this.resources.set(id, res)
    this.created.push(res)
    return res
  }

  /**
   * Fixe la charge d'une ressource générique un jour donné. Sans filtre, la
   * variation est imputée selon SPEC §4.2 ; avec un filtre, seule la part de
   * cette prestation change. Le couple phase × rôle passe « retouché ».
   * Renvoie l'imputation (« +0,25 → Lot 2 »).
   */
  setCell(resourceId: string, date: IsoDate, days: number, prestationFilter: string | null): string {
    checkQuarter(days, 'Charge')
    if (isWeekend(date) || this.holidays.has(date)) throw new Error('Jour non ouvré : aucune charge possible.')
    const absent = this.absenceOn(resourceId, date)
    if (days > 1 - absent + 1e-9) {
      throw new Error(absent >= 1 ? 'Jour de congé : aucune charge possible.' : `Congé de ${fmtQ(absent * 4)} j ce jour-là : ${fmtQ((1 - absent) * 4)} j de charge au plus.`)
    }
    const roleId = this.resources.get(resourceId)?.role_id
    if (!roleId) throw new Error('Ressource introuvable.')
    const parts = new Map([...this.parts(resourceId, date)].map(([p, d]) => [p, Math.round(d * 4)]))
    let phaseId: string
    let moves: Map<string, number>

    if (prestationFilter) {
      const presta = this.prestations.get(prestationFilter)
      if (!presta) throw new Error('Prestation introuvable.')
      phaseId = presta.phase_id
      const others = [...parts].filter(([id]) => id !== prestationFilter).reduce((s, [, q]) => s + q, 0)
      if (others + days * 4 > 4) throw new Error('Plus de 1 j ce jour-là pour cette ressource.')
      moves = new Map([[prestationFilter, days * 4 - (parts.get(prestationFilter) ?? 0)]])
      parts.set(prestationFilter, days * 4)
    } else {
      const phase = this.state.phases.find((p) => p.s <= date && date <= p.e)
      if (!phase) throw new Error('Ce jour n’appartient à aucune phase.')
      phaseId = phase.id
      const lines = this.state.prestations.filter((p) => p.phase_id === phaseId && this.lineDays.has(`${p.id}|${roleId}`))
      if (lines.length === 0) throw new Error('Aucune ligne de charge pour ce rôle dans cette phase.')
      const r = imputeEdit({
        order: lines.map((l) => l.id),
        deficit: new Map(
          lines.map((l) => [l.id, Math.round((this.lineDays.get(`${l.id}|${roleId}`)! - (this.totals.get(`${l.id}|${roleId}`) ?? 0)) * 4)]),
        ),
        parts,
        delta: days * 4 - [...parts.values()].reduce((a, b) => a + b, 0),
      })
      moves = r.moves
      for (const id of new Set([...parts.keys(), ...r.parts.keys()])) parts.set(id, r.parts.get(id) ?? 0)
    }

    for (const [id, q] of parts) {
      if (!moves.get(id)) continue
      this.setPart(resourceId, date, id, q > 0 ? q / 4 : 0)
    }
    this.setStatus(phaseId, roleId, 'manual')
    return [...moves]
      .filter(([, q]) => q !== 0)
      .map(([id, q]) => `${q > 0 ? '+' : '−'}${fmtQ(q)} → ${this.prestationLabel(id) ?? '?'}`)
      .join(', ')
  }

  changes(): PlanChanges {
    const keyOf = (k: string): CellKey => {
      const i = k.indexOf('|')
      return { resourceId: k.slice(0, i), date: k.slice(i + 1) }
    }
    const cells = [...this.touchedCells].map(keyOf)
    const absenceCells = [...this.touchedAbsences].map(keyOf)
    return {
      resources: [...this.created],
      cells,
      loads: cells.flatMap((c) => this.cellRows(c.resourceId, c.date)),
      absenceCells,
      absences: absenceCells.flatMap((c) => {
        const a = this.absence(c.resourceId, c.date)
        return a ? [{ generic_resource_id: c.resourceId, date: c.date, days: a.days, manual: a.manual }] : []
      }),
      allocations: [...this.touchedAllocs].map((k) => ({ ...this.allocs.get(k)! })),
      removedAllocations: [...this.removedAllocs].map((k) => {
        const [phase_id, role_id] = k.split('|')
        return { phase_id, role_id }
      }),
    }
  }
}

/** Couples dont l'état a changé pendant l'opération (pour le remettre à l'annulation). */
function changedStatuses(before: AllocationRow[], after: AllocationRow[]): PlannedSnapshot['statuses'] {
  const prev = new Map(before.map((x) => [`${x.phase_id}|${x.role_id}`, x]))
  const out: PlannedSnapshot['statuses'] = []
  for (const x of after) {
    const b = prev.get(`${x.phase_id}|${x.role_id}`)
    if (b?.status !== x.status)
      out.push({ phase_id: x.phase_id, role_id: x.role_id, before: b?.status ?? null, strategy: b?.strategy ?? null, after: x.status })
  }
  return out
}

/** Charge et absences d'origine des cellules, pour l'annulation. */
function cellsBefore(m: PlanEditModel, keys: CellKey[]) {
  const seen = new Set<string>()
  const rows: PlannedLoad[] = []
  const absences: PlannedAbsence[] = []
  for (const k of keys) {
    const id = ck(k.resourceId, k.date)
    if (seen.has(id)) continue
    seen.add(id)
    rows.push(...m.cellRows(k.resourceId, k.date))
    const a = m.absence(k.resourceId, k.date)
    if (a) absences.push({ generic_resource_id: k.resourceId, date: k.date, days: a.days, manual: a.manual })
  }
  return { rows, absences }
}

// ───────────── Commandes ─────────────

/** Saisie d'une case du calendrier du plan. Message : l'imputation. */
export function setPlannedCell(
  state: PlanEditState,
  cmd: { resourceId: string; date: IsoDate; days: number; prestationFilter: string | null },
): { message: string; changes: PlanChanges } {
  const m = new PlanEditModel(state)
  const message = m.setCell(cmd.resourceId, cmd.date, cmd.days, cmd.prestationFilter)
  return { message, changes: m.changes() }
}

/**
 * Crée à la main une ressource générique du rôle (rang suivant), puis y saisit une
 * première charge : la ressource n'existe qu'avec de la charge. `id` : identifiant
 * de la nouvelle ressource, fourni par l'appelant.
 */
export function addGenericResourceWithCell(
  state: PlanEditState,
  cmd: { id: string; roleId: string; date: IsoDate; days: number; prestationFilter: string | null },
): { id: string; label: string; message: string; changes: PlanChanges } {
  if (cmd.days <= 0) throw new Error('Saisissez une charge pour créer la ressource.')
  const m = new PlanEditModel(state)
  const res = m.addResource(cmd.id, cmd.roleId)
  const message = m.setCell(res.id, cmd.date, cmd.days, cmd.prestationFilter)
  return { id: res.id, label: res.label, message, changes: m.changes() }
}

/**
 * Colle des valeurs dans le calendrier du plan : chaque jour modifié est une
 * retouche à la main, imputée comme une saisie (SPEC §4.2). Les fériés ne
 * reçoivent rien (non reportés) ; un jour de congé reçoit au plus 1 − congé.
 * `clearAbsences` (Suppr) retire aussi les congés des cellules.
 */
export function pastePlannedCells(
  state: PlanEditState,
  cmd: { cells: { resourceId: string; date: IsoDate; days: number }[]; prestationFilter: string | null; clearAbsences?: boolean },
): PasteResult & { changes: PlanChanges } {
  const { cells, prestationFilter } = cmd
  const m = new PlanEditModel(state)
  const keys = cells.map((c) => ({ resourceId: c.resourceId, date: c.date }))
  const { rows, absences } = cellsBefore(m, keys)
  const statusesBefore = m.allocationList()
  const absent = new Map(absences.map((a) => [ck(a.generic_resource_id, a.date), a.days]))
  const current = (r: string, d: IsoDate) =>
    rows.filter((x) => x.generic_resource_id === r && x.date === d && (!prestationFilter || x.prestation_id === prestationFilter)).reduce((a, x) => a + x.days, 0)
  let changed = 0
  const missing: PasteResult['missing'] = []
  const gaps = new Map<string, number>()
  for (const c of cells) {
    if (m.holidays.has(c.date)) {
      if (c.days > 0) missing.push({ date: c.date, q: c.days, why: 'férié', who: m.resourceLabel(c.resourceId) })
      continue
    }
    let off = absent.get(ck(c.resourceId, c.date)) ?? 0
    let touched = false
    if (cmd.clearAbsences && off > 0) {
      m.setAbsence(c.resourceId, c.date, 0, false)
      off = 0
      touched = true
    }
    const before = current(c.resourceId, c.date)
    const others = rows
      .filter((x) => x.generic_resource_id === c.resourceId && x.date === c.date && prestationFilter && x.prestation_id !== prestationFilter)
      .reduce((a, x) => a + x.days, 0)
    const room = Math.max(0, 1 - off - others)
    const value = Math.min(c.days, room)
    if (value < c.days) missing.push({ date: c.date, q: c.days - value, why: 'congé', who: m.resourceLabel(c.resourceId) })
    if (Math.abs(before - value) >= 0.001) {
      m.setCell(c.resourceId, c.date, value, prestationFilter)
      touched = true
      gaps.set(c.resourceId, (gaps.get(c.resourceId) ?? 0) + value - before)
    }
    if (touched) changed++
  }
  const total = [...gaps.values()].reduce((a, b) => a + b, 0)
  const statuses = changed ? changedStatuses(statusesBefore, m.allocationList()) : []
  return {
    message: `${changed} cellule${changed > 1 ? 's' : ''} modifiée${changed > 1 ? 's' : ''} (${total >= 0 ? '+' : '−'}${fmtQ(Math.round(Math.abs(total) * 4))} j).`,
    changed,
    missing,
    gaps,
    snapshot: { keys, rows, absences, statuses },
    changes: m.changes(),
  }
}

/**
 * Congés saisis à la main dans le calendrier du plan (« C » = 1 j, « 0,5C »…), sur une
 * ou plusieurs cellules ; 0 retire le congé. Refusé sur un férié ou un week-end. Sur un
 * jour chargé, la charge au-delà de 1 − congé est retirée (retouche à la main) et le
 * message dit quoi replacer.
 */
export function setPlannedAbsences(
  state: PlanEditState,
  cmd: { cells: CellKey[]; days: number },
): PasteResult & { changes: PlanChanges } {
  const { cells, days } = cmd
  checkPlannedLeaveDays(days)
  const m = new PlanEditModel(state)
  const keys = cells.map((c) => ({ resourceId: c.resourceId, date: c.date }))
  const { rows, absences } = cellsBefore(m, keys)
  const statusesBefore = m.allocationList()
  const absent = new Map(absences.map((a) => [ck(a.generic_resource_id, a.date), a]))
  let changed = 0
  const missing: PasteResult['missing'] = []
  const gaps = new Map<string, number>()
  // Charge retirée, par prestation (en quarts de jour).
  const removed = new Map<string, number>()
  for (const c of cells) {
    if (isWeekend(c.date) || m.holidays.has(c.date)) {
      if (days > 0) missing.push({ date: c.date, q: days, why: 'férié', who: m.resourceLabel(c.resourceId) })
      continue
    }
    const prev = absent.get(ck(c.resourceId, c.date))
    if (Math.abs((prev?.days ?? 0) - days) < 0.001 && (days === 0 || prev?.manual)) continue
    m.setAbsence(c.resourceId, c.date, days, true)
    changed++
    const parts = rows.filter((x) => x.generic_resource_id === c.resourceId && x.date === c.date)
    const load = parts.reduce((a, x) => a + x.days, 0)
    if (load > 1 - days + 1e-9) {
      m.setCell(c.resourceId, c.date, 1 - days, null)
      gaps.set(c.resourceId, (gaps.get(c.resourceId) ?? 0) - (load - (1 - days)))
      const after = m.parts(c.resourceId, c.date)
      for (const p of parts) {
        const q = Math.round((p.days - (after.get(p.prestation_id) ?? 0)) * 4)
        if (q > 0) removed.set(p.prestation_id, (removed.get(p.prestation_id) ?? 0) + q)
      }
    }
  }
  const statuses = changed ? changedStatuses(statusesBefore, m.allocationList()) : []
  let message =
    days >= 1
      ? `${changed} jour${changed > 1 ? 's' : ''} de congé saisi${changed > 1 ? 's' : ''}.`
      : days > 0
        ? `Congé de ${fmtQ(days * 4)} j saisi sur ${changed} jour${changed > 1 ? 's' : ''}.`
        : `${changed} congé${changed > 1 ? 's' : ''} retiré${changed > 1 ? 's' : ''}.`
  if (removed.size) {
    message += ` ${[...removed].map(([id, q]) => `${fmtQ(q)} j de ${m.prestationLabel(id) ?? '?'}`).join(', ')} retiré${[...removed.values()].reduce((a, b) => a + b, 0) > 4 ? 's' : ''} : à replacer.`
  }
  return { message, changed, missing, gaps, snapshot: { keys, rows, absences, statuses }, changes: m.changes() }
}

/** Annule un collage ou une saisie de congés : remet les cellules telles qu'elles étaient. */
export function restorePlannedCells(state: PlanEditState, snap: PlannedSnapshot): PlanChanges {
  const m = new PlanEditModel(state)
  const rowsOf = new Map<string, PlannedLoad[]>()
  for (const r of snap.rows) {
    const k = ck(r.generic_resource_id, r.date)
    rowsOf.set(k, [...(rowsOf.get(k) ?? []), r])
  }
  const absOf = new Map((snap.absences ?? []).map((a) => [ck(a.generic_resource_id, a.date), a]))
  for (const k of snap.keys) {
    const id = ck(k.resourceId, k.date)
    m.replaceCell(k.resourceId, k.date, rowsOf.get(id) ?? [])
    const a = absOf.get(id)
    m.setAbsence(k.resourceId, k.date, a?.days ?? 0, a?.manual ?? false)
  }
  // États de répartition d'avant, sauf si le couple a changé d'état depuis.
  for (const x of snap.statuses) m.restoreStatus(x)
  return m.changes()
}
