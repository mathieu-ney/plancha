/**
 * Projet en mémoire et saisie immédiate (docs/PERF-LOTS.md, lot D ; README,
 * architecture des données retenue).
 *
 * Le projet ouvert est chargé une fois, par morceaux (« tranches ») : paramètres,
 * prestations, fériés, versions, staffing (réalisé, semaines, congés, charge
 * ailleurs compris), et pour chaque version affichée son contenu et son plan
 * détaillé. Les écrans des calendriers les lisent par useProjectData (src/ui/hooks.ts).
 *
 * Une saisie de case applique la commande pure de src/domain au store : la valeur
 * et le message d'imputation sont là tout de suite. L'enregistrement suit en
 * arrière-plan (persist, dans la file de writeQueue.ts) sans recharger les écrans.
 * S'il échoue, le store est rechargé depuis la base (retour à ce qui est
 * enregistré) et l'erreur est signalée (onPersistError).
 *
 * Les autres écritures (structure, répartition automatique, versions, démo)
 * restent « attendues » : elles écrivent puis notifient (events.ts), et le store
 * recharge alors ses tranches.
 */
import type { ActualChanges, ActualEditState, ActualPasteResult, ActualSnapshot, PersonDayLoad } from '../domain/actualEdit'
import * as actualCmd from '../domain/actualEdit'
import { addDays, fmtShort, mondayOf, todayIso, type IsoDate } from '../domain/dates'
import { holidaySet } from '../domain/holidays'
import type { PasteResult, PlanChanges, PlanEditState, PlannedSnapshot } from '../domain/planEdit'
import * as planCmd from '../domain/planEdit'
import type { VersionContent } from '../domain/planTable'
import type {
  LeaveSnapshot,
  StaffedChanges,
  StaffedLeaveResult,
  StaffedPasteResult,
  StaffedSnapshot,
  StaffingState,
  TimeOffChanges,
} from '../domain/staffingModel'
import * as staffingCmd from '../domain/staffingModel'
import type { PGlite } from '@electric-sql/pglite'
import { getDb } from '../db/client'
import { NeedPrestationError, writeActualWeeks } from './actuals'
import { getPlanCalendar, writePlanChanges, type AllocationState, type PlanCalendarData } from './allocation'
import { onDataChange } from './events'
import { getVersionContent, listPrestations, listVersions, type PlanVersion, type PrestationInfo } from './plan'
import { getProjectSettings } from './projects'
import { listHolidayOverrides } from './referential'
import { selectOne } from './sql'
import { getStaffing, writeStaffed, writeTimeOff, type StaffingData } from './staffing'
import type { HolidayOverride, ProjectSettings } from './types'
import { assertEditable, checkEditable } from './versionLock'
import { enqueue, queuedWrites, trackSync, whenIdle } from './writeQueue'

/** Tranches du projet en mémoire, par clé. */
export type ProjectData = {
  settings: ProjectSettings | undefined
  prestations: PrestationInfo[]
  overrides: HolidayOverride[]
  versions: PlanVersion[]
  staffing: StaffingData
  [content: `content:${string}`]: VersionContent
  [cal: `cal:${string}`]: PlanCalendarData
}
export type ProjectDataKey = keyof ProjectData & string

type Slice = {
  data: unknown
  loaded: boolean
  /** Écrans abonnés : une tranche sans abonné est oubliée au lieu d'être rechargée. */
  subscribers: number
  loading: Promise<void> | null
  /** Changée pendant son chargement : à recharger. */
  dirty: boolean
  error: string | null
}

/** Chargements de tranches en cours : le banc de mesure (src/dev/perf.ts) attend qu'il n'y en ait plus. */
let loadsInFlight = 0
export const pendingProjectLoads = () => loadsInFlight + queuedWrites()

// ───────────── Enregistrement ─────────────

/** Changements d'une commande, tels qu'il faut les écrire. */
export type Persisted =
  | { kind: 'staffing'; staffed: StaffedChanges; timeOff?: TimeOffChanges }
  | { kind: 'actual'; weeks: ActualChanges }
  | { kind: 'plan'; versionId: string; changes: PlanChanges }

/** Commande appliquée (nom et arguments) : à l'hébergement, le serveur la rejouera. */
export type Command = { name: string; args: unknown }

/** Échec simulé du prochain enregistrement (banc de mesure, essai du retour arrière). */
let fault: Error | null = null
export function failNextPersist(message = 'Échec simulé de l’enregistrement.'): void {
  fault = new Error(message)
}

/**
 * Enregistre en base une commande déjà appliquée en mémoire. Seul point de passage
 * des saisies vers la base : à l'hébergement, ce sera l'appel au serveur (Edge
 * Function ou fonction PostgreSQL qui rejoue `command` avec le code de src/domain).
 */
