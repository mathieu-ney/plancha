/**
 * Plan de charge versionné (SPEC §3.3, §3.4) : versions, prestations, budgets,
 * lignes de charge, coûts hors équipe budgétés.
 *
 * Une prestation appartient au projet et figure dans toutes les versions (à 0
 * quand une version n'a rien pour elle). Elle ne se supprime que si rien n'a été
 * engagé dessus ; sinon on l'« arrête » (tout à 0 dans le brouillon). Un coût hors
 * équipe est présent dans une version quand il y a un montant. Le brouillon est
 * modifiable, ainsi que la version de référence tant que le projet n’a ni staffing
 * ni réalisé (domain/versionLock).
 */
import type { Transaction } from '@electric-sql/pglite'
import { getDb } from '../db/client'
import type { ExtraCostLine, VersionContent } from '../domain/planTable'
import { lineKey } from '../domain/planTable'
import type { Strategy } from '../domain/allocation'
import { versionEditState, type VersionEditState } from '../domain/versionLock'
import { select, writeTx } from './sql'
import { assertEditable, isLatestSql, projectStartedSql } from './versionLock'

export type PlanVersion = {
  id: string
  project_id: string
  number: number
  status: 'draft' | 'saved'
  saved_at: string | null
  label: string
  /** Modifiable ou figée (SPEC §3.4). */
  edit_state: VersionEditState
}

export type PrestationInfo = { id: string; phase_id: string; label: string; sort_order: number }

export async function listVersions(projectId: string): Promise<PlanVersion[]> {
  const rows = await select<Omit<PlanVersion, 'edit_state'> & { is_latest: boolean; started: boolean }>(
    `select v.id, v.project_id, v.number, v.status, v.saved_at::text as saved_at, v.label,
            ${isLatestSql('v')} as is_latest, ${projectStartedSql('v.project_id')} as started
     from plan_version v where v.project_id = $1 order by v.number`,
    [projectId],
  )
  return rows.map(({ is_latest, started, ...v }) => ({
    ...v,
    edit_state: versionEditState({ status: v.status, isLatest: is_latest, projectStarted: started }),
  }))
}

/** Toutes les prestations du projet (non versionnées). */
export function listPrestations(projectId: string): Promise<PrestationInfo[]> {
  return select<PrestationInfo>(
    `select id, phase_id, label, sort_order from prestation where project_id = $1 order by sort_order, label`,
    [projectId],
  )
}

export async function getVersionContent(versionId: string): Promise<VersionContent> {
  const [budgets, lines, extra] = await Promise.all([
    select<{ prestation_id: string; amount: number }>(
      `select prestation_id, amount::float8 as amount from prestation_budget where version_id = $1`,
      [versionId],
    ),
    select<{ prestation_id: string; role_id: string; days: number; strategy: Strategy | null }>(
      `select prestation_id, role_id, days::float8 as days, strategy from load_line where version_id = $1`,
      [versionId],
    ),
    select<ExtraCostLine>(
      `select e.id, e.prestation_id, e.label, e.category, b.amount::float8 as amount
       from extra_cost_budget b join extra_cost e on e.id = b.extra_cost_id
       where b.version_id = $1 order by e.label`,
      [versionId],
    ),
  ])
  return {
    budgets: new Map(budgets.map((b) => [b.prestation_id, b.amount])),
    lines: new Map(lines.map((l) => [lineKey(l.prestation_id, l.role_id), l.days])),
    strategies: new Map(lines.filter((l) => l.strategy).map((l) => [lineKey(l.prestation_id, l.role_id), l.strategy!])),
    extraCosts: extra,
  }
}

/** Refuse ce qui n’a de sens que sur le brouillon (enregistrer, abandonner). */
async function assertDraft(tx: Transaction, versionId: string): Promise<void> {
  const { rows } = await tx.query<{ status: string }>(`select status from plan_version where id = $1`, [versionId])
  if (rows[0]?.status !== 'draft') throw new Error('Cette version n’est pas un brouillon.')
}

/** Marque « à refaire » la répartition phase × rôle de la version modifiée (lignes changées). */
async function markStale(tx: Transaction, versionId: string, prestationId: string, roleId?: string) {
  await tx.query(
    `update plan_allocation set status = 'stale', updated_at = now()
     where version_id = $1 and phase_id = (select phase_id from prestation where id = $2)
       and ($3::uuid is null or role_id = $3)`,
    [versionId, prestationId, roleId ?? null],
  )
}

