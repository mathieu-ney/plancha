/**
 * Plan de charge détaillé (SPEC §3.4, §4.2) : ressources génériques, charge
 * planifiée par jour, répartition automatique, réinitialisation et retouches.
 */
import type { Transaction } from '@electric-sql/pglite'
import { allocateLines, allocateLocal, spreadAbsence, type Strategy } from '../domain/allocation'
import { isWeekend, type IsoDate } from '../domain/dates'
import { holidaySet, workingDays } from '../domain/holidays'
import { imputeEdit } from '../domain/imputation'
import { getDb } from '../db/client'
import { select, writeTx } from './sql'
import { assertEditable, editableVersionSql } from './versionLock'

export type GenericResource = {
  id: string
  role_id: string
  rank: number
  label: string
  absence_days: number
}

export type PlannedLoad = { prestation_id: string; generic_resource_id: string; date: IsoDate; days: number }

export type AllocationState = {
  phase_id: string
  role_id: string
  status: 'auto' | 'manual' | 'stale'
  strategy: Strategy | null
}

export type PlanCalendarData = {
  resources: GenericResource[]
  loads: PlannedLoad[]
  allocations: AllocationState[]
}

export async function getPlanCalendar(projectId: string, versionId: string): Promise<PlanCalendarData> {
  const [resources, loads, allocations] = await Promise.all([
    select<GenericResource>(
      `select g.id, g.role_id, g.rank, g.label, g.absence_days::float8 as absence_days
       from generic_resource g join role r on r.id = g.role_id
       where g.project_id = $1 order by r.sort_order, g.rank`,
      [projectId],
    ),
    select<PlannedLoad>(
      `select prestation_id, generic_resource_id, date::text as date, days::float8 as days
       from planned_load where version_id = $1`,
      [versionId],
    ),
    select<AllocationState>(
      `select phase_id, role_id, status, strategy from plan_allocation where version_id = $1`,
      [versionId],
    ),
  ])
  return { resources, loads, allocations }
}

// ───────────── Contexte commun ─────────────

type Ctx = {
  projectId: string
  status: 'draft' | 'saved'
  holidays: Set<IsoDate>
  projectDays: IsoDate[]
}

async function context(tx: Transaction, versionId: string, allowSaved = false): Promise<Ctx> {
  const { rows } = await tx.query<{ project_id: string; status: 'draft' | 'saved'; s: string; e: string }>(
    `select v.project_id, v.status, p.start_date::text as s, p.end_date::text as e
     from plan_version v join project p on p.id = v.project_id where v.id = $1`,
    [versionId],
  )
  const v = rows[0]
  if (!v) throw new Error('Version introuvable.')
  if (!allowSaved) await assertEditable(tx, versionId)
  const { rows: ov } = await tx.query<{ date: string; kind: 'added' | 'removed'; label: string }>(
    `select date::text as date, kind, label from holiday_override`,
  )
  const holidays = holidaySet(v.s, v.e, ov)
  return { projectId: v.project_id, status: v.status, holidays, projectDays: workingDays(v.s, v.e, holidays) }
}

async function setAllocationStatus(
  tx: Transaction,
  versionId: string,
  phaseId: string,
  roleId: string,
  status: 'auto' | 'manual',
  strategy: Strategy | null,
) {
  await tx.query(
    `insert into plan_allocation (version_id, phase_id, role_id, status, strategy) values ($1, $2, $3, $4, $5)
     on conflict (version_id, phase_id, role_id)
     do update set status = excluded.status, strategy = coalesce(excluded.strategy, plan_allocation.strategy), updated_at = now()`,
    [versionId, phaseId, roleId, status, strategy],
  )
}

/** Efface la charge planifiée d'un couple phase × rôle (prestations de la phase, ressources du rôle). */
async function clearPair(tx: Transaction, versionId: string, phaseId: string, roleId: string) {
  await tx.query(
    `delete from planned_load pl using prestation p, generic_resource g
     where pl.version_id = $1 and pl.prestation_id = p.id and p.phase_id = $2
       and pl.generic_resource_id = g.id and g.role_id = $3`,
    [versionId, phaseId, roleId],
  )
}

// ───────────── Répartir / Réinitialiser ─────────────

export type SpreadResult = { resourceCount: number; days: number }