export async function persist(projectId: string, command: Command, ch: Persisted): Promise<void> {
  void command
  if (fault) {
    const e = fault
    fault = null
    throw e
  }
  const db = await getDb()
  await db.transaction(async (tx) => {
    if (ch.kind === 'staffing') {
      if (ch.timeOff) await writeTimeOff(tx, ch.timeOff)
      await writeStaffed(tx, projectId, ch.staffed)
    } else if (ch.kind === 'actual') {
      await writeActualWeeks(tx, projectId, ch.weeks)
    } else {
      await assertEditable(tx, ch.versionId)
      await writePlanChanges(tx, ch.versionId, ch.changes)
    }
  })
  // PGlite ne recopie pas une transaction dans IndexedDB à sa validation, mais à la requête
  // suivante : avant le lot D, le rechargement qui suivait chaque écriture s'en chargeait.
  // Et avec relaxedDurability (src/db/client.ts), db.syncToFs() lance la recopie sans l'attendre.
  // La recopie est donc lancée et suivie ici : « Enregistrement… » dure jusqu'à ce qu'elle soit
  // faite, sans retenir la file (les saisies suivantes s'enregistrent pendant ce temps).
  const synced = syncToDisk(db)
  trackSync(synced)
  synced.catch((e: unknown) => {
    for (const fn of errorListeners) fn(e)
  })
}

/**
 * Recopie de la base dans IndexedDB, attendue (contrairement à db.syncToFs() avec relaxedDurability).
 * Une seule à la fois : les saisies arrivées pendant une recopie partagent la suivante.
 */
let syncRunning: Promise<void> | null = null
let syncNext: Promise<void> | null = null
function syncToDisk(db: PGlite): Promise<void> {
  if (!syncRunning) {
    syncRunning = (db.fs ? db.fs.syncToFs() : db.syncToFs()).finally(() => {
      syncRunning = null
    })
    return syncRunning
  }
  syncNext ??= syncRunning.then(
    () => undefined,
    () => undefined,
  ).then(() => {
    syncNext = null
    return syncToDisk(db)
  })
  return syncNext
}

/**
 * Lignes de staffing retirées et ajoutées par la dernière saisie, par tableau produit :
 * le calendrier en déduit son modèle sans tout reparcourir (src/screens/staffingViewModel.ts).
 */
export type StaffedDelta = {
  from: StaffingData['staffed']
  removed: readonly StaffingData['staffed'][number][]
  added: readonly StaffingData['staffed'][number][]
}
const staffedDeltas = new WeakMap<StaffingData['staffed'], StaffedDelta>()
export const staffedDeltaOf = (staffed: StaffingData['staffed']): StaffedDelta | undefined => staffedDeltas.get(staffed)

const errorListeners = new Set<(e: unknown) => void>()

/** Erreur d'un enregistrement en arrière-plan (la saisie a déjà été retirée de l'écran). */
export function onPersistError(fn: (e: unknown) => void): () => void {
  errorListeners.add(fn)
  return () => errorListeners.delete(fn)
}

// ───────────── Store ─────────────

const cellKey = (a: string, b: string) => `${a}|${b}`

export class ProjectStore {
  readonly projectId: string
  private slices = new Map<string, Slice>()
  private listeners = new Set<() => void>()
  /** Compteur des saisies appliquées : un chargement qui en a vu passer une recommence. */
  private gen = 0
  private offData: () => void

  constructor(projectId: string) {
    this.projectId = projectId
    this.offData = onDataChange(() => this.invalidateAll())
  }

  dispose(): void {
    this.offData()
    this.listeners.clear()
  }

  /** Un écran affiche-t-il encore ce projet ? */
  inUse(): boolean {
    return this.listeners.size > 0
  }

  // ── Lecture ──

  private loader(key: string): () => Promise<unknown> {
    const id = this.projectId
    if (key === 'settings') return () => getProjectSettings(id)
    if (key === 'prestations') return () => listPrestations(id)
    if (key === 'overrides') return listHolidayOverrides
    if (key === 'versions') return () => listVersions(id)
    if (key === 'staffing') return () => getStaffing(id)
    if (key.startsWith('content:')) return () => getVersionContent(key.slice('content:'.length))
    if (key.startsWith('cal:')) return () => getPlanCalendar(id, key.slice('cal:'.length))
    throw new Error(`Donnée inconnue : ${key}`)
  }

  private slice(key: string): Slice {
    let s = this.slices.get(key)
    if (!s) {
      s = { data: undefined, loaded: false, subscribers: 0, loading: null, dirty: false, error: null }
      this.slices.set(key, s)
    }
    return s
  }

  get<K extends ProjectDataKey>(key: K): ProjectData[K] | undefined {
    const s = this.slices.get(key)
    return s?.loaded ? (s.data as ProjectData[K]) : undefined
  }

  error(key: string): string | null {
    return this.slices.get(key)?.error ?? null
  }

  private fetch(key: string, s: Slice): Promise<void> {
    if (s.loading) {
      s.dirty = true
      return s.loading
    }
    const load = this.loader(key)
    loadsInFlight++
    s.loading = (async () => {
      try {
        for (;;) {
          s.dirty = false
          await whenIdle()
          const gen = this.gen
          const data = await load()
          // Une saisie ou une notification est passée pendant la lecture : la relire.
          if (s.dirty || gen !== this.gen || queuedWrites() > 0) continue
          s.data = data
          s.loaded = true
          s.error = null
          break
        }
      } catch (e) {
        s.error = String(e)
      } finally {
        s.loading = null
        loadsInFlight--
      }
      this.emit()
    })()
    return s.loading
  }

