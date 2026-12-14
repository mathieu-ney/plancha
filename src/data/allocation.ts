/**
 * Plan de charge détaillé (SPEC §3.4, §4.2) : ressources génériques, charge
 * planifiée par jour, répartition automatique, réinitialisation et retouches.
 */
import type { Transaction } from '@electric-sql/pglite'
import { allocateLines, allocateLocal, type Strategy } from '../domain/allocation'
import { isWeekend, type IsoDate } from '../domain/dates'
import { holidaySet, workingDays } from '../domain/holidays'
import { imputeEdit } from '../domain/imputation'
import { getDb } from '../db/client'
import { select, writeTx } from './sql'
import { assertEditable } from './versionLock'

export type GenericResource = {
  id: string
  role_id: string
  rank: number
  label: string
}

export type PlannedLoad = { prestation_id: string; generic_resource_id: string; date: IsoDate; days: number }

/** Absence d'une ressource générique un jour donné (SPEC 1.5) : calculée, ou saisie « C » (manual). */
export type PlannedAbsence = { generic_resource_id: string; date: IsoDate; days: number; manual: boolean }

export type AllocationState = {
  phase_id: string
  role_id: string
  status: 'auto' | 'manual' | 'stale'
  strategy: Strategy | null
  /** Taux de congés retenu à la dernière répartition du couple (null : celui du projet). */
  leave_rate: number | null
}

export type PlanCalendarData = {
  resources: GenericResource[]
  loads: PlannedLoad[]
  absences: PlannedAbsence[]
  allocations: AllocationState[]
}

export async function getPlanCalendar(projectId: string, versionId: string): Promise<PlanCalendarData> {
  const [resources, loads, absences, allocations] = await Promise.all([
    select<GenericResource>(
      `select g.id, g.role_id, g.rank, g.label
       from generic_resource g join role r on r.id = g.role_id
       where g.project_id = $1 order by r.sort_order, g.rank`,
      [projectId],
    ),
    select<PlannedLoad>(
      `select prestation_id, generic_resource_id, date::text as date, days::float8 as days
       from planned_load where version_id = $1`,
      [versionId],
    ),
    select<PlannedAbsence>(
      `select generic_resource_id, date::text as date, days::float8 as days, manual
       from planned_absence where version_id = $1`,
      [versionId],
    ),
    select<AllocationState>(
      `select phase_id, role_id, status, strategy, leave_rate::float8 as leave_rate from plan_allocation where version_id = $1`,
      [versionId],
    ),
  ])
  return { resources, loads, absences, allocations }
}

// ───────────── Contexte commun ─────────────

type Ctx = {
  projectId: string
  status: 'draft' | 'saved'
  holidays: Set<IsoDate>
  projectDays: IsoDate[]
  /** Taux de congés du projet (3.2). */
  leaveRate: number
}