async function spreadInTx(
  tx: Transaction,
  versionId: string,
  phaseId: string,
  roleId: string,
  allowSaved = false,
): Promise<SpreadResult> {
  const ctx = await context(tx, versionId, allowSaved)
  const { rows: ph } = await tx.query<{ s: string; e: string }>(
    `select start_date::text as s, end_date::text as e from phase where id = $1`,
    [phaseId],
  )
  const { rows: pr } = await tx.query<{ strategy: Strategy; label: string }>(
    `select pr.strategy, r.label from project_role pr join role r on r.id = pr.role_id
     where pr.project_id = $1 and pr.role_id = $2`,
    [ctx.projectId, roleId],
  )
  if (!ph[0] || !pr[0]) throw new Error('Phase ou rôle introuvable.')
  // Chaque ligne avec son mode ; à défaut, celui du rôle dans le projet.
  const { rows: lines } = await tx.query<{ prestation_id: string; label: string; days: number; strategy: Strategy | null }>(
    `select l.prestation_id, p.label, l.days::float8 as days, l.strategy from load_line l join prestation p on p.id = l.prestation_id
     where l.version_id = $1 and p.phase_id = $2 and l.role_id = $3 order by p.sort_order, p.label`,
    [versionId, phaseId, roleId],
  )
  const { rows: existing } = await tx.query<{ id: string; rank: number; absence_days: number }>(
    `select id, rank, absence_days::float8 as absence_days from generic_resource
     where project_id = $1 and role_id = $2 order by rank`,
    [ctx.projectId, roleId],
  )

  const absences = new Map(
    existing.filter((g) => g.absence_days > 0).map((g) => [g.rank, spreadAbsence(g.absence_days, ctx.projectDays)]),
  )
  const result = allocateLines({
    workingDays: workingDays(ph[0].s, ph[0].e, ctx.holidays),
    lines: lines.map((l) => ({ prestationId: l.prestation_id, days: l.days, strategy: l.strategy ?? pr[0].strategy })),
    absences,
  })
  if (!result.ok) {
    const presta = 'prestationId' in result ? lines.find((l) => l.prestation_id === result.prestationId)?.label : undefined
    throw new Error(presta ? `${presta} : ${result.error}` : result.error)
  }

  // Ressources génériques communes aux phases : on crée seulement les rangs manquants.
  const idByRank = new Map(existing.map((g) => [g.rank, g.id]))
  for (let rank = 1; rank <= result.resourceCount; rank++) {
    if (idByRank.has(rank)) continue
    const { rows } = await tx.query<{ id: string }>(
      `insert into generic_resource (project_id, role_id, rank, label) values ($1, $2, $3, $4) returning id`,
      [ctx.projectId, roleId, rank, `${pr[0].label} ${rank}`],
    )
    idByRank.set(rank, rows[0].id)
  }

  await clearPair(tx, versionId, phaseId, roleId)
  if (result.cells.length) {
    await tx.query(
      `insert into planned_load (version_id, prestation_id, generic_resource_id, date, days)
       select $1, unnest($2::uuid[]), unnest($3::uuid[]), unnest($4::date[]), unnest($5::numeric[])`,
      [
        versionId,
        result.cells.map((c) => c.prestationId),
        result.cells.map((c) => idByRank.get(c.rank)),
        result.cells.map((c) => c.date),
        result.cells.map((c) => c.days),
      ],
    )
  }
  await setAllocationStatus(tx, versionId, phaseId, roleId, 'auto', pr[0].strategy)
  return { resourceCount: result.resourceCount, days: lines.reduce((s, l) => s + l.days, 0) }
}

/** « Répartir » un couple phase × rôle du brouillon (écrase ses charges planifiées, décision 3). */
export function spreadPhaseRole(versionId: string, phaseId: string, roleId: string): Promise<SpreadResult> {
  return writeTx((tx) => spreadInTx(tx, versionId, phaseId, roleId))
}

/**
 * « Répartir » une seule prestation, rôle par rôle, avec le mode choisi pour chaque ligne
 * (null : celui du rôle). Les autres prestations de la phase restent en place. Une fois
 * toutes les lignes du couple phase × rôle planifiées, le couple passe « retouché » :
 * « Répartition auto » ne l'écrase plus.
 */