// ───────────── Versions ─────────────

/** « Nouvelle version » : brouillon copié de la dernière version enregistrée (décision 4). */
export function createDraftVersion(projectId: string): Promise<string> {
  return writeTx(async (tx) => {
    const { rows: drafts } = await tx.query(`select 1 from plan_version where project_id = $1 and status = 'draft'`, [
      projectId,
    ])
    if (drafts.length) throw new Error('Un brouillon existe déjà.')
    const { rows } = await tx.query<{ id: string; number: number }>(
      `select id, number from plan_version where project_id = $1 order by number desc limit 1`,
      [projectId],
    )
    const ref = rows[0]
    const { rows: created } = await tx.query<{ id: string }>(
      `insert into plan_version (project_id, number, status) values ($1, $2, 'draft') returning id`,
      [projectId, (ref?.number ?? 0) + 1],
    )
    const id = created[0].id
    if (ref) {
      const copies = [
        `insert into prestation_budget (version_id, prestation_id, amount)
         select $2, prestation_id, amount from prestation_budget where version_id = $1`,
        `insert into load_line (version_id, prestation_id, role_id, days, strategy)
         select $2, prestation_id, role_id, days, strategy from load_line where version_id = $1`,
        `insert into extra_cost_budget (version_id, extra_cost_id, amount)
         select $2, extra_cost_id, amount from extra_cost_budget where version_id = $1`,
        `insert into plan_allocation (version_id, phase_id, role_id, status, strategy, leave_rate)
         select $2, phase_id, role_id, status, strategy, leave_rate from plan_allocation where version_id = $1`,
        `insert into planned_load (version_id, prestation_id, generic_resource_id, date, days)
         select $2, prestation_id, generic_resource_id, date, days from planned_load where version_id = $1`,
        `insert into planned_absence (version_id, generic_resource_id, date, days, manual)
         select $2, generic_resource_id, date, days, manual from planned_absence where version_id = $1`,
      ]
      for (const sql of copies) await tx.query(sql, [ref.id, id])
    }
    return id
  })
}

/** « Enregistrer la version » : le brouillon devient la version de référence. */
export function saveVersion(versionId: string, label: string): Promise<void> {
  return writeTx(async (tx) => {
    await assertDraft(tx, versionId)
    await tx.query(`update plan_version set status = 'saved', saved_at = now(), label = $2 where id = $1`, [
      versionId,
      label.trim(),
    ])
  })
}

export function setVersionLabel(versionId: string, label: string): Promise<void> {
  return writeTx(async (tx) => {
    await tx.query(`update plan_version set label = $2 where id = $1`, [versionId, label.trim()])
  })
}

/**
 * Abandonne le brouillon (seulement s'il existe une version enregistrée).
 * Les prestations et coûts créés dans ce brouillon seulement sont supprimés.
 */
export function discardDraft(versionId: string): Promise<void> {
  return writeTx(async (tx) => {
    await assertDraft(tx, versionId)
    const { rows } = await tx.query<{ project_id: string }>(
      `select project_id from plan_version v where id = $1
         and exists (select 1 from plan_version s where s.project_id = v.project_id and s.status = 'saved')`,
      [versionId],
    )
    if (!rows[0]) throw new Error('Aucune version enregistrée : le brouillon ne peut pas être abandonné.')
    await tx.query(`delete from plan_version where id = $1`, [versionId])
    await purgeOrphans(tx, rows[0].project_id)
  })
}

/** Supprime prestations et coûts hors équipe présents dans aucune version et sans staffing ni réalisé. */
async function purgeOrphans(tx: Transaction, projectId: string) {
  await tx.query(
    `delete from extra_cost e using prestation p
     where e.prestation_id = p.id and p.project_id = $1
       and not exists (select 1 from extra_cost_budget b where b.extra_cost_id = e.id)
       and not exists (select 1 from extra_cost_actual a where a.extra_cost_id = e.id)`,
    [projectId],
  )
  await tx.query(
    `delete from prestation p where p.project_id = $1
       and not exists (select 1 from prestation_budget b where b.prestation_id = p.id)
       and not exists (select 1 from staffed_load s where s.prestation_id = p.id)
       and not exists (select 1 from actual_load a where a.prestation_id = p.id)
       and not exists (select 1 from extra_cost e where e.prestation_id = p.id)`,
    [projectId],
  )
}

