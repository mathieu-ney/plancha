/**
 * Staffing (SPEC §3.4, §4.4) : charges staffées des personnes nommées,
 * état unique non versionné, enregistré à chaque modification et comparé à la
 * version de référence du plan (la dernière enregistrée).
 *
 * Les écritures chargent le projet en mémoire (StaffingState), y appliquent la
 * commande pure de src/domain/staffingModel.ts (blocage fériés et congés,
 * imputation par prestation, couverture des ressources génériques), puis
 * réécrivent les journées touchées.
 */
import type { Transaction } from '@electric-sql/pglite'
import { getDb } from '../db/client'
import { mondayOf, todayIso, type IsoDate } from '../domain/dates'
import * as cmd from '../domain/staffingModel'
import {
  StaffingModel,
  type LeaveMovePlan,
  type LeaveMoveTarget,
  type LeaveSnapshot,
  type StaffedChanges,
  type StaffedLeaveResult,
  type StaffedLoad,
  type StaffedPasteResult,
  type StaffedSnapshot,
  type StaffingState,
  type TimeOffChanges,
} from '../domain/staffingModel'
import type { PlanVersion } from './plan'
import { select, writeTx } from './sql'

export type { LeaveMovePlan, LeaveMoveTarget, LeaveSnapshot, StaffedLeaveResult, StaffedLoad, StaffedPasteResult, StaffedSnapshot }

export type StaffingData = {
  /** Version de référence : la dernière enregistrée (aucune tant qu'aucune version n'est enregistrée). */
  reference: PlanVersion | null
  /** Prestations présentes dans la version de référence. */
  prestationIds: string[]
  lines: { prestation_id: string; role_id: string; days: number }[]
  resources: { id: string; role_id: string; rank: number; label: string }[]
  planned: { prestation_id: string; generic_resource_id: string; date: IsoDate; days: number }[]
  staffed: StaffedLoad[]
  timeOff: { person_id: string; date: IsoDate; days: number }[]
  /** Charge staffée des membres sur leurs autres projets, par jour. */
  elsewhere: { person_id: string; date: IsoDate; days: number }[]
  /** Réalisé saisi (semaines saisies) et état des semaines (SPEC §3.5, 1.6). */
  actual: { person_id: string; prestation_id: string; date: IsoDate; days: number }[]
  /** Semaines saisies (le réalisé y fait foi). */
  weeks: { person_id: string; week_start: IsoDate }[]
}

type Query = <T>(sql: string, params?: unknown[]) => Promise<T[]>

async function loadData(q: Query, projectId: string): Promise<StaffingData & { project: { s: IsoDate; e: IsoDate } }> {
  const [project] = await q<{ s: IsoDate; e: IsoDate }>(
    `select start_date::text as s, end_date::text as e from project where id = $1`,
    [projectId],
  )
  if (!project) throw new Error('Projet introuvable.')
  const [reference] = await q<PlanVersion>(
    `select id, project_id, number, status, saved_at::text as saved_at, label from plan_version
     where project_id = $1 and status = 'saved' order by number desc limit 1`,
    [projectId],
  )
  const refId = reference?.id ?? '00000000-0000-0000-0000-000000000000'
  const [prestations, lines, resources, planned, staffed, timeOff, elsewhere, actual, weeks] = await Promise.all([
    q<{ id: string }>(
      `select p.id from prestation p join prestation_budget b on b.prestation_id = p.id and b.version_id = $1
       order by p.sort_order, p.label`,
      [refId],
    ),
    q<{ prestation_id: string; role_id: string; days: number }>(
      `select prestation_id, role_id, days::float8 as days from load_line where version_id = $1`,
      [refId],
    ),
    q<{ id: string; role_id: string; rank: number; label: string }>(
      `select g.id, g.role_id, g.rank, g.label from generic_resource g join role r on r.id = g.role_id
       where g.project_id = $1 order by r.sort_order, g.rank`,
      [projectId],
    ),
    q<{ prestation_id: string; generic_resource_id: string; date: IsoDate; days: number }>(
      `select prestation_id, generic_resource_id, date::text as date, days::float8 as days
       from planned_load where version_id = $1`,
      [refId],
    ),
    q<StaffedLoad>(
      `select prestation_id, person_id, generic_resource_id, date::text as date, days::float8 as days
       from staffed_load where project_id = $1`,
      [projectId],
    ),
    q<{ person_id: string; date: IsoDate; days: number }>(
      `select t.person_id, t.date::text as date, t.days::float8 as days
       from time_off t join member m on m.person_id = t.person_id and m.project_id = $1
       where t.date between $2 and $3`,
      [projectId, project.s, project.e],
    ),
    q<{ person_id: string; date: IsoDate; days: number }>(
      `select s.person_id, s.date::text as date, sum(s.days)::float8 as days
       from staffed_load s join member m on m.person_id = s.person_id and m.project_id = $1
       where s.project_id <> $1 and s.date between $2 and $3
       group by s.person_id, s.date`,
      [projectId, project.s, project.e],
    ),
    q<StaffingData['actual'][number]>(
      `select person_id, prestation_id, date::text as date, days::float8 as days from actual_load where project_id = $1`,
      [projectId],
    ),
    q<StaffingData['weeks'][number]>(
      `select person_id, week_start::text as week_start from actual_week where project_id = $1`,
      [projectId],
    ),
  ])
  return {
    project,
    reference: reference ?? null,
    prestationIds: prestations.map((p) => p.id),
    lines,
    resources,
    planned,
    staffed,
    timeOff,
    elsewhere,
    actual,
    weeks,
  }
}