export function spreadPrestation(
  versionId: string,
  prestationId: string,
  roles: { roleId: string; strategy: Strategy | null }[],
): Promise<void> {
  return writeTx(async (tx) => {
    const ctx = await context(tx, versionId)
    const { rows: pr } = await tx.query<{ label: string; phase_id: string; s: string; e: string }>(
      `select p.label, p.phase_id, ph.start_date::text as s, ph.end_date::text as e
       from prestation p join phase ph on ph.id = p.phase_id where p.id = $1`,
      [prestationId],
    )
    if (!pr[0]) throw new Error('Prestation introuvable.')
    const { phase_id: phaseId, s, e } = pr[0]
    const wd = workingDays(s, e, ctx.holidays)

    for (const { roleId, strategy } of roles) {
      const { rows: role } = await tx.query<{ strategy: Strategy; label: string; code: string }>(
        `select pr.strategy, r.label, r.code from project_role pr join role r on r.id = pr.role_id
         where pr.project_id = $1 and pr.role_id = $2`,
        [ctx.projectId, roleId],
      )
      if (!role[0]) throw new Error('Rôle introuvable.')
      const { rows: line } = await tx.query<{ days: number }>(
        `update load_line set strategy = $4 where version_id = $1 and prestation_id = $2 and role_id = $3
         returning days::float8 as days`,
        [versionId, prestationId, roleId, strategy],
      )
      const { rows: existing } = await tx.query<{ id: string; rank: number; absence_days: number }>(
        `select id, rank, absence_days::float8 as absence_days from generic_resource
         where project_id = $1 and role_id = $2 order by rank`,
        [ctx.projectId, roleId],
      )
      const rankOf = new Map(existing.map((g) => [g.id, g.rank]))
      const busy = new Map(
        existing.filter((g) => g.absence_days > 0).map((g) => [g.rank, spreadAbsence(g.absence_days, ctx.projectDays)]),
      )
      // Charge du rôle déjà planifiée sur la phase : les autres prestations occupent, la nôtre indique ses ressources.
      const { rows: planned } = await tx.query<{ generic_resource_id: string; prestation_id: string; date: string; days: number }>(
        `select pl.generic_resource_id, pl.prestation_id, pl.date::text as date, pl.days::float8 as days
         from planned_load pl join generic_resource g on g.id = pl.generic_resource_id
         where pl.version_id = $1 and g.role_id = $2 and pl.date between $3 and $4`,
        [versionId, roleId, s, e],
      )
      const preferred = new Set<number>()
      for (const p of planned) {
        const rank = rankOf.get(p.generic_resource_id)
        if (rank === undefined) continue
        if (p.prestation_id === prestationId) {
          preferred.add(rank)
          continue
        }
        const m = busy.get(rank) ?? new Map<IsoDate, number>()
        m.set(p.date, (m.get(p.date) ?? 0) + p.days)
        busy.set(rank, m)
      }

      const result = allocateLocal({
        workingDays: wd,
        prestationId,
        days: line[0]?.days ?? 0,
        strategy: strategy ?? role[0].strategy,
        busy,
        preferred: [...preferred].sort((a, b) => a - b),
        existingTop: existing.reduce((m, g) => Math.max(m, g.rank), 0),
      })
      if (!result.ok) throw new Error(`${pr[0].label} · ${role[0].code} : ${result.error}`)

      const idByRank = new Map(existing.map((g) => [g.rank, g.id]))
      for (const rank of new Set(result.cells.map((c) => c.rank))) {
        if (idByRank.has(rank)) continue
        const { rows } = await tx.query<{ id: string }>(
          `insert into generic_resource (project_id, role_id, rank, label) values ($1, $2, $3, $4) returning id`,
          [ctx.projectId, roleId, rank, `${role[0].label} ${rank}`],
        )
        idByRank.set(rank, rows[0].id)
      }

      await tx.query(
        `delete from planned_load pl using generic_resource g
         where pl.version_id = $1 and pl.prestation_id = $2 and pl.generic_resource_id = g.id and g.role_id = $3`,
        [versionId, prestationId, roleId],
      )
      if (result.cells.length) {
        await tx.query(
          `insert into planned_load (version_id, prestation_id, generic_resource_id, date, days)
           select $1, $2, unnest($3::uuid[]), unnest($4::date[]), unnest($5::numeric[])`,
          [
            versionId,
            prestationId,
            result.cells.map((c) => idByRank.get(c.rank)),
            result.cells.map((c) => c.date),
            result.cells.map((c) => c.days),
          ],
        )
      }

      // Toutes les lignes du couple planifiées en entier : le couple est « retouché ».
      const { rows: gaps } = await tx.query(
        `select 1 from load_line l join prestation p on p.id = l.prestation_id
         where l.version_id = $1 and p.phase_id = $2 and l.role_id = $3
           and abs(l.days - coalesce((
             select sum(pl.days) from planned_load pl join generic_resource g on g.id = pl.generic_resource_id
             where pl.version_id = l.version_id and pl.prestation_id = l.prestation_id and g.role_id = l.role_id), 0)) > 0.001`,
        [versionId, phaseId, roleId],
      )
      if (gaps.length === 0) await setAllocationStatus(tx, versionId, phaseId, roleId, 'manual', null)
    }
  })
}