async function context(tx: Transaction, versionId: string, allowSaved = false): Promise<Ctx> {
  const { rows } = await tx.query<{ project_id: string; status: 'draft' | 'saved'; s: string; e: string; leave_rate: number }>(
    `select v.project_id, v.status, p.start_date::text as s, p.end_date::text as e, p.leave_rate::float8 as leave_rate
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
  return {
    projectId: v.project_id,
    status: v.status,
    holidays,
    projectDays: workingDays(v.s, v.e, holidays),
    leaveRate: v.leave_rate,
  }
}

async function setAllocationStatus(
  tx: Transaction,
  versionId: string,
  phaseId: string,
  roleId: string,
  status: 'auto' | 'manual',
  strategy: Strategy | null,
  leaveRate: number | null = null,
) {
  await tx.query(
    `insert into plan_allocation (version_id, phase_id, role_id, status, strategy, leave_rate) values ($1, $2, $3, $4, $5, $6)
     on conflict (version_id, phase_id, role_id)
     do update set status = excluded.status, strategy = coalesce(excluded.strategy, plan_allocation.strategy),
       leave_rate = coalesce(excluded.leave_rate, plan_allocation.leave_rate), updated_at = now()`,
    [versionId, phaseId, roleId, status, strategy, leaveRate],
  )
}

/** Taux de congés en vigueur pour un couple phase × rôle : celui de sa dernière répartition, sinon celui du projet. */
async function pairLeaveRate(tx: Transaction, ctx: Ctx, versionId: string, phaseId: string, roleId: string): Promise<number> {
  const { rows } = await tx.query<{ r: number | null }>(
    `select leave_rate::float8 as r from plan_allocation where version_id = $1 and phase_id = $2 and role_id = $3`,
    [versionId, phaseId, roleId],
  )
  return rows[0]?.r ?? ctx.leaveRate
}


/** Efface les absences (calculées et saisies) des ressources d'un rôle sur les dates d'une phase. */
async function clearPairAbsences(tx: Transaction, versionId: string, phaseId: string, roleId: string) {
  await tx.query(
    `delete from planned_absence a using generic_resource g, phase ph
     where a.version_id = $1 and ph.id = $2 and a.date between ph.start_date and ph.end_date
       and a.generic_resource_id = g.id and g.role_id = $3`,
    [versionId, phaseId, roleId],
  )
}

/** Ressource du rôle qui ne porte plus de charge dans la phase : ses absences de la phase disparaissent. */
async function dropIdleAbsences(tx: Transaction, versionId: string, phaseId: string, roleId: string) {
  await tx.query(
    `delete from planned_absence a using generic_resource g, phase ph
     where a.version_id = $1 and ph.id = $2 and a.date between ph.start_date and ph.end_date
       and a.generic_resource_id = g.id and g.role_id = $3
       and not exists (select 1 from planned_load pl where pl.version_id = $1 and pl.generic_resource_id = g.id
                       and pl.date between ph.start_date and ph.end_date)`,
    [versionId, phaseId, roleId],
  )
}

async function insertAbsences(
  tx: Transaction,
  versionId: string,
  rows: { resourceId: string; date: IsoDate; days: number; manual: boolean }[],
) {
  if (rows.length === 0) return
  await tx.query(
    `insert into planned_absence (version_id, generic_resource_id, date, days, manual)
     select $1, unnest($2::uuid[]), unnest($3::date[]), unnest($4::numeric[]), unnest($5::boolean[])
     on conflict (version_id, generic_resource_id, date) do update set days = excluded.days, manual = excluded.manual`,
    [versionId, rows.map((r) => r.resourceId), rows.map((r) => r.date), rows.map((r) => r.days), rows.map((r) => r.manual)],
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
  /** Taux de congés choisi pour cette répartition (absent : celui du couple, sinon du projet). */
  leaveRate?: number,
): Promise<SpreadResult> {
  const ctx = await context(tx, versionId, allowSaved)
  const rate = leaveRate ?? (await pairLeaveRate(tx, ctx, versionId, phaseId, roleId))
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
  const { rows: existing } = await tx.query<{ id: string; rank: number }>(
    `select id, rank from generic_resource where project_id = $1 and role_id = $2 order by rank`,
    [ctx.projectId, roleId],
  )

  // Les absences du couple sont toutes recalculées (congés saisis à la main compris, SPEC 1.5).
  const result = allocateLines({
    workingDays: workingDays(ph[0].s, ph[0].e, ctx.holidays),
    lines: lines.map((l) => ({ prestationId: l.prestation_id, days: l.days, strategy: l.strategy ?? pr[0].strategy })),
    leaveRate: rate,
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
  await clearPairAbsences(tx, versionId, phaseId, roleId)
  await insertAbsences(
    tx,
    versionId,
    result.absences.map((a) => ({ resourceId: idByRank.get(a.rank)!, date: a.date, days: a.days, manual: false })),
  )
  await setAllocationStatus(tx, versionId, phaseId, roleId, 'auto', pr[0].strategy, rate)
  return { resourceCount: result.resourceCount, days: lines.reduce((s, l) => s + l.days, 0) }
}

/** « Répartir » un couple phase × rôle du brouillon (écrase ses charges planifiées, décision 3). */
export function spreadPhaseRole(versionId: string, phaseId: string, roleId: string, leaveRate?: number): Promise<SpreadResult> {
  return writeTx((tx) => spreadInTx(tx, versionId, phaseId, roleId, false, leaveRate))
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
  /** `leaveRate` : taux de congés modifié pour le rôle → tout le couple phase × rôle est réparti à nouveau. */
  roles: { roleId: string; strategy: Strategy | null; leaveRate?: number }[],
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

    for (const { roleId, strategy, leaveRate } of roles) {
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
      const current = await pairLeaveRate(tx, ctx, versionId, phaseId, roleId)
      // Taux modifié : les absences concernent la ressource toutes prestations confondues, tout le couple est réparti.
      if (leaveRate !== undefined && Math.abs(leaveRate - current) > 1e-9) {
        await spreadInTx(tx, versionId, phaseId, roleId, false, leaveRate)
        continue
      }
      const { rows: existing } = await tx.query<{ id: string; rank: number }>(
        `select id, rank from generic_resource where project_id = $1 and role_id = $2 order by rank`,
        [ctx.projectId, roleId],
      )
      const rankOf = new Map(existing.map((g) => [g.id, g.rank]))
      const busy = new Map<number, Map<IsoDate, number>>()
      const settled = new Set<number>()
      const occupy = (rank: number, date: IsoDate, days: number) => {
        const m = busy.get(rank) ?? new Map<IsoDate, number>()
        m.set(date, (m.get(date) ?? 0) + days)
        busy.set(rank, m)
      }
      // Absences déjà posées dans la phase : elles occupent leurs jours.
      const { rows: absent } = await tx.query<{ generic_resource_id: string; date: string; days: number }>(
        `select a.generic_resource_id, a.date::text as date, a.days::float8 as days
         from planned_absence a join generic_resource g on g.id = a.generic_resource_id
         where a.version_id = $1 and g.role_id = $2 and a.date between $3 and $4`,
        [versionId, roleId, s, e],
      )
      for (const a of absent) {
        const rank = rankOf.get(a.generic_resource_id)
        if (rank === undefined) continue
        settled.add(rank)
        occupy(rank, a.date, a.days)
      }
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
        settled.add(rank)
        if (p.prestation_id === prestationId) {
          preferred.add(rank)
          continue
        }
        occupy(rank, p.date, p.days)
      }

      const result = allocateLocal({
        workingDays: wd,
        prestationId,
        days: line[0]?.days ?? 0,
        strategy: strategy ?? role[0].strategy,
        busy,
        preferred: [...preferred].sort((a, b) => a - b),
        existingTop: existing.reduce((m, g) => Math.max(m, g.rank), 0),
        leaveRate: current,
        settled,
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
      // Ressources arrivées dans la phase avec cette prestation : leurs absences calculées.
      await insertAbsences(
        tx,
        versionId,
        result.absences.map((a) => ({ resourceId: idByRank.get(a.rank)!, date: a.date, days: a.days, manual: false })),
      )
      await dropIdleAbsences(tx, versionId, phaseId, roleId)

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
  /** Taux de congés choisi par rôle (absent : celui du couple, sinon du projet). */
  leaveRates: { roleId: string; rate: number }[] = [],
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
        await spreadInTx(tx, versionId, p.phase_id, p.role_id, false, leaveRates.find((x) => x.roleId === p.role_id)?.rate)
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
  allocations: { phase_id: string; role_id: string; status: string; strategy: string | null; leave_rate: number | null }[]
  /** Absences des ressources des couples, sur les dates de leur phase. */
  absences: { generic_resource_id: string; date: IsoDate; days: number; manual: boolean }[]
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
    `select a.phase_id, a.role_id, a.status, a.strategy, a.leave_rate::float8 as leave_rate from plan_allocation a
     join (select unnest($2::uuid[]) as ph, unnest($3::uuid[]) as r) t on t.ph = a.phase_id and t.r = a.role_id
     where a.version_id = $1`,
    [versionId, phases, roles],
  )
  const { rows: absences } = await tx.query<SpreadSnapshot['absences'][number]>(
    `select distinct a.generic_resource_id, a.date::text as date, a.days::float8 as days, a.manual
     from planned_absence a join generic_resource g on g.id = a.generic_resource_id
     join (select unnest($2::uuid[]) as ph, unnest($3::uuid[]) as r) t on t.r = g.role_id
     join phase ph on ph.id = t.ph and a.date between ph.start_date and ph.end_date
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
  return { pairs, loads, allocations, absences, strategies: lines, resourceIds: res.map((r) => r.id) }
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
    await tx.query(`delete from planned_absence where version_id = $1`, [versionId])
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
      await clearPairAbsences(tx, versionId, p.phase_id, p.role_id)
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
    await insertAbsences(
      tx,
      versionId,
      snap.absences.map((a) => ({ resourceId: a.generic_resource_id, date: a.date, days: a.days, manual: a.manual })),
    )
    for (const a of snap.allocations) {
      await tx.query(
        `insert into plan_allocation (version_id, phase_id, role_id, status, strategy, leave_rate) values ($1, $2, $3, $4, $5, $6)`,
        [versionId, a.phase_id, a.role_id, a.status, a.strategy, a.leave_rate],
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
    // Plus aucune charge sur le couple : les absences de ses ressources dans la phase partent avec elle.
    await dropIdleAbsences(tx, versionId, phaseId, roleId)
    await setAllocationStatus(tx, versionId, phaseId, roleId, 'manual', null)
  })
}

// ───────────── Retouches à la main ─────────────

async function absenceOn(tx: Transaction, versionId: string, resourceId: string, date: IsoDate): Promise<number> {
  const { rows } = await tx.query<{ days: number }>(
    `select days::float8 as days from planned_absence where version_id = $1 and generic_resource_id = $2 and date = $3`,
    [versionId, resourceId, date],
  )
  return rows[0]?.days ?? 0
}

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
    const absent = await absenceOn(tx, versionId, resourceId, date)
    if (days > 1 - absent + 1e-9) {
      throw new Error(absent >= 1 ? 'Jour de congé : aucune charge possible.' : `Congé de ${fmtQ(absent * 4)} j ce jour-là : ${fmtQ((1 - absent) * 4)} j de charge au plus.`)
    }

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

// ───────────── Collage (SPEC §4.6) et congés saisis (SPEC 1.5) ─────────────

export type PlannedSnapshot = {
  keys: { resourceId: string; date: IsoDate }[]
  rows: { prestation_id: string; generic_resource_id: string; date: IsoDate; days: number }[]
  /** Absences des cellules avant l'opération. */
  absences: PlannedAbsence[]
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

/** Exécute `run` dans une transaction : écrite, ou annulée à la fin (aperçu). */
async function maybeDry<T>(run: (tx: Transaction) => Promise<T>, dryRun: boolean): Promise<T> {
  if (!dryRun) return writeTx(run)
  const db = await getDb()
  let result: T | undefined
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

/** État des cellules avant une opération (charge, absences, états de répartition), pour l'annuler. */
async function readCells(tx: Transaction, versionId: string, keys: { resourceId: string; date: IsoDate }[]) {
  const args = [versionId, keys.map((k) => k.resourceId), keys.map((k) => k.date)]
  const { rows } = await tx.query<PlannedSnapshot['rows'][number]>(
    `select pl.prestation_id, pl.generic_resource_id, pl.date::text as date, pl.days::float8 as days
     from planned_load pl join (select unnest($2::uuid[]) as r, unnest($3::date[]) as d) t
       on pl.generic_resource_id = t.r and pl.date = t.d
     where pl.version_id = $1`,
    args,
  )
  const { rows: absences } = await tx.query<PlannedAbsence>(
    `select a.generic_resource_id, a.date::text as date, a.days::float8 as days, a.manual
     from planned_absence a join (select unnest($2::uuid[]) as r, unnest($3::date[]) as d) t
       on a.generic_resource_id = t.r and a.date = t.d
     where a.version_id = $1`,
    args,
  )
  return { rows, absences }
}

async function readStatuses(tx: Transaction, versionId: string) {
  return (
    await tx.query<{ phase_id: string; role_id: string; status: string; strategy: string | null }>(
      `select phase_id, role_id, status, strategy from plan_allocation where version_id = $1`,
      [versionId],
    )
  ).rows
}

/** Couples dont l'état a changé pendant l'opération (pour le remettre à l'annulation). */
function changedStatuses(
  before: Awaited<ReturnType<typeof readStatuses>>,
  after: Awaited<ReturnType<typeof readStatuses>>,
): PlannedSnapshot['statuses'] {
  const prev = new Map(before.map((x) => [`${x.phase_id}|${x.role_id}`, x]))
  const out: PlannedSnapshot['statuses'] = []
  for (const x of after) {
    const b = prev.get(`${x.phase_id}|${x.role_id}`)
    if (b?.status !== x.status)
      out.push({ phase_id: x.phase_id, role_id: x.role_id, before: b?.status ?? null, strategy: b?.strategy ?? null, after: x.status })
  }
  return out
}

async function resourceLabels(tx: Transaction, ids: string[]) {
  const { rows } = await tx.query<{ id: string; label: string }>(`select id, label from generic_resource where id = any($1::uuid[])`, [
    [...new Set(ids)],
  ])
  return new Map(rows.map((n) => [n.id, n.label]))
}

/**
 * Colle des valeurs dans le calendrier du plan (brouillon) : chaque jour
 * modifié est une retouche à la main, imputée comme une saisie (SPEC §4.2).
 * Les fériés ne reçoivent rien (non reportés) ; un jour de congé reçoit au plus
 * 1 − congé. `clearAbsences` (Suppr) retire aussi les congés des cellules.
 * `dryRun` : aperçu sans écrire.
 */
export async function pastePlannedCells(
  versionId: string,
  cells: { resourceId: string; date: IsoDate; days: number }[],
  prestationFilter: string | null,
  dryRun = false,
  opts: { clearAbsences?: boolean } = {},
): Promise<PasteResult> {
  return maybeDry(async (tx) => {
    const ctx = await context(tx, versionId)
    const keys = cells.map((c) => ({ resourceId: c.resourceId, date: c.date }))
    const { rows, absences } = await readCells(tx, versionId, keys)
    const statusesBefore = await readStatuses(tx, versionId)
    const label = await resourceLabels(tx, keys.map((k) => k.resourceId))
    const absent = new Map(absences.map((a) => [`${a.generic_resource_id}|${a.date}`, a.days]))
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
      let off = absent.get(`${c.resourceId}|${c.date}`) ?? 0
      let touched = false
      if (opts.clearAbsences && off > 0) {
        await tx.query(`delete from planned_absence where version_id = $1 and generic_resource_id = $2 and date = $3`, [
          versionId,
          c.resourceId,
          c.date,
        ])
        off = 0
        touched = true
      }
      const before = current(c.resourceId, c.date)
      const others = [...rows]
        .filter((x) => x.generic_resource_id === c.resourceId && x.date === c.date && prestationFilter && x.prestation_id !== prestationFilter)
        .reduce((a, x) => a + x.days, 0)
      const room = Math.max(0, 1 - off - others)
      const value = Math.min(c.days, room)
      if (value < c.days) missing.push({ date: c.date, q: c.days - value, why: 'congé', who: label.get(c.resourceId) ?? '' })
      if (Math.abs(before - value) >= 0.001) {
        await applyPlannedCell(tx, ctx, versionId, c.resourceId, c.date, value, prestationFilter)
        touched = true
        gaps.set(c.resourceId, (gaps.get(c.resourceId) ?? 0) + value - before)
      }
      if (touched) changed++
    }
    const total = [...gaps.values()].reduce((a, b) => a + b, 0)
    const statuses = changed ? changedStatuses(statusesBefore, await readStatuses(tx, versionId)) : []
    return {
      message: `${changed} cellule${changed > 1 ? 's' : ''} modifiée${changed > 1 ? 's' : ''} (${total >= 0 ? '+' : '−'}${fmtQ(Math.round(Math.abs(total) * 4))} j).`,
      changed,
      missing,
      gaps,
      snapshot: { keys, rows, absences, statuses },
    }
  }, dryRun)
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
  if (days < 0 || days > 1 || days * 4 !== Math.trunc(days * 4)) throw new Error('Congé au pas de 0,25 j, 1 j au plus.')
  return maybeDry(async (tx) => {
    const ctx = await context(tx, versionId)
    const keys = cells.map((c) => ({ resourceId: c.resourceId, date: c.date }))
    const { rows, absences } = await readCells(tx, versionId, keys)
    const statusesBefore = await readStatuses(tx, versionId)
    const label = await resourceLabels(tx, keys.map((k) => k.resourceId))
    const absent = new Map(absences.map((a) => [`${a.generic_resource_id}|${a.date}`, a]))
    let changed = 0
    const missing: PasteResult['missing'] = []
    const gaps = new Map<string, number>()
    // Charge retirée, par prestation (en quarts de jour).
    const removed = new Map<string, number>()
    for (const c of cells) {
      if (isWeekend(c.date) || ctx.holidays.has(c.date)) {
        if (days > 0) missing.push({ date: c.date, q: days, why: 'férié', who: label.get(c.resourceId) ?? '' })
        continue
      }
      const prev = absent.get(`${c.resourceId}|${c.date}`)
      if (Math.abs((prev?.days ?? 0) - days) < 0.001 && (days === 0 || prev?.manual)) continue
      if (days > 0) {
        await insertAbsences(tx, versionId, [{ resourceId: c.resourceId, date: c.date, days, manual: true }])
      } else {
        await tx.query(`delete from planned_absence where version_id = $1 and generic_resource_id = $2 and date = $3`, [
          versionId,
          c.resourceId,
          c.date,
        ])
      }
      changed++
      const parts = rows.filter((x) => x.generic_resource_id === c.resourceId && x.date === c.date)
      const load = parts.reduce((a, x) => a + x.days, 0)
      if (load > 1 - days + 1e-9) {
        await applyPlannedCell(tx, ctx, versionId, c.resourceId, c.date, 1 - days, null)
        gaps.set(c.resourceId, (gaps.get(c.resourceId) ?? 0) - (load - (1 - days)))
        const { rows: after } = await tx.query<{ prestation_id: string; days: number }>(
          `select prestation_id, days::float8 as days from planned_load where version_id = $1 and generic_resource_id = $2 and date = $3`,
          [versionId, c.resourceId, c.date],
        )
        for (const p of parts) {
          const left = after.find((x) => x.prestation_id === p.prestation_id)?.days ?? 0
          const q = Math.round((p.days - left) * 4)
          if (q > 0) removed.set(p.prestation_id, (removed.get(p.prestation_id) ?? 0) + q)
        }
      }
    }
    const statuses = changed ? changedStatuses(statusesBefore, await readStatuses(tx, versionId)) : []
    let message =
      days >= 1
        ? `${changed} jour${changed > 1 ? 's' : ''} de congé saisi${changed > 1 ? 's' : ''}.`
        : days > 0
        ? `Congé de ${fmtQ(days * 4)} j saisi sur ${changed} jour${changed > 1 ? 's' : ''}.`
        : `${changed} congé${changed > 1 ? 's' : ''} retiré${changed > 1 ? 's' : ''}.`
    if (removed.size) {
      const { rows: names } = await tx.query<{ id: string; label: string }>(`select id, label from prestation where id = any($1::uuid[])`, [
        [...removed.keys()],
      ])
      const name = new Map(names.map((n) => [n.id, n.label]))
      message += ` ${[...removed].map(([id, q]) => `${fmtQ(q)} j de ${name.get(id) ?? '?'}`).join(', ')} retiré${[...removed.values()].reduce((a, b) => a + b, 0) > 4 ? 's' : ''} : à replacer.`
    }
    return { message, changed, missing, gaps, snapshot: { keys, rows, absences, statuses } }
  }, dryRun)
}

/** Annule un collage ou une saisie de congés : remet les cellules telles qu'elles étaient. */
export function restorePlannedCells(versionId: string, snap: PlannedSnapshot): Promise<void> {
  return writeTx(async (tx) => {
    await context(tx, versionId)
    const args = [versionId, snap.keys.map((k) => k.resourceId), snap.keys.map((k) => k.date)]
    await tx.query(
      `delete from planned_load pl using (select unnest($2::uuid[]) as r, unnest($3::date[]) as d) t
       where pl.version_id = $1 and pl.generic_resource_id = t.r and pl.date = t.d`,
      args,
    )
    await tx.query(
      `delete from planned_absence a using (select unnest($2::uuid[]) as r, unnest($3::date[]) as d) t
       where a.version_id = $1 and a.generic_resource_id = t.r and a.date = t.d`,
      args,
    )
    if (snap.rows.length) {
      await tx.query(
        `insert into planned_load (version_id, prestation_id, generic_resource_id, date, days)
         select $1, unnest($2::uuid[]), unnest($3::uuid[]), unnest($4::date[]), unnest($5::numeric[])`,
        [versionId, snap.rows.map((r) => r.prestation_id), snap.rows.map((r) => r.generic_resource_id), snap.rows.map((r) => r.date), snap.rows.map((r) => r.days)],
      )
    }
    await insertAbsences(
      tx,
      versionId,
      (snap.absences ?? []).map((a) => ({ resourceId: a.generic_resource_id, date: a.date, days: a.days, manual: a.manual })),
    )
    // États de répartition d'avant, sauf si le couple a changé d'état depuis.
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