/** Premier jour encore en mode staffing : le lundi de la semaine en cours (SPEC §3.5, 1.6). */
const staffingFrontier = () => mondayOf(todayIso())

export async function getStaffing(projectId: string): Promise<StaffingData> {
  const { project: _p, ...data } = await loadData((sql, params) => select(sql, params ?? []), projectId)
  return data
}

/** Affectation staffée d'une personne sur un autre projet (volet de détail du Staffing). */
export type ElsewhereLoad = {
  project_id: string
  project_name: string
  prestation_id: string
  prestation_label: string
  date: IsoDate
  days: number
}

/** Staffing d'une personne sur ses autres projets, du … au …, par prestation et par jour. */
export function getPersonElsewhere(personId: string, projectId: string, from: IsoDate, to: IsoDate): Promise<ElsewhereLoad[]> {
  return select<ElsewhereLoad>(
    `select s.project_id, pj.name as project_name, s.prestation_id, pr.label as prestation_label,
            s.date::text as date, sum(s.days)::float8 as days
     from staffed_load s
     join project pj on pj.id = s.project_id
     join prestation pr on pr.id = s.prestation_id
     left join phase ph on ph.id = pr.phase_id
     where s.person_id = $1 and s.project_id <> $2 and s.date between $3 and $4
     group by s.project_id, pj.name, s.prestation_id, pr.label, ph.sort_order, pr.sort_order, s.date
     order by pj.name, ph.sort_order, pr.sort_order, pr.label, s.date`,
    [personId, projectId, from, to],
  )
}

// ───────────── État en mémoire et écriture des changements ─────────────

/** Charge le projet tel que les commandes du Staffing en ont besoin. */
async function loadStaffingState(tx: Transaction, projectId: string): Promise<StaffingState> {
  const q: Query = async (sql, params) => (await tx.query(sql, params ?? [])).rows as never
  const data = await loadData(q, projectId)
  const [members, prestations, phases, overrides] = await Promise.all([
    q<StaffingState['members'][number]>(
      `select m.person_id, m.role_id, pe.first_name from member m join person pe on pe.id = m.person_id where m.project_id = $1`,
      [projectId],
    ),
    q<StaffingState['prestations'][number]>(`select id, phase_id, label from prestation where project_id = $1`, [projectId]),
    q<StaffingState['phases'][number]>(
      `select id, start_date::text as s, end_date::text as e from phase where project_id = $1 order by sort_order`,
      [projectId],
    ),
    q<StaffingState['overrides'][number]>(`select date::text as date, kind, label from holiday_override`),
  ])
  return {
    projectId,
    project: data.project,
    frontier: staffingFrontier(),
    hasReference: data.reference !== null,
    prestationOrder: data.prestationIds,
    lines: data.lines,
    resources: data.resources,
    planned: data.planned,
    staffed: data.staffed,
    timeOff: data.timeOff,
    members,
    prestations,
    phases,
    overrides,
  }
}