/** Couples phase × rôle portant des lignes de charge, avec leur état de répartition. */
async function pairsOf(tx: Transaction, versionId: string) {
  const { rows } = await tx.query<{ phase_id: string; role_id: string; status: string | null }>(
    `select distinct p.phase_id, l.role_id, a.status
     from load_line l join prestation p on p.id = l.prestation_id
     left join plan_allocation a on a.version_id = l.version_id and a.phase_id = p.phase_id and a.role_id = l.role_id
     where l.version_id = $1`,
    [versionId],
  )
  return rows
}

/**
 * Répartit tous les couples jamais répartis ou « à refaire » (les retouches
 * manuelles sont conservées), après avoir enregistré le mode choisi pour chaque
 * ligne de charge (null : celui du rôle). Renvoie les erreurs éventuelles par couple,
 * et l'état d'avant pour pouvoir annuler (`restoreSpread`).
 */
export function spreadPending(
  versionId: string,
  strategies: { prestationId: string; roleId: string; strategy: Strategy | null }[] = [],
): Promise<{ done: number; errors: string[]; snapshot: SpreadSnapshot }> {
  return writeTx(async (tx) => {
    await assertEditable(tx, versionId)
    const pending = (await pairsOf(tx, versionId)).filter((p) => p.status !== 'auto' && p.status !== 'manual')
    const snapshot = await snapshotPairs(tx, versionId, pending, strategies)
    for (const s of strategies) {
      await tx.query(`update load_line set strategy = $4 where version_id = $1 and prestation_id = $2 and role_id = $3`, [
        versionId,
        s.prestationId,
        s.roleId,
        s.strategy,
      ])
    }
    let done = 0
    const errors: string[] = []
    for (const p of pending) {
      try {
        await spreadInTx(tx, versionId, p.phase_id, p.role_id)
        done++
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e))
      }
    }
    return { done, errors, snapshot }
  })
}

/** État d'avant une « Répartition auto » : de quoi la défaire entièrement. */
export type SpreadSnapshot = {
  pairs: { phase_id: string; role_id: string }[]
  loads: { prestation_id: string; generic_resource_id: string; date: IsoDate; days: number }[]
  allocations: { phase_id: string; role_id: string; status: string; strategy: string | null }[]
  strategies: { prestation_id: string; role_id: string; strategy: string | null }[]
  /** Ressources génériques du projet avant la répartition (celles créées par elle seront retirées). */
  resourceIds: string[]
}

async function snapshotPairs(
  tx: Transaction,
  versionId: string,
  pairs: { phase_id: string; role_id: string }[],
  strategies: { prestationId: string; roleId: string }[],
): Promise<SpreadSnapshot> {
  const phases = pairs.map((p) => p.phase_id)
  const roles = pairs.map((p) => p.role_id)
  const { rows: loads } = await tx.query<SpreadSnapshot['loads'][number]>(
    `select pl.prestation_id, pl.generic_resource_id, pl.date::text as date, pl.days::float8 as days
     from planned_load pl join prestation p on p.id = pl.prestation_id join generic_resource g on g.id = pl.generic_resource_id
     join (select unnest($2::uuid[]) as ph, unnest($3::uuid[]) as r) t on t.ph = p.phase_id and t.r = g.role_id
     where pl.version_id = $1`,
    [versionId, phases, roles],
  )
  const { rows: allocations } = await tx.query<SpreadSnapshot['allocations'][number]>(
    `select a.phase_id, a.role_id, a.status, a.strategy from plan_allocation a
     join (select unnest($2::uuid[]) as ph, unnest($3::uuid[]) as r) t on t.ph = a.phase_id and t.r = a.role_id
     where a.version_id = $1`,
    [versionId, phases, roles],
  )
  const { rows: lines } = await tx.query<SpreadSnapshot['strategies'][number]>(
    `select l.prestation_id, l.role_id, l.strategy from load_line l
     join (select unnest($2::uuid[]) as p, unnest($3::uuid[]) as r) t on t.p = l.prestation_id and t.r = l.role_id
     where l.version_id = $1`,
    [versionId, strategies.map((s) => s.prestationId), strategies.map((s) => s.roleId)],
  )
  const { rows: res } = await tx.query<{ id: string }>(
    `select g.id from generic_resource g join plan_version v on v.project_id = g.project_id where v.id = $1`,
    [versionId],
  )
  return { pairs, loads, allocations, strategies: lines, resourceIds: res.map((r) => r.id) }
}