  /** Charge les tranches qui ne le sont pas encore. */
  async ensure(keys: string[]): Promise<void> {
    await Promise.all(
      keys.map((k) => {
        const s = this.slice(k)
        return s.loaded ? undefined : this.fetch(k, s)
      }),
    )
    for (const k of keys) {
      const err = this.slices.get(k)?.error
      if (err && !this.slices.get(k)?.loaded) throw new Error(err)
    }
  }

  private loaded(keys: string[]): boolean {
    return keys.every((k) => this.slices.get(k)?.loaded)
  }

  /** Abonnement d'un écran à une tranche (chargée au besoin). */
  subscribe(key: string, fn: () => void): () => void {
    const s = this.slice(key)
    s.subscribers++
    this.listeners.add(fn)
    if (!s.loaded && !s.loading) void this.fetch(key, s)
    return () => {
      s.subscribers--
      this.listeners.delete(fn)
    }
  }

  private emit(): void {
    for (const fn of [...this.listeners]) fn()
  }

  /** Données changées hors du store : tranches affichées relues, les autres oubliées. */
  invalidateAll(): void {
    for (const key of [...this.slices.keys()]) this.invalidate(key)
  }

  private invalidate(key: string): void {
    const s = this.slices.get(key)
    if (!s) return
    if (s.subscribers > 0) void this.fetch(key, s)
    else this.slices.delete(key)
  }

  private set(key: string, data: unknown): void {
    const s = this.slice(key)
    s.data = data
    s.loaded = true
    s.dirty = true
  }

  /**
   * Applique une commande en mémoire, puis l'enregistre en arrière-plan. `stale` :
   * tranches qui en dépendent sans être tenues à jour ici (relues, ou oubliées).
   */
  private commit(command: Command, ch: Persisted, apply: () => void, stale: string[]): void {
    apply()
    this.gen++
    for (const k of stale) this.invalidate(k)
    this.emit()
    enqueue(() => persist(this.projectId, command, ch)).catch((e: unknown) => {
      for (const fn of errorListeners) fn(e)
      // Retour à ce qui est enregistré, une fois la file vide.
      this.gen++
      void whenIdle().then(() => this.invalidateAll())
    })
  }

  /** Exécute `fn` dès que les tranches sont là : tout de suite si elles sont déjà chargées. */
  private when<R>(keys: string[], fn: () => R): Promise<R> {
    if (this.loaded(keys)) {
      try {
        return Promise.resolve(fn())
      } catch (e) {
        return Promise.reject(e)
      }
    }
    return this.ensure(keys).then(fn)
  }

  // ── Staffing ──

  private static readonly STAFFING = ['settings', 'prestations', 'overrides', 'staffing']

  private settingsOrThrow(): ProjectSettings {
    const s = this.get('settings')
    if (!s) throw new Error('Projet introuvable.')
    return s
  }

  private staffingState(): StaffingState {
    const settings = this.settingsOrThrow()
    const st = this.get('staffing')!
    return {
      projectId: this.projectId,
      project: { s: settings.project.start_date, e: settings.project.end_date },
      frontier: mondayOf(todayIso()),
      hasReference: st.reference !== null,
      prestationOrder: st.prestationIds,
      lines: st.lines,
      resources: st.resources,
      planned: st.planned,
      staffed: st.staffed,
      timeOff: st.timeOff,
      members: settings.members.map((m) => ({ person_id: m.person.id, role_id: m.role_id, first_name: m.person.first_name })),
      prestations: this.get('prestations')!.map((p) => ({ id: p.id, phase_id: p.phase_id, label: p.label })),
      phases: settings.phases.map((p) => ({ id: p.id, s: p.start_date, e: p.end_date })),
      overrides: this.get('overrides')!,
    }
  }

  /** Journées (et congés) réécrites dans le staffing en mémoire, comme en base. */
  private applyStaffed(ch: StaffedChanges, timeOff?: TimeOffChanges): void {
    const st = this.get('staffing')!
    const next: StaffingData = { ...st }
    if (ch.keys.length || ch.rows.length) {
      const keys = new Set(ch.keys.map((k) => cellKey(k.personId, k.date)))
      const removed: StaffingData['staffed'] = []
      next.staffed = st.staffed
        .filter((r) => {
          if (!keys.has(cellKey(r.person_id, r.date))) return true
          removed.push(r)
          return false
        })
        .concat(ch.rows)
      // Un seul niveau : l'écart précédent est oublié, pour ne pas garder en mémoire toutes les versions.
      staffedDeltas.delete(st.staffed)
      staffedDeltas.set(next.staffed, { from: st.staffed, removed, added: ch.rows })
    }
    if (timeOff && (timeOff.keys.length || timeOff.rows.length)) {
      // Congés des membres sur les dates du projet (comme getStaffing).
      const settings = this.settingsOrThrow()
      const { start_date: s, end_date: e } = settings.project
      const members = new Set(settings.members.map((m) => m.person.id))
      const gone = new Set([...timeOff.keys, ...timeOff.rows.map((r) => ({ personId: r.person_id, date: r.date }))].map((k) => cellKey(k.personId, k.date)))
      next.timeOff = st.timeOff
        .filter((t) => !gone.has(cellKey(t.person_id, t.date)))
        .concat(timeOff.rows.filter((t) => members.has(t.person_id) && s <= t.date && t.date <= e))
    }
    this.set('staffing', next)
  }