// ───────────── Prestations et budgets ─────────────

export function addPrestation(versionId: string, phaseId: string, label: string): Promise<string> {
  return writeTx(async (tx) => {
    await assertEditable(tx, versionId)
    const { rows } = await tx.query<{ id: string }>(
      `insert into prestation (project_id, phase_id, label, sort_order)
       select project_id, $2, $3, coalesce((select max(sort_order) from prestation where phase_id = $2), 0) + 1
       from plan_version where id = $1 returning id`,
      [versionId, phaseId, label.trim()],
    )
    await tx.query(`insert into prestation_budget (version_id, prestation_id, amount) values ($1, $2, 0)`, [
      versionId,
      rows[0].id,
    ])
    return rows[0].id
  })
}

/** Libellé et phase d'une prestation (non versionnés : valent pour toutes les versions). */
export function updatePrestation(
  versionId: string,
  id: string,
  patch: { label?: string; phase_id?: string },
): Promise<void> {
  return writeTx(async (tx) => {
    await assertEditable(tx, versionId)
    await updatePrestationTx(tx, versionId, id, patch)
  })
}

async function updatePrestationTx(tx: Transaction, versionId: string, id: string, patch: { label?: string; phase_id?: string }) {
  if (patch.phase_id) await markStale(tx, versionId, id)
  await tx.query(`update prestation set label = coalesce($2, label), phase_id = coalesce($3, phase_id) where id = $1`, [
    id,
    patch.label?.trim() ?? null,
    patch.phase_id ?? null,
  ])
  if (patch.phase_id) await markStale(tx, versionId, id)
}

/** Modifications d'une prestation saisies dans sa fenêtre d'édition : seules les valeurs changées y figurent. */
export type PrestationEdits = {
  label?: string
  phase_id?: string
  budget?: number
  /** Jours par rôle (0 supprime la ligne). */
  loads?: Record<string, number>
  costs?: {
    added: { label: string; amount: number }[]
    updated: { id: string; label?: string; amount?: number }[]
    removed: string[]
  }
}

/** Enregistre en une seule transaction toutes les modifications d'une prestation. */
export function savePrestation(versionId: string, id: string, edits: PrestationEdits): Promise<void> {
  return writeTx(async (tx) => {
    await assertEditable(tx, versionId)
    if (edits.label !== undefined || edits.phase_id !== undefined)
      await updatePrestationTx(tx, versionId, id, { label: edits.label, phase_id: edits.phase_id })
    if (edits.budget !== undefined) await setPrestationBudgetTx(tx, versionId, id, edits.budget)
    for (const [roleId, days] of Object.entries(edits.loads ?? {})) await setLoadLineTx(tx, versionId, id, roleId, days)
    for (const c of edits.costs?.added ?? []) await addExtraCostTx(tx, versionId, id, c.label, c.amount)
    for (const c of edits.costs?.updated ?? []) await updateExtraCostTx(tx, versionId, c.id, c)
    for (const costId of edits.costs?.removed ?? []) await removeExtraCostTx(tx, versionId, costId)
  })
}

export function movePrestation(versionId: string, id: string, direction: -1 | 1): Promise<void> {
  return writeTx(async (tx) => {
    await assertEditable(tx, versionId)
    const { rows } = await tx.query<{ id: string }>(
      `select id from prestation where phase_id = (select phase_id from prestation where id = $1)
       order by sort_order, label`,
      [id],
    )
    const i = rows.findIndex((r) => r.id === id)
    const j = i + direction
    if (i < 0 || j < 0 || j >= rows.length) return
    ;[rows[i], rows[j]] = [rows[j], rows[i]]
    for (let k = 0; k < rows.length; k++) {
      await tx.query(`update prestation set sort_order = $2 where id = $1`, [rows[k].id, k + 1])
    }
  })
}

export function setPrestationBudget(versionId: string, prestationId: string, amount: number): Promise<void> {
  return writeTx(async (tx) => {
    await assertEditable(tx, versionId)
    await setPrestationBudgetTx(tx, versionId, prestationId, amount)
  })
}