/**
 * « Tout effacer » : retire toute la charge planifiée du brouillon et ses états de
 * répartition (tout redevient « à répartir »). Les ressources génériques restent.
 * Renvoie l'état d'avant, pour annuler avec `restoreSpread`.
 */
export function clearPlanned(versionId: string): Promise<SpreadSnapshot> {
  return writeTx(async (tx) => {
    await context(tx, versionId)
    const { rows: pairs } = await tx.query<{ phase_id: string; role_id: string }>(
      `select distinct p.phase_id, g.role_id from planned_load pl
       join prestation p on p.id = pl.prestation_id join generic_resource g on g.id = pl.generic_resource_id
       where pl.version_id = $1
       union
       select phase_id, role_id from plan_allocation where version_id = $1`,
      [versionId],
    )
    const snapshot = await snapshotPairs(tx, versionId, pairs, [])
    await tx.query(`delete from planned_load where version_id = $1`, [versionId])
    await tx.query(`delete from plan_allocation where version_id = $1`, [versionId])
    return snapshot
  })
}

/** Annule une « Répartition auto » : charge planifiée, états, modes et ressources d'avant. */
export function restoreSpread(versionId: string, snap: SpreadSnapshot): Promise<void> {
  return writeTx(async (tx) => {
    await context(tx, versionId)
    for (const p of snap.pairs) {
      await clearPair(tx, versionId, p.phase_id, p.role_id)
      await tx.query(`delete from plan_allocation where version_id = $1 and phase_id = $2 and role_id = $3`, [
        versionId,
        p.phase_id,
        p.role_id,
      ])
    }
    if (snap.loads.length) {
      await tx.query(
        `insert into planned_load (version_id, prestation_id, generic_resource_id, date, days)
         select $1, unnest($2::uuid[]), unnest($3::uuid[]), unnest($4::date[]), unnest($5::numeric[])`,
        [
          versionId,
          snap.loads.map((l) => l.prestation_id),
          snap.loads.map((l) => l.generic_resource_id),
          snap.loads.map((l) => l.date),
          snap.loads.map((l) => l.days),
        ],
      )
    }
    for (const a of snap.allocations) {
      await tx.query(
        `insert into plan_allocation (version_id, phase_id, role_id, status, strategy) values ($1, $2, $3, $4, $5)`,
        [versionId, a.phase_id, a.role_id, a.status, a.strategy],
      )
    }
    for (const s of snap.strategies) {
      await tx.query(`update load_line set strategy = $4 where version_id = $1 and prestation_id = $2 and role_id = $3`, [
        versionId,
        s.prestation_id,
        s.role_id,
        s.strategy,
      ])
    }
    // Ressources créées par la répartition, si plus rien ne les charge (aucune version, aucun staffing).
    await tx.query(
      `delete from generic_resource g using plan_version v
       where v.id = $1 and g.project_id = v.project_id and not (g.id = any($2::uuid[]))
         and not exists (select 1 from planned_load pl where pl.generic_resource_id = g.id)
         and not exists (select 1 from staffed_load s where s.generic_resource_id = g.id)`,
      [versionId, snap.resourceIds],
    )
  })
}

/**
 * Données de démo : répartit les versions enregistrées jamais réparties. Le
 * brouillon d'Appli Mobile Nova reste « à répartir » ; TMA Orion arrive déjà
 * répartie par le seed. Usage local.
 */
export async function spreadAllVersionsForDemo(): Promise<void> {
  await writeTx(async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `select v.id from plan_version v
       where v.status = 'saved' and not exists (select 1 from plan_allocation a where a.version_id = v.id)
       order by v.project_id, v.number`,
    )
    for (const v of rows) {
      for (const p of await pairsOf(tx, v.id)) await spreadInTx(tx, v.id, p.phase_id, p.role_id, true)
    }
  })
}