  /** Le staffing et le réalisé décident si la version de référence est figée : versions à relire. */
  private static readonly AFTER_STAFFING = ['versions']

  private staffing<R>(
    name: string,
    args: unknown,
    run: (state: StaffingState) => { changes: StaffedChanges; timeOffChanges?: TimeOffChanges; result: R },
  ): Promise<R> {
    return this.when(ProjectStore.STAFFING, () => {
      const { changes, timeOffChanges, result } = run(this.staffingState())
      this.commit(
        { name, args },
        { kind: 'staffing', staffed: changes, timeOff: timeOffChanges },
        () => this.applyStaffed(changes, timeOffChanges),
        ProjectStore.AFTER_STAFFING,
      )
      return result
    })
  }

  setStaffedCell(personId: string, date: IsoDate, days: number, prestationFilter: string | null): Promise<string> {
    const args = { personId, date, days, prestationFilter }
    return this.staffing('setStaffedCell', args, (state) => {
      const r = staffingCmd.staffCell(state, args)
      return { changes: r.changes, result: r.message }
    })
  }

  staffPeriod(personId: string, from: IsoDate, to: IsoDate, daysPerDay: number, prestationFilter: string | null): Promise<string> {
    const args = { personId, from, to, daysPerDay, prestationFilter }
    return this.staffing('staffPeriod', args, (state) => {
      const r = staffingCmd.staffPeriod(state, args)
      return { changes: r.changes, result: r.message }
    })
  }

  assignGeneric(genericId: string, personId: string, from: IsoDate, to: IsoDate): Promise<string> {
    const args = { genericId, personId, from, to }
    return this.staffing('assignGeneric', args, (state) => {
      const r = staffingCmd.assignGeneric(state, args)
      return { changes: r.changes, result: r.message }
    })
  }

  pasteStaffedCells(
    cells: { personId: string; date: IsoDate; days: number }[],
    prestationFilter: string | null,
    dryRun: boolean,
  ): Promise<StaffedPasteResult> {
    const args = { cells, prestationFilter }
    if (dryRun) {
      return this.when(ProjectStore.STAFFING, () => {
        const { changes: _c, ...result } = staffingCmd.pasteStaffedCells(this.staffingState(), args)
        return result
      })
    }
    return this.staffing('pasteStaffedCells', args, (state) => {
      const { changes, ...result } = staffingCmd.pasteStaffedCells(state, args)
      return { changes, result }
    })
  }

  setStaffedLeave(cells: { personId: string; date: IsoDate }[], days: number): Promise<StaffedLeaveResult> {
    const args = { cells, days }
    return this.staffing('setStaffedLeave', args, (state) => {
      const { changes, timeOffChanges, ...result } = staffingCmd.setStaffedLeave(state, args)
      return { changes, timeOffChanges, result }
    })
  }

  restoreStaffedLeave(snap: LeaveSnapshot): Promise<void> {
    return this.staffing('restoreStaffedLeave', snap, () => {
      const r = staffingCmd.restoreStaffedLeave(snap)
      return { changes: r.changes, timeOffChanges: r.timeOffChanges, result: undefined }
    })
  }

  restoreStaffedCells(snap: StaffedSnapshot): Promise<void> {
    return this.staffing('restoreStaffedCells', snap, () => ({ changes: staffingCmd.restoreStaffedCells(snap), result: undefined }))
  }

  // ── Réalisé ──

  /** Réalisé et staffing des semaines (personne × lundi) concernées par des cellules. */
  private actualState(cells: { personId: string; date: IsoDate }[]): ActualEditState {
    const settings = this.settingsOrThrow()
    const st = this.get('staffing')!
    const weeks = new Map<string, IsoDate>() // personne|lundi → vendredi
    for (const c of cells) {
      const m = mondayOf(c.date)
      weeks.set(cellKey(c.personId, m), addDays(m, 4))
    }
    const inWeeks = (personId: string, date: IsoDate) => {
      const fri = weeks.get(cellKey(personId, mondayOf(date)))
      return fri !== undefined && date <= fri
    }
    // Staffing toutes ressources confondues, par personne × prestation × jour.
    const staffed = new Map<string, PersonDayLoad>()
    for (const s of st.staffed) {
      if (!inWeeks(s.person_id, s.date)) continue
      const k = `${s.person_id}|${s.prestation_id}|${s.date}`
      const cur = staffed.get(k)
      if (cur) cur.days += s.days
      else staffed.set(k, { person_id: s.person_id, prestation_id: s.prestation_id, date: s.date, days: s.days })
    }
    const dates = cells.map((c) => c.date).sort()
    return {
      frontier: mondayOf(todayIso()),
      holidays: dates.length ? holidaySet(dates[0], dates[dates.length - 1], this.get('overrides')!) : new Set<IsoDate>(),
      people: settings.members.map((m) => ({ id: m.person.id, first_name: m.person.first_name })),
      weeks: st.weeks.filter((w) => weeks.has(cellKey(w.person_id, w.week_start))),
      actual: st.actual.filter((a) => inWeeks(a.person_id, a.date)),
      staffed: [...staffed.values()],
    }
  }