/** Réécrit les journées changées : leurs lignes sont supprimées, puis les nouvelles insérées. */
async function writeStaffed(tx: Transaction, projectId: string, ch: StaffedChanges): Promise<void> {
  if (ch.keys.length === 0) return
  await tx.query(
    `delete from staffed_load s using (select unnest($2::uuid[]) as person_id, unnest($3::date[]) as date) t
     where s.project_id = $1 and s.person_id = t.person_id and s.date = t.date`,
    [projectId, ch.keys.map((k) => k.personId), ch.keys.map((k) => k.date)],
  )
  if (ch.rows.length === 0) return
  await tx.query(
    `insert into staffed_load (project_id, person_id, prestation_id, generic_resource_id, date, days)
     select $1, unnest($2::uuid[]), unnest($3::uuid[]), unnest($4::uuid[]), unnest($5::date[]), unnest($6::numeric[])`,
    [
      projectId,
      ch.rows.map((r) => r.person_id),
      ch.rows.map((r) => r.prestation_id),
      ch.rows.map((r) => r.generic_resource_id),
      ch.rows.map((r) => r.date),
      ch.rows.map((r) => r.days),
    ],
  )
}

/** Réécrit les congés changés (référentiel : ils valent pour tous les projets de la personne). */
async function writeTimeOff(tx: Transaction, ch: TimeOffChanges): Promise<void> {
  if (ch.keys.length) {
    await tx.query(
      `delete from time_off t using (select unnest($1::uuid[]) as p, unnest($2::date[]) as d) k
       where t.person_id = k.p and t.date = k.d`,
      [ch.keys.map((k) => k.personId), ch.keys.map((k) => k.date)],
    )
  }
  if (ch.rows.length) {
    await tx.query(
      `insert into time_off (person_id, date, days)
       select unnest($1::uuid[]), unnest($2::date[]), unnest($3::numeric[])
       on conflict (person_id, date) do update set days = excluded.days`,
      [ch.rows.map((t) => t.person_id), ch.rows.map((t) => t.date), ch.rows.map((t) => t.days)],
    )
  }
}

/** Lecture seule (aperçus) : transaction sans notification de changement. */
async function readTx<R>(fn: (tx: Transaction) => Promise<R>): Promise<R> {
  const db = await getDb()
  return db.transaction(fn)
}

// ───────────── Écritures ─────────────

/**
 * Fixe la charge staffée d'une personne un jour donné. Sans filtre, la
 * variation est imputée : d'abord à ce qui reste à pourvoir ce jour-là, puis à
 * la prestation qui manque le plus. Renvoie l'imputation (« +0,5 → Lot 2 »).
 */
export function setStaffedCell(
  projectId: string,
  personId: string,
  date: IsoDate,
  days: number,
  prestationFilter: string | null,
): Promise<string> {
  return writeTx(async (tx) => {
    const r = cmd.staffCell(await loadStaffingState(tx, projectId), { personId, date, days, prestationFilter })
    await writeStaffed(tx, projectId, r.changes)
    return r.message
  })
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
  return writeTx(async (tx) => {
    const r = cmd.staffPeriod(await loadStaffingState(tx, projectId), { personId, from, to, daysPerDay, prestationFilter })
    await writeStaffed(tx, projectId, r.changes)
    return r.message
  })
}

/**
 * Affecte une personne à une ressource générique sur une période : elle reprend
 * son reste à pourvoir jour par jour, dans la limite de ses disponibilités.
 */
export function assignGeneric(
  projectId: string,
  genericId: string,
  personId: string,
  from: IsoDate,
  to: IsoDate,
): Promise<string> {
  return writeTx(async (tx) => {
    const r = cmd.assignGeneric(await loadStaffingState(tx, projectId), { genericId, personId, from, to })
    await writeStaffed(tx, projectId, r.changes)
    return r.message
  })
}