async function setPrestationBudgetTx(tx: Transaction, versionId: string, prestationId: string, amount: number) {
  await tx.query(
    `insert into prestation_budget (version_id, prestation_id, amount) values ($1, $2, $3)
     on conflict (version_id, prestation_id) do update set amount = excluded.amount`,
    [versionId, prestationId, amount],
  )
}

// ───────────── Supprimer / arrêter une prestation ─────────────

/**
 * Ce qui a été engagé sur une prestation : ses chiffres dans les versions enregistrées,
 * le staffing et le réalisé. Le brouillon n'en fait pas partie (espace de travail).
 */
export type PrestationUsage = {
  saved: { number: number; budget: number; days: number; costs: number }[]
  staffedDays: number
  actualDays: number
  actualCosts: number
}

async function prestationUsageTx(tx: Transaction, prestationId: string): Promise<PrestationUsage> {
  const { rows: saved } = await tx.query<{ number: number; budget: number; days: number; costs: number }>(
    `select v.number,
       coalesce((select amount from prestation_budget b where b.version_id = v.id and b.prestation_id = $1), 0)::float8 as budget,
       coalesce((select sum(days) from load_line l where l.version_id = v.id and l.prestation_id = $1), 0)::float8 as days,
       coalesce((select sum(cb.amount) from extra_cost_budget cb join extra_cost e on e.id = cb.extra_cost_id
                 where cb.version_id = v.id and e.prestation_id = $1), 0)::float8 as costs
     from plan_version v
     where v.status = 'saved' and v.project_id = (select project_id from prestation where id = $1)
     order by v.number`,
    [prestationId],
  )
  const { rows } = await tx.query<{ staffed: number; actual: number; costs: number }>(
    `select
       coalesce((select sum(days) from staffed_load where prestation_id = $1), 0)::float8 as staffed,
       coalesce((select sum(days) from actual_load where prestation_id = $1), 0)::float8 as actual,
       coalesce((select sum(a.amount) from extra_cost_actual a join extra_cost e on e.id = a.extra_cost_id
                 where e.prestation_id = $1), 0)::float8 as costs`,
    [prestationId],
  )
  return {
    saved: saved.filter((s) => s.budget || s.days || s.costs),
    staffedDays: rows[0]?.staffed ?? 0,
    actualDays: rows[0]?.actual ?? 0,
    actualCosts: rows[0]?.costs ?? 0,
  }
}

/** Lecture seule : pas de notification de changement (writeTx relancerait les requêtes de l'écran). */
export async function getPrestationUsage(prestationId: string): Promise<PrestationUsage> {
  const db = await getDb()
  return db.transaction((tx) => prestationUsageTx(tx, prestationId))
}

/** Une prestation ne peut être supprimée que si rien n'a été engagé dessus. */
export const canDeletePrestation = (u: PrestationUsage) =>
  u.saved.length === 0 && u.staffedDays === 0 && u.actualDays === 0 && u.actualCosts === 0

/** Supprime la prestation du projet, si rien n'a été engagé dessus (le brouillon est effacé avec elle). */
export function deletePrestation(versionId: string, prestationId: string): Promise<void> {
  return writeTx(async (tx) => {
    await assertEditable(tx, versionId)
    if (!canDeletePrestation(await prestationUsageTx(tx, prestationId)))
      throw new Error('Cette prestation porte des chiffres dans une version enregistrée, du staffing ou du réalisé : arrêtez-la plutôt.')
    await markStale(tx, versionId, prestationId)
    await tx.query(`delete from prestation where id = $1`, [prestationId])
  })
}

/**
 * « Arrêter » la prestation dans le brouillon : charge (et charge planifiée), coûts hors
 * équipe et budget à 0. Elle reste dans le projet ; staffing et réalisé ne sont pas touchés.
 */
export function stopPrestation(versionId: string, prestationId: string): Promise<void> {
  return writeTx(async (tx) => {
    await assertEditable(tx, versionId)
    await markStale(tx, versionId, prestationId)
    await tx.query(`delete from load_line where version_id = $1 and prestation_id = $2`, [versionId, prestationId])
    await tx.query(`delete from planned_load where version_id = $1 and prestation_id = $2`, [versionId, prestationId])
    await tx.query(
      `delete from extra_cost_budget where version_id = $1
         and extra_cost_id in (select id from extra_cost where prestation_id = $2)`,
      [versionId, prestationId],
    )
    await setPrestationBudgetTx(tx, versionId, prestationId, 0)
    const { rows } = await tx.query<{ project_id: string }>(`select project_id from prestation where id = $1`, [prestationId])
    if (rows[0]) await purgeOrphans(tx, rows[0].project_id)
  })
}