  /** Semaines réécrites dans le réalisé en mémoire, comme en base. */
  private applyActual(ch: ActualChanges): void {
    if (ch.weeks.length === 0) return
    const st = this.get('staffing')!
    const touched = new Map(ch.weeks.map((w) => [cellKey(w.personId, w.monday), addDays(w.monday, 4)]))
    const inTouched = (personId: string, date: IsoDate) => {
      const fri = touched.get(cellKey(personId, mondayOf(date)))
      return fri !== undefined && date <= fri
    }
    const entered = ch.weeks.filter((w) => w.state === 'entered')
    const suggested = new Set(ch.weeks.filter((w) => w.state === 'suggested').map((w) => cellKey(w.personId, w.monday)))
    const weeks = st.weeks.filter((w) => !suggested.has(cellKey(w.person_id, w.week_start)))
    const known = new Set(weeks.map((w) => cellKey(w.person_id, w.week_start)))
    for (const w of entered) {
      if (!known.has(cellKey(w.personId, w.monday))) weeks.push({ person_id: w.personId, week_start: w.monday })
    }
    this.set('staffing', {
      ...st,
      actual: st.actual.filter((a) => !inTouched(a.person_id, a.date)).concat(entered.flatMap((w) => w.rows)),
      weeks,
    })
  }

  private actual<R>(name: string, args: unknown, run: () => { changes: ActualChanges; result: R }): Promise<R> {
    return this.when(ProjectStore.STAFFING, () => {
      const { changes, result } = run()
      this.commit({ name, args }, { kind: 'actual', weeks: changes }, () => this.applyActual(changes), ProjectStore.AFTER_STAFFING)
      return result
    })
  }

  setActualDay(personId: string, date: IsoDate, days: number, prestationId: string | null): Promise<ActualSnapshot> {
    const cells = [{ personId, date, days }]
    return this.actual('setActualDay', { cells, scope: prestationId }, () => {
      const { changes, ...r } = actualCmd.applyActual(this.actualState(cells), { cells, scope: prestationId })
      const miss = r.missing[0]
      if (miss?.why === actualCmd.NEED_PRESTATION) throw new NeedPrestationError()
      if (miss) throw new Error(`${fmtShort(date)} : ${miss.why}.`)
      return { changes, result: r.snapshot }
    })
  }

  pasteActualCells(cells: { personId: string; date: IsoDate; days: number }[], scope: string | null, dryRun: boolean): Promise<ActualPasteResult> {
    if (dryRun) {
      return this.when(ProjectStore.STAFFING, () => {
        const { changes: _c, ...result } = actualCmd.applyActual(this.actualState(cells), { cells, scope })
        return result
      })
    }
    return this.actual('pasteActualCells', { cells, scope }, () => {
      const { changes, ...result } = actualCmd.applyActual(this.actualState(cells), { cells, scope })
      return { changes, result }
    })
  }

  restoreActualCells(snap: ActualSnapshot): Promise<void> {
    return this.actual('restoreActualCells', snap, () => ({ changes: actualCmd.restoreActualCells(snap), result: undefined }))
  }

  resetWeekToStaffing(personId: string, monday: IsoDate): Promise<void> {
    return this.actual('resetWeekToStaffing', { personId, monday }, () => ({
      changes: actualCmd.resetWeekToStaffing(personId, monday),
      result: undefined,
    }))
  }

  // ── Plan de charge détaillé ──

  private static planKeys = (versionId: string) => ['settings', 'prestations', 'overrides', 'versions', `content:${versionId}`, `cal:${versionId}`]

  /** La version est-elle tenue par ce store ? */
  holdsVersion(versionId: string): boolean {
    return this.slices.has(`cal:${versionId}`) || !!this.get('versions')?.some((v) => v.id === versionId)
  }

  private planState(versionId: string): PlanEditState {
    const settings = this.settingsOrThrow()
    checkEditable(this.get('versions')!.find((v) => v.id === versionId)?.edit_state)
    const content = this.get(`content:${versionId}`)!
    const cal = this.get(`cal:${versionId}`)!
    const roleOf = new Map(cal.resources.map((r) => [r.id, r.role_id]))
    const totals = new Map<string, { prestation_id: string; role_id: string; days: number }>()
    for (const l of cal.loads) {
      const role = roleOf.get(l.generic_resource_id)
      if (role === undefined) continue
      const k = cellKey(l.prestation_id, role)
      const t = totals.get(k)
      if (t) t.days += l.days
      else totals.set(k, { prestation_id: l.prestation_id, role_id: role, days: l.days })
    }
    return {
      holidays: holidaySet(settings.project.start_date, settings.project.end_date, this.get('overrides')!),
      phases: settings.phases.map((p) => ({ id: p.id, s: p.start_date, e: p.end_date })),
      prestations: this.get('prestations')!.map((p) => ({ id: p.id, phase_id: p.phase_id, label: p.label })),
      roles: settings.roles.map((r) => ({ id: r.role.id, label: r.role.label })),
      resources: cal.resources,
      lines: [...content.lines].map(([k, days]) => {
        const [prestation_id, role_id] = k.split('|')
        return { prestation_id, role_id, days }
      }),
      totals: [...totals.values()],
      loads: cal.loads,
      absences: cal.absences,
      allocations: cal.allocations.map((a) => ({ phase_id: a.phase_id, role_id: a.role_id, status: a.status, strategy: a.strategy })),
    }
  }