/** Données de démo : affecte des personnes aux ressources génériques du projet principal. Usage local. */
export async function staffDemo(): Promise<void> {
  const plan: [string, string, string, IsoDate?][] = [
    ['DP 1', 'Nadia', 'DP'],
    ['CP 1', 'Claire', 'CP'],
    ['CF 1', 'Inès', 'CF'],
    ['LT 1', 'Julien', 'LT'],
    ['Développeur 1', 'Hugo', 'Dev'],
    ['Développeur 2', 'Léa', 'Dev'],
    ['Développeur 3', 'Marc', 'Dev'],
    ['Développeur 4', 'Paul', 'Dev', '2027-01-29'],
    ['UX/UI 1', 'Sarah', 'UX/UI'],
  ]
  await writeTx(async (tx) => {
    const { rows } = await tx.query<{ id: string; s: string; e: string }>(
      `select id, start_date::text as s, end_date::text as e from project where name = 'Portail Horizon (démo)'`,
    )
    const p = rows[0]
    if (!p) return
    const m = await new StaffingModel(await loadStaffingState(tx, p.id))
    for (const [genericSuffix, firstName, roleCode, until] of plan) {
      const { rows: g } = await tx.query<{ id: string }>(
        `select g.id from generic_resource g join role r on r.id = g.role_id
         where g.project_id = $1 and r.code = $2 and g.rank = $3`,
        [p.id, roleCode, Number(genericSuffix.split(' ').pop())],
      )
      const { rows: person } = await tx.query<{ id: string }>(`select id from person where first_name = $1`, [firstName])
      if (!g[0] || !person[0]) continue
      for (const d of m.plannedDays(g[0].id)) if (!until || d <= until) m.cover(person[0].id, g[0].id, d)
    }
    await writeStaffed(tx, p.id, m.changes())
  })
}

/**
 * Données de démo volumineuses : chaque ressource générique est reprise, sur tout
 * son plan, par la personne de même rang dans son rôle (membres par ordre alphabétique).
 * Usage local.
 */
export async function staffLargeDemo(projectName: string): Promise<void> {
  await writeTx(async (tx) => {
    const { rows } = await tx.query<{ id: string }>(`select id from project where name = $1`, [projectName])
    const p = rows[0]
    if (!p) return
    const { rows: pairs } = await tx.query<{ generic_id: string; person_id: string }>(
      `with g as (select id, role_id, row_number() over (partition by role_id order by rank) as n
                  from generic_resource where project_id = $1),
            m as (select m.person_id, m.role_id,
                         row_number() over (partition by m.role_id order by pe.last_name, pe.first_name) as n
                  from member m join person pe on pe.id = m.person_id where m.project_id = $1)
       select g.id as generic_id, m.person_id from g join m on m.role_id = g.role_id and m.n = g.n`,
      [p.id],
    )
    const m = await new StaffingModel(await loadStaffingState(tx, p.id))
    for (const { generic_id, person_id } of pairs) for (const d of m.plannedDays(generic_id)) m.cover(person_id, generic_id, d)
    await writeStaffed(tx, p.id, m.changes())
  })
}

// ───────────── Déplacer… (charge sur un congé ou un férié) ─────────────

/** Aperçu du déplacement, sans rien écrire : plus tard, et pour chaque autre personne du même rôle. */
export async function previewLeaveMove(
  projectId: string,
  personId: string,
  dates: IsoDate[],
): Promise<{ later: LeaveMovePlan; others: { personId: string; plan: LeaveMovePlan }[] }> {
  const state = await readTx((tx) => loadStaffingState(tx, projectId))
  return cmd.previewLeaveMove(state, personId, dates)
}

export function moveLeaveLoad(projectId: string, personId: string, dates: IsoDate[], target: LeaveMoveTarget): Promise<string> {
  return writeTx(async (tx) => {
    const r = cmd.moveLeaveLoad(await loadStaffingState(tx, projectId), { personId, dates, target })
    await writeStaffed(tx, projectId, r.changes)
    return r.message
  })
}