// ───────────── Lignes de charge ─────────────

/** « 25 j de Dev sur la prestation X » ; 0 supprime la ligne. */
export function setLoadLine(versionId: string, prestationId: string, roleId: string, days: number): Promise<void> {
  return writeTx(async (tx) => {
    await assertEditable(tx, versionId)
    await setLoadLineTx(tx, versionId, prestationId, roleId, days)
  })
}

async function setLoadLineTx(tx: Transaction, versionId: string, prestationId: string, roleId: string, days: number) {
  if (days <= 0) {
    await tx.query(`delete from load_line where version_id = $1 and prestation_id = $2 and role_id = $3`, [
      versionId,
      prestationId,
      roleId,
    ])
  } else {
    await tx.query(
      `insert into load_line (version_id, prestation_id, role_id, days) values ($1, $2, $3, $4)
       on conflict (version_id, prestation_id, role_id) do update set days = excluded.days`,
      [versionId, prestationId, roleId, days],
    )
  }
  await markStale(tx, versionId, prestationId, roleId)
}

/**
 * Mode de répartition d'une ligne de charge (null : celui du rôle dans le projet).
 * La répartition du couple phase × rôle passe « à refaire ».
 */
export function setLoadLineStrategy(versionId: string, prestationId: string, roleId: string, strategy: Strategy | null): Promise<void> {
  return writeTx(async (tx) => {
    await assertEditable(tx, versionId)
    await tx.query(
      `update load_line set strategy = $4 where version_id = $1 and prestation_id = $2 and role_id = $3`,
      [versionId, prestationId, roleId, strategy],
    )
    await markStale(tx, versionId, prestationId, roleId)
  })
}

// ───────────── Coûts hors équipe budgétés ─────────────

export function addExtraCost(versionId: string, prestationId: string, label: string, amount = 0): Promise<void> {
  return writeTx(async (tx) => {
    await assertEditable(tx, versionId)
    await addExtraCostTx(tx, versionId, prestationId, label, amount)
  })
}

async function addExtraCostTx(tx: Transaction, versionId: string, prestationId: string, label: string, amount: number) {
  const { rows } = await tx.query<{ id: string }>(
    `insert into extra_cost (prestation_id, label) values ($1, $2) returning id`,
    [prestationId, label.trim()],
  )
  await tx.query(`insert into extra_cost_budget (version_id, extra_cost_id, amount) values ($1, $2, $3)`, [
    versionId,
    rows[0].id,
    amount,
  ])
}

export function updateExtraCost(
  versionId: string,
  id: string,
  patch: { label?: string; amount?: number },
): Promise<void> {
  return writeTx(async (tx) => {
    await assertEditable(tx, versionId)
    await updateExtraCostTx(tx, versionId, id, patch)
  })
}

async function updateExtraCostTx(tx: Transaction, versionId: string, id: string, patch: { label?: string; amount?: number }) {
  if (patch.label !== undefined) await tx.query(`update extra_cost set label = $2 where id = $1`, [id, patch.label.trim()])
  if (patch.amount !== undefined) {
    await tx.query(
      `insert into extra_cost_budget (version_id, extra_cost_id, amount) values ($1, $2, $3)
       on conflict (version_id, extra_cost_id) do update set amount = excluded.amount`,
      [versionId, id, patch.amount],
    )
  }
}

export function removeExtraCostFromVersion(versionId: string, id: string): Promise<void> {
  return writeTx(async (tx) => {
    await assertEditable(tx, versionId)
    await removeExtraCostTx(tx, versionId, id)
  })
}

async function removeExtraCostTx(tx: Transaction, versionId: string, id: string) {
  await tx.query(`delete from extra_cost_budget where version_id = $1 and extra_cost_id = $2`, [versionId, id])
  const { rows } = await tx.query<{ project_id: string }>(
    `select p.project_id from extra_cost e join prestation p on p.id = e.prestation_id where e.id = $1`,
    [id],
  )
  if (rows[0]) await purgeOrphans(tx, rows[0].project_id)
}