  /** Retouche écrite dans le plan détaillé en mémoire, comme en base. */
  private applyPlan(versionId: string, ch: PlanChanges): void {
    const key = `cal:${versionId}` as const
    const cal = this.get(key)!
    const next: PlanCalendarData = { ...cal }
    if (ch.resources.length) {
      // Même ordre qu'au chargement : ordre du rôle, puis rang.
      const roleOrder = new Map(this.settingsOrThrow().roles.map((r) => [r.role.id, r.role.sort_order]))
      next.resources = [...cal.resources, ...ch.resources].sort(
        (a, b) => (roleOrder.get(a.role_id) ?? 0) - (roleOrder.get(b.role_id) ?? 0) || a.rank - b.rank,
      )
    }
    if (ch.cells.length || ch.loads.length) {
      const cells = new Set(ch.cells.map((c) => cellKey(c.resourceId, c.date)))
      next.loads = cal.loads.filter((l) => !cells.has(cellKey(l.generic_resource_id, l.date))).concat(ch.loads)
    }
    if (ch.absenceCells.length || ch.absences.length) {
      const gone = new Set([...ch.absenceCells.map((c) => cellKey(c.resourceId, c.date)), ...ch.absences.map((a) => cellKey(a.generic_resource_id, a.date))])
      next.absences = cal.absences.filter((a) => !gone.has(cellKey(a.generic_resource_id, a.date))).concat(ch.absences)
    }
    if (ch.allocations.length || ch.removedAllocations.length) {
      const pair = (a: { phase_id: string; role_id: string }) => cellKey(a.phase_id, a.role_id)
      const removed = new Set(ch.removedAllocations.map(pair))
      const written = new Map(ch.allocations.map((a) => [pair(a), a]))
      const allocations: AllocationState[] = []
      for (const a of cal.allocations) {
        if (removed.has(pair(a))) continue
        const w = written.get(pair(a))
        written.delete(pair(a))
        // Mise à jour : état et stratégie ; le taux de congés retenu reste.
        allocations.push(w ? { ...a, status: w.status as AllocationState['status'], strategy: w.strategy as AllocationState['strategy'] } : a)
      }
      for (const w of written.values()) {
        allocations.push({
          phase_id: w.phase_id,
          role_id: w.role_id,
          status: w.status as AllocationState['status'],
          strategy: w.strategy as AllocationState['strategy'],
          leave_rate: null,
        })
      }
      next.allocations = allocations
    }
    this.set(key, next)
  }

  /** Le plan détaillé de la référence et les ressources génériques nourrissent le staffing : à relire. */
  private static readonly AFTER_PLAN = ['staffing']

  private plan<R>(versionId: string, name: string, args: unknown, run: (state: PlanEditState) => { changes: PlanChanges; result: R }): Promise<R> {
    return this.when(ProjectStore.planKeys(versionId), () => {
      const { changes, result } = run(this.planState(versionId))
      this.commit(
        { name, args },
        { kind: 'plan', versionId, changes },
        () => this.applyPlan(versionId, changes),
        ProjectStore.AFTER_PLAN,
      )
      return result
    })
  }

  /** Aperçu sur le plan en mémoire, sans rien changer. */
  private planDry<R>(versionId: string, run: (state: PlanEditState) => R): Promise<R> {
    return this.when(ProjectStore.planKeys(versionId), () => run(this.planState(versionId)))
  }

  setPlannedCell(versionId: string, resourceId: string, date: IsoDate, days: number, prestationFilter: string | null): Promise<string> {
    const args = { resourceId, date, days, prestationFilter }
    return this.plan(versionId, 'setPlannedCell', args, (state) => {
      const r = planCmd.setPlannedCell(state, args)
      return { changes: r.changes, result: r.message }
    })
  }

  addGenericResourceWithCell(
    versionId: string,
    roleId: string,
    date: IsoDate,
    days: number,
    prestationFilter: string | null,
  ): Promise<{ id: string; label: string; message: string }> {
    const args = { id: crypto.randomUUID(), roleId, date, days, prestationFilter }
    return this.plan(versionId, 'addGenericResourceWithCell', args, (state) => {
      const { changes, ...result } = planCmd.addGenericResourceWithCell(state, args)
      return { changes, result }
    })
  }