/** « Réinitialiser » : efface la charge planifiée du couple pour une saisie manuelle. */
export function resetPhaseRole(versionId: string, phaseId: string, roleId: string): Promise<void> {
  return writeTx(async (tx) => {
    await context(tx, versionId)
    await clearPair(tx, versionId, phaseId, roleId)
    await setAllocationStatus(tx, versionId, phaseId, roleId, 'manual', null)
  })
}

// ───────────── Retouches à la main ─────────────

const fmtQ = (q: number) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(Math.abs(q) / 4)

/**
 * Fixe la charge d'une ressource générique un jour donné. Sans filtre, la
 * variation est imputée selon SPEC §4.2 ; avec un filtre, seule la part de
 * cette prestation change. Renvoie la dernière imputation (« +0,25 → Lot 2 »).
 */
export function setPlannedCell(
  versionId: string,
  resourceId: string,
  date: IsoDate,
  days: number,
  prestationFilter: string | null,
): Promise<string> {
  return writeTx(async (tx) => applyPlannedCell(tx, await context(tx, versionId), versionId, resourceId, date, days, prestationFilter))
}

/** Retouche d'une cellule dans une transaction ouverte (saisie ou collage). */
async function applyPlannedCell(
  tx: Transaction,
  ctx: Ctx,
  versionId: string,
  resourceId: string,
  date: IsoDate,
  days: number,
  prestationFilter: string | null,
): Promise<string> {
  {
    if (days < 0 || days > 1 || days * 4 !== Math.trunc(days * 4)) throw new Error('Charge au pas de 0,25 j, 1 j au plus.')
    if (isWeekend(date) || ctx.holidays.has(date)) throw new Error('Jour non ouvré : aucune charge possible.')

    const { rows: gr } = await tx.query<{ role_id: string }>(`select role_id from generic_resource where id = $1`, [
      resourceId,
    ])
    const roleId = gr[0]?.role_id
    if (!roleId) throw new Error('Ressource introuvable.')
    const { rows: cell } = await tx.query<{ prestation_id: string; days: number }>(
      `select prestation_id, days::float8 as days from planned_load
       where version_id = $1 and generic_resource_id = $2 and date = $3`,
      [versionId, resourceId, date],
    )
    const parts = new Map(cell.map((c) => [c.prestation_id, Math.round(c.days * 4)]))
    const labels = new Map<string, string>()
    let phaseId: string
    let moves: Map<string, number>

    if (prestationFilter) {
      const { rows } = await tx.query<{ phase_id: string; label: string }>(
        `select phase_id, label from prestation where id = $1`,
        [prestationFilter],
      )
      phaseId = rows[0].phase_id
      labels.set(prestationFilter, rows[0].label)
      const others = [...parts].filter(([id]) => id !== prestationFilter).reduce((s, [, q]) => s + q, 0)
      if (others + days * 4 > 4) throw new Error('Plus de 1 j ce jour-là pour cette ressource.')
      moves = new Map([[prestationFilter, days * 4 - (parts.get(prestationFilter) ?? 0)]])
      parts.set(prestationFilter, days * 4)
    } else {
      const { rows: ph } = await tx.query<{ id: string }>(
        `select ph.id from phase ph join plan_version v on v.project_id = ph.project_id
         where v.id = $1 and $2::date between ph.start_date and ph.end_date`,
        [versionId, date],
      )
      if (!ph[0]) throw new Error('Ce jour n’appartient à aucune phase.')
      phaseId = ph[0].id
      const { rows: lines } = await tx.query<{ id: string; label: string; line: number; planned: number }>(
        `select p.id, p.label, l.days::float8 as line,
           coalesce((select sum(pl.days) from planned_load pl join generic_resource g on g.id = pl.generic_resource_id
                     where pl.version_id = $1 and pl.prestation_id = p.id and g.role_id = $3), 0)::float8 as planned
         from load_line l join prestation p on p.id = l.prestation_id
         where l.version_id = $1 and p.phase_id = $2 and l.role_id = $3
         order by p.sort_order, p.label`,
        [versionId, phaseId, roleId],
      )
      if (lines.length === 0) throw new Error('Aucune ligne de charge pour ce rôle dans cette phase.')
      lines.forEach((l) => labels.set(l.id, l.label))
      const { rows: others } = await tx.query<{ id: string; label: string }>(
        `select id, label from prestation where id = any($1::uuid[])`,
        [[...parts.keys()]],
      )
      others.forEach((o) => labels.set(o.id, o.label))
      const r = imputeEdit({
        order: lines.map((l) => l.id),
        deficit: new Map(lines.map((l) => [l.id, Math.round((l.line - l.planned) * 4)])),
        parts,
        delta: days * 4 - [...parts.values()].reduce((a, b) => a + b, 0),
      })
      moves = r.moves
      for (const id of new Set([...parts.keys(), ...r.parts.keys()])) parts.set(id, r.parts.get(id) ?? 0)
    }

    for (const [id, q] of parts) {
      if (!moves.get(id)) continue
      await tx.query(
        `delete from planned_load where version_id = $1 and prestation_id = $2 and generic_resource_id = $3 and date = $4`,
        [versionId, id, resourceId, date],
      )
      if (q > 0) {
        await tx.query(
          `insert into planned_load (version_id, prestation_id, generic_resource_id, date, days) values ($1, $2, $3, $4, $5)`,
          [versionId, id, resourceId, date, q / 4],
        )
      }
    }
    await setAllocationStatus(tx, versionId, phaseId, roleId, 'manual', null)
    return [...moves]
      .filter(([, q]) => q !== 0)
      .map(([id, q]) => `${q > 0 ? '+' : '−'}${fmtQ(q)} → ${labels.get(id) ?? '?'}`)
      .join(', ')
  }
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
  return writeTx(async (tx) => {
    const ctx = await context(tx, versionId)
    if (days <= 0) throw new Error('Saisissez une charge pour créer la ressource.')
    const { rows: r } = await tx.query<{ label: string; rank: number }>(
      `select r.label, coalesce((select max(g.rank) from generic_resource g where g.project_id = $1 and g.role_id = r.id), 0) + 1 as rank
       from role r where r.id = $2`,
      [ctx.projectId, roleId],
    )
    if (!r[0]) throw new Error('Rôle introuvable.')
    const label = `${r[0].label} ${r[0].rank}`
    const { rows } = await tx.query<{ id: string }>(
      `insert into generic_resource (project_id, role_id, rank, label) values ($1, $2, $3, $4) returning id`,
      [ctx.projectId, roleId, r[0].rank, label],
    )
    const message = await applyPlannedCell(tx, ctx, versionId, rows[0].id, date, days, prestationFilter)
    return { id: rows[0].id, label, message }
  })
}