/** Charge staffée tombant sur des congés ou des fériés, tous projets : pour proposer aussitôt de la déplacer. */
export async function staffedOnLeave(
  personId: string | null,
  from: IsoDate,
  to: IsoDate,
): Promise<{ project_id: string; project: string; person_id: string; days: number }[]> {
  return select(
    `select d.project_id, p.name as project, d.person_id, sum(d.load - d.cap)::float8 as days
     from (
       select s.project_id, s.person_id, s.date, sum(s.days) as load,
              case when h.date is not null then 0 else 1 - coalesce(max(t.days), 0) end as cap
       from staffed_load s
       left join time_off t on t.person_id = s.person_id and t.date = s.date
       left join holiday_override h on h.date = s.date and h.kind = 'added'
       where ($1::uuid is null or s.person_id = $1) and s.date between $2 and $3
       group by s.project_id, s.person_id, s.date, h.date
     ) d join project p on p.id = d.project_id
     where d.load > d.cap
     group by d.project_id, p.name, d.person_id`,
    [personId, from, to],
  )
}

/**
 * Démo : congé de Léa Fontaine posé après coup (17–18/12) sur des jours déjà
 * staffés, pour montrer l'alerte « Charge sur un congé » et l'action Déplacer….
 */
export async function lateLeaveDemo(): Promise<void> {
  await writeTx(async (tx) => {
    await tx.query(
      `insert into time_off (person_id, date, days)
       select p.id, d::date, 1 from person p, unnest(array['2026-12-17', '2026-12-18']) d
       where p.first_name = 'Léa' and p.last_name = 'Fontaine'
       on conflict (person_id, date) do update set days = excluded.days`,
    )
  })
}

// ───────────── Collage (SPEC §4.6) ─────────────

/**
 * Colle des valeurs dans le staffing (écrasement, zéros compris). Un férié ou
 * un congé (dans la limite de 1 − congé du jour) ne reçoit pas la valeur, qui
 * n'est pas reportée ; une semaine terminée n'est jamais modifiée. `dryRun` :
 * aperçu sans écrire.
 */
export async function pasteStaffedCells(
  projectId: string,
  cells: { personId: string; date: IsoDate; days: number }[],
  prestationFilter: string | null,
  dryRun = false,
): Promise<StaffedPasteResult> {
  const run = async (tx: Transaction): Promise<StaffedPasteResult> => {
    const { changes, ...result } = cmd.pasteStaffedCells(await loadStaffingState(tx, projectId), { cells, prestationFilter })
    if (!dryRun) await writeStaffed(tx, projectId, changes)
    return result
  }
  return dryRun ? readTx(run) : writeTx(run)
}

// ───────────── Congés saisis dans le staffing (« C ») ─────────────

/**
 * Saisie « C » (1 j) ou « 0,5C » dans le staffing : pose le congé de la personne
 * dans le référentiel (il vaut donc pour tous ses projets) ; 0 le retire. La
 * charge staffée du projet qui dépasse 1 − congé est retirée et redevient à
 * pourvoir ; celle des autres projets n'est pas touchée (alerte « Charge sur un
 * congé » de ces projets). Fériés, week-ends et semaines terminées sont refusés.
 */
export function setStaffedLeave(
  projectId: string,
  cells: { personId: string; date: IsoDate }[],
  days: number,
): Promise<StaffedLeaveResult> {
  cmd.checkLeaveDays(days)
  return writeTx(async (tx) => {
    const { changes, timeOffChanges, ...result } = cmd.setStaffedLeave(await loadStaffingState(tx, projectId), { cells, days })
    await writeTimeOff(tx, timeOffChanges)
    await writeStaffed(tx, projectId, changes)
    return result
  })
}

/** Annule une saisie de congés : congés et charge staffée remis tels qu'ils étaient. */
export function restoreStaffedLeave(projectId: string, snap: LeaveSnapshot): Promise<void> {
  return writeTx(async (tx) => {
    const r = cmd.restoreStaffedLeave(snap)
    await writeTimeOff(tx, r.timeOffChanges)
    await writeStaffed(tx, projectId, r.changes)
  })
}

/** Annule un collage : remet les journées telles qu'elles étaient. */
export function restoreStaffedCells(projectId: string, snap: StaffedSnapshot): Promise<void> {
  return writeTx((tx) => writeStaffed(tx, projectId, cmd.restoreStaffedCells(snap)))
}