  pastePlannedCells(
    versionId: string,
    cells: { resourceId: string; date: IsoDate; days: number }[],
    prestationFilter: string | null,
    dryRun: boolean,
    clearAbsences: boolean | undefined,
  ): Promise<PasteResult> {
    const args = { cells, prestationFilter, clearAbsences }
    if (dryRun) {
      return this.planDry(versionId, (state) => {
        const { changes: _c, ...result } = planCmd.pastePlannedCells(state, args)
        return result
      })
    }
    return this.plan(versionId, 'pastePlannedCells', args, (state) => {
      const { changes, ...result } = planCmd.pastePlannedCells(state, args)
      return { changes, result }
    })
  }

  setPlannedAbsences(versionId: string, cells: { resourceId: string; date: IsoDate }[], days: number, dryRun: boolean): Promise<PasteResult> {
    const args = { cells, days }
    if (dryRun) {
      return this.planDry(versionId, (state) => {
        const { changes: _c, ...result } = planCmd.setPlannedAbsences(state, args)
        return result
      })
    }
    return this.plan(versionId, 'setPlannedAbsences', args, (state) => {
      const { changes, ...result } = planCmd.setPlannedAbsences(state, args)
      return { changes, result }
    })
  }

  restorePlannedCells(versionId: string, snap: PlannedSnapshot): Promise<void> {
    return this.plan(versionId, 'restorePlannedCells', snap, (state) => ({
      changes: planCmd.restorePlannedCells(state, snap),
      result: undefined,
    }))
  }
}

// ───────────── Store du projet ouvert ─────────────

const stores = new Map<string, ProjectStore>()

/**
 * Store d'un projet. En ouvrir un autre oublie ceux qu'aucun écran n'affiche plus :
 * les saisies d'un projet changent la charge « ailleurs » et les congés des autres.
 */
export function projectStore(projectId: string): ProjectStore {
  let s = stores.get(projectId)
  if (!s) {
    for (const [id, other] of stores) {
      if (other.inUse()) continue
      other.dispose()
      stores.delete(id)
    }
    s = new ProjectStore(projectId)
    stores.set(projectId, s)
  }
  return s
}

const holderOf = (versionId: string) => [...stores.values()].find((s) => s.holdsVersion(versionId))

/** Applique une retouche du plan dans le store qui tient la version (sinon celui de son projet). */
function onVersion<R>(versionId: string, fn: (s: ProjectStore) => Promise<R>): Promise<R> {
  const held = holderOf(versionId)
  if (held) return fn(held)
  return selectOne<{ project_id: string }>(`select project_id from plan_version where id = $1`, [versionId]).then((v) => {
    if (!v) throw new Error('Version introuvable.')
    return fn(projectStore(v.project_id))
  })
}

// ───────────── Saisies (mêmes signatures qu'avant le lot D) ─────────────

/**
 * Fixe la charge staffée d'une personne un jour donné. Sans filtre, la
 * variation est imputée : d'abord à ce qui reste à pourvoir ce jour-là, puis à
 * la prestation qui manque le plus. Renvoie l'imputation (« +0,5 → Lot 2 »).
 */
export function setStaffedCell(projectId: string, personId: string, date: IsoDate, days: number, prestationFilter: string | null): Promise<string> {
  return projectStore(projectId).setStaffedCell(personId, date, days, prestationFilter)
}

/**
 * Saisie par période : X j/jour du … au … (jours ouvrés). Les fériés et congés
 * bloquent (dans la limite de 1 − congé du jour) ; les jours non placés sont
 * signalés, pas reportés. 0 efface la période.
 */
export function staffPeriod(
  projectId: string,
  personId: string,
  from: IsoDate,
  to: IsoDate,
  daysPerDay: number,
  prestationFilter: string | null,
): Promise<string> {
  return projectStore(projectId).staffPeriod(personId, from, to, daysPerDay, prestationFilter)
}

/**
 * Affecte une personne à une ressource générique sur une période : elle reprend
 * son reste à pourvoir jour par jour, dans la limite de ses disponibilités.
 */
export function assignGeneric(projectId: string, genericId: string, personId: string, from: IsoDate, to: IsoDate): Promise<string> {
  return projectStore(projectId).assignGeneric(genericId, personId, from, to)
}

/**
 * Colle des valeurs dans le staffing (écrasement, zéros compris). Un férié ou
 * un congé (dans la limite de 1 − congé du jour) ne reçoit pas la valeur, qui
 * n'est pas reportée ; une semaine terminée n'est jamais modifiée. `dryRun` :
 * aperçu sans écrire.
 */
export function pasteStaffedCells(
  projectId: string,
  cells: { personId: string; date: IsoDate; days: number }[],
  prestationFilter: string | null,
  dryRun = false,
): Promise<StaffedPasteResult> {
  return projectStore(projectId).pasteStaffedCells(cells, prestationFilter, dryRun)
}

/**
 * Saisie « C » (1 j) ou « 0,5C » dans le staffing : pose le congé de la personne
 * dans le référentiel (il vaut donc pour tous ses projets) ; 0 le retire. La
 * charge staffée du projet qui dépasse 1 − congé est retirée et redevient à
 * pourvoir ; celle des autres projets n'est pas touchée (alerte « Charge sur un
 * congé » de ces projets). Fériés, week-ends et semaines terminées sont refusés.
 */