/** Jours d'absence d'une ressource générique : la répartition de son rôle est à refaire. */
export function setGenericAbsence(resourceId: string, days: number): Promise<void> {
  return writeTx(async (tx) => {
    await tx.query(`update generic_resource set absence_days = $2 where id = $1`, [resourceId, days])
    await tx.query(
      `update plan_allocation a set status = 'stale', updated_at = now()
       from generic_resource g, plan_version v
       where g.id = $1 and a.role_id = g.role_id and a.version_id = v.id and v.project_id = g.project_id
         and ${editableVersionSql('v')} and a.status = 'auto'`,
      [resourceId],
    )
  })
}

// ───────────── Collage (SPEC §4.6) ─────────────

export type PlannedSnapshot = {
  keys: { resourceId: string; date: IsoDate }[]
  rows: { prestation_id: string; generic_resource_id: string; date: IsoDate; days: number }[]
  /**
   * Couples phase × rôle dont le collage a changé l'état (avant → après) : l'annulation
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

const ROLLBACK = Symbol('aperçu')

/**
 * Colle des valeurs dans le calendrier du plan (brouillon) : chaque jour
 * modifié est une retouche à la main, imputée comme une saisie (SPEC §4.2).
 * Les fériés ne reçoivent rien (non reportés). `dryRun` : aperçu sans écrire.
 */
export async function pastePlannedCells(
  versionId: string,
  cells: { resourceId: string; date: IsoDate; days: number }[],
  prestationFilter: string | null,
  dryRun = false,
): Promise<PasteResult> {
  const run = async (tx: Transaction): Promise<PasteResult> => {
    const ctx = await context(tx, versionId)
    const keys = cells.map((c) => ({ resourceId: c.resourceId, date: c.date }))
    const { rows } = await tx.query<PlannedSnapshot['rows'][number]>(
      `select pl.prestation_id, pl.generic_resource_id, pl.date::text as date, pl.days::float8 as days
       from planned_load pl join (select unnest($2::uuid[]) as r, unnest($3::date[]) as d) t
         on pl.generic_resource_id = t.r and pl.date = t.d
       where pl.version_id = $1`,
      [versionId, keys.map((k) => k.resourceId), keys.map((k) => k.date)],
    )
    const readStatuses = async () =>
      (
        await tx.query<{ phase_id: string; role_id: string; status: string; strategy: string | null }>(
          `select phase_id, role_id, status, strategy from plan_allocation where version_id = $1`,
          [versionId],
        )
      ).rows
    const statusesBefore = await readStatuses()
    const { rows: names } = await tx.query<{ id: string; label: string }>(
      `select id, label from generic_resource where id = any($1::uuid[])`,
      [[...new Set(keys.map((k) => k.resourceId))]],
    )
    const label = new Map(names.map((n) => [n.id, n.label]))
    const current = (r: string, d: IsoDate) =>
      rows.filter((x) => x.generic_resource_id === r && x.date === d && (!prestationFilter || x.prestation_id === prestationFilter)).reduce((a, x) => a + x.days, 0)
    let changed = 0
    const missing: PasteResult['missing'] = []
    const gaps = new Map<string, number>()
    for (const c of cells) {
      if (ctx.holidays.has(c.date)) {
        if (c.days > 0) missing.push({ date: c.date, q: c.days, why: 'férié', who: label.get(c.resourceId) ?? '' })
        continue
      }
      const before = current(c.resourceId, c.date)
      if (Math.abs(before - c.days) < 0.001) continue
      await applyPlannedCell(tx, ctx, versionId, c.resourceId, c.date, c.days, prestationFilter)
      changed++
      gaps.set(c.resourceId, (gaps.get(c.resourceId) ?? 0) + c.days - before)
    }
    const total = [...gaps.values()].reduce((a, b) => a + b, 0)
    const prev = new Map(statusesBefore.map((x) => [`${x.phase_id}|${x.role_id}`, x]))
    const statuses: PlannedSnapshot['statuses'] = []
    for (const x of changed ? await readStatuses() : []) {
      const b = prev.get(`${x.phase_id}|${x.role_id}`)
      if (b?.status !== x.status)
        statuses.push({ phase_id: x.phase_id, role_id: x.role_id, before: b?.status ?? null, strategy: b?.strategy ?? null, after: x.status })
    }
    return {
      message: `${changed} cellule${changed > 1 ? 's' : ''} modifiée${changed > 1 ? 's' : ''} (${total >= 0 ? '+' : '−'}${fmtQ(Math.round(Math.abs(total) * 4))} j).`,
      changed,
      missing,
      gaps,
      snapshot: { keys, rows, statuses },
    }
  }
  if (!dryRun) return writeTx(run)
  const db = await getDb()
  let result: PasteResult | undefined
  try {
    await db.transaction(async (tx) => {
      result = await run(tx)
      throw ROLLBACK
    })
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  return result!
}

/** Annule un collage : remet les cellules telles qu'elles étaient. */
export function restorePlannedCells(versionId: string, snap: PlannedSnapshot): Promise<void> {
  return writeTx(async (tx) => {
    await context(tx, versionId)
    await tx.query(
      `delete from planned_load pl using (select unnest($2::uuid[]) as r, unnest($3::date[]) as d) t
       where pl.version_id = $1 and pl.generic_resource_id = t.r and pl.date = t.d`,
      [versionId, snap.keys.map((k) => k.resourceId), snap.keys.map((k) => k.date)],
    )
    if (snap.rows.length) {
      await tx.query(
        `insert into planned_load (version_id, prestation_id, generic_resource_id, date, days)
         select $1, unnest($2::uuid[]), unnest($3::uuid[]), unnest($4::date[]), unnest($5::numeric[])`,
        [versionId, snap.rows.map((r) => r.prestation_id), snap.rows.map((r) => r.generic_resource_id), snap.rows.map((r) => r.date), snap.rows.map((r) => r.days)],
      )
    }
    // États de répartition d'avant le collage, sauf si le couple a changé d'état depuis.
    for (const x of snap.statuses) {
      if (x.before === null) {
        await tx.query(`delete from plan_allocation where version_id = $1 and phase_id = $2 and role_id = $3 and status = $4`, [
          versionId,
          x.phase_id,
          x.role_id,
          x.after,
        ])
      } else {
        await tx.query(
          `update plan_allocation set status = $5, strategy = $6, updated_at = now()
           where version_id = $1 and phase_id = $2 and role_id = $3 and status = $4`,
          [versionId, x.phase_id, x.role_id, x.after, x.before, x.strategy],
        )
      }
    }
  })
}