export function setStaffedLeave(projectId: string, cells: { personId: string; date: IsoDate }[], days: number): Promise<StaffedLeaveResult> {
  staffingCmd.checkLeaveDays(days)
  return projectStore(projectId).setStaffedLeave(cells, days)
}

/** Annule une saisie de congés : congés et charge staffée remis tels qu'ils étaient. */
export function restoreStaffedLeave(projectId: string, snap: LeaveSnapshot): Promise<void> {
  return projectStore(projectId).restoreStaffedLeave(snap)
}

/** Annule un collage : remet les journées telles qu'elles étaient. */
export function restoreStaffedCells(projectId: string, snap: StaffedSnapshot): Promise<void> {
  return projectStore(projectId).restoreStaffedCells(snap)
}

/**
 * Saisit le réalisé d'une personne un jour donné (0 efface). Sans prestation,
 * imputation automatique ; NeedPrestationError s'il faut la choisir.
 */
export function setActualDay(projectId: string, personId: string, date: IsoDate, days: number, prestationId: string | null): Promise<ActualSnapshot> {
  return projectStore(projectId).setActualDay(personId, date, days, prestationId)
}

/** Collage, Retour arrière et Suppr sur le réalisé. `dryRun` : aperçu sans écrire. */
export function pasteActualCells(
  projectId: string,
  cells: { personId: string; date: IsoDate; days: number }[],
  scope: string | null,
  dryRun = false,
): Promise<ActualPasteResult> {
  return projectStore(projectId).pasteActualCells(cells, scope, dryRun)
}

/** Annule une saisie : remet les semaines touchées dans leur état d'avant. */
export function restoreActualCells(projectId: string, snap: ActualSnapshot): Promise<void> {
  return projectStore(projectId).restoreActualCells(snap)
}

/** Abandonne la saisie d'une semaine : elle reprend la proposition du staffing. */
export function resetWeekToStaffing(projectId: string, personId: string, monday: IsoDate): Promise<void> {
  return projectStore(projectId).resetWeekToStaffing(personId, monday)
}

/**
 * Fixe la charge d'une ressource générique un jour donné. Sans filtre, la
 * variation est imputée selon SPEC §4.2 ; avec un filtre, seule la part de
 * cette prestation change. Renvoie la dernière imputation (« +0,25 → Lot 2 »).
 */
export function setPlannedCell(versionId: string, resourceId: string, date: IsoDate, days: number, prestationFilter: string | null): Promise<string> {
  return onVersion(versionId, (s) => s.setPlannedCell(versionId, resourceId, date, days, prestationFilter))
}

/**
 * Crée à la main une ressource générique du rôle (rang suivant), puis y saisit une
 * première charge : la ressource n'existe en base qu'avec de la charge. Renvoie son
 * identifiant et le message d'imputation.
 */
export function addGenericResourceWithCell(
  versionId: string,
  roleId: string,
  date: IsoDate,
  days: number,
  prestationFilter: string | null,
): Promise<{ id: string; label: string; message: string }> {
  return onVersion(versionId, (s) => s.addGenericResourceWithCell(versionId, roleId, date, days, prestationFilter))
}

/**
 * Colle des valeurs dans le calendrier du plan (brouillon) : chaque jour
 * modifié est une retouche à la main, imputée comme une saisie (SPEC §4.2).
 * Les fériés ne reçoivent rien (non reportés) ; un jour de congé reçoit au plus
 * 1 − congé. `clearAbsences` (Suppr) retire aussi les congés des cellules.
 * `dryRun` : aperçu sans écrire.
 */
export function pastePlannedCells(
  versionId: string,
  cells: { resourceId: string; date: IsoDate; days: number }[],
  prestationFilter: string | null,
  dryRun = false,
  opts: { clearAbsences?: boolean } = {},
): Promise<PasteResult> {
  return onVersion(versionId, (s) => s.pastePlannedCells(versionId, cells, prestationFilter, dryRun, opts.clearAbsences))
}

/**
 * Congés saisis à la main dans le calendrier du plan (« C » = 1 j, « 0,5C »…), sur une
 * ou plusieurs cellules ; 0 retire le congé. Refusé sur un férié ou un week-end. Sur un
 * jour chargé, la charge au-delà de 1 − congé est retirée (retouche à la main) et le
 * message dit quoi replacer.
 */
export async function setPlannedAbsences(
  versionId: string,
  cells: { resourceId: string; date: IsoDate }[],
  days: number,
  dryRun = false,
): Promise<PasteResult> {
  planCmd.checkPlannedLeaveDays(days)
  return onVersion(versionId, (s) => s.setPlannedAbsences(versionId, cells, days, dryRun))
}

/** Annule un collage ou une saisie de congés : remet les cellules telles qu'elles étaient. */
export function restorePlannedCells(versionId: string, snap: PlannedSnapshot): Promise<void> {
  return onVersion(versionId, (s) => s.restorePlannedCells(versionId, snap))
}
