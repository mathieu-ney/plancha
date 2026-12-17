/**
 * Réalisé (SPEC §3.5, décisions 5, 6, 6 bis) : saisie
 * par le chef de projet, pré-remplie depuis le staffing ;
 * coûts hors équipe réels.
 *
 * Une semaine d'une personne est « suggérée » (aucune ligne actual_week : le
 * staffing compte comme réalisé) ou « saisie » (ligne actual_week : actual_load
 * fait foi, zéros compris). Plus de validation (SPEC 1.7) : toute semaine
 * terminée compte dans le consommé ; actual_week.validated_at n'est plus lu.
 */
import type { Transaction } from '@electric-sql/pglite'
import * as cmd from '../domain/actualEdit'
import type { ActualChanges, ActualEditState, ActualPasteResult, ActualSnapshot, PersonDayLoad } from '../domain/actualEdit'
import { fmtShort, mondayOf, todayIso, type IsoDate } from '../domain/dates'
import { holidaySet } from '../domain/holidays'
import { getDb } from '../db/client'
import type { PlanVersion } from './plan'
import { select, write, writeTx } from './sql'

export type { ActualPasteResult, ActualSnapshot, PersonDayLoad }

async function referenceOf(projectId: string): Promise<PlanVersion | null> {
  const [r] = await select<PlanVersion>(
    `select id, project_id, number, status, saved_at::text as saved_at, label from plan_version
     where project_id = $1 and status = 'saved' order by number desc limit 1`,
    [projectId],
  )
  return r ?? null
}

// ───────────── Saisie dans le calendrier du Staffing (SPEC §3.5, §4.6, 1.6 ; règles : src/domain/actualEdit.ts) ─────────────

/** Charge le réalisé et le staffing des semaines (personne × lundi) concernées par des cellules. */
async function loadActualEdit(tx: Transaction, projectId: string, cells: { personId: string; date: IsoDate }[]): Promise<ActualEditState> {
  const q = async <T>(sql: string, params: unknown[] = []) => (await tx.query<T>(sql, params)).rows
  const pairs = new Map(cells.map((c) => [`${c.personId}|${mondayOf(c.date)}`, { p: c.personId, m: mondayOf(c.date) }]))
  const weekArgs = [projectId, [...pairs.values()].map((x) => x.p), [...pairs.values()].map((x) => x.m)]
  const dates = cells.map((c) => c.date).sort()
  const [overrides, people, weeks, actual, staffed] = await Promise.all([
    q<{ date: string; kind: 'added' | 'removed'; label: string }>(`select date::text as date, kind, label from holiday_override`),
    q<{ id: string; first_name: string }>(`select id, first_name from person where id = any($1::uuid[])`, [[...new Set(cells.map((c) => c.personId))]]),
    q<{ person_id: string; week_start: IsoDate }>(
      `select w.person_id, w.week_start::text as week_start from actual_week w
       join (select unnest($2::uuid[]) as p, unnest($3::date[]) as m) t on w.person_id = t.p and w.week_start = t.m
       where w.project_id = $1`,
      weekArgs,
    ),
    q<PersonDayLoad>(
      `select a.person_id, a.prestation_id, a.date::text as date, a.days::float8 as days from actual_load a
       join (select unnest($2::uuid[]) as p, unnest($3::date[]) as m) t on a.person_id = t.p and a.date between t.m and t.m + 4
       where a.project_id = $1`,
      weekArgs,
    ),
    q<PersonDayLoad>(
      `select s.person_id, s.prestation_id, s.date::text as date, sum(s.days)::float8 as days from staffed_load s
       join (select unnest($2::uuid[]) as p, unnest($3::date[]) as m) t on s.person_id = t.p and s.date between t.m and t.m + 4
       where s.project_id = $1 group by s.person_id, s.prestation_id, s.date`,
      weekArgs,
    ),
  ])
  return {
    frontier: mondayOf(todayIso()),
    holidays: dates.length ? holidaySet(dates[0], dates[dates.length - 1], overrides) : new Set<IsoDate>(),
    people,
    weeks,
    actual,
    staffed,
  }
}

/** Réécrit des semaines : réalisé du lundi au vendredi remplacé, état « saisie » posé ou retiré. */
async function writeActualWeeks(tx: Transaction, projectId: string, ch: ActualChanges): Promise<void> {
  if (ch.weeks.length === 0) return
  const persons = ch.weeks.map((w) => w.personId)
  const mondays = ch.weeks.map((w) => w.monday)
  await tx.query(
    `delete from actual_load a using (select unnest($2::uuid[]) as p, unnest($3::date[]) as m) t
     where a.project_id = $1 and a.person_id = t.p and a.date between t.m and t.m + 4`,
    [projectId, persons, mondays],
  )
  const suggested = ch.weeks.filter((w) => w.state === 'suggested')
  if (suggested.length) {
    await tx.query(
      `delete from actual_week w using (select unnest($2::uuid[]) as p, unnest($3::date[]) as m) t
       where w.project_id = $1 and w.person_id = t.p and w.week_start = t.m`,
      [projectId, suggested.map((w) => w.personId), suggested.map((w) => w.monday)],
    )
  }
  const rows = ch.weeks.flatMap((w) => (w.state === 'entered' ? w.rows : []))
  if (rows.length) {
    await tx.query(
      `insert into actual_load (project_id, prestation_id, person_id, date, days)
       select $1, unnest($2::uuid[]), unnest($3::uuid[]), unnest($4::date[]), unnest($5::numeric[])`,
      [projectId, rows.map((r) => r.prestation_id), rows.map((r) => r.person_id), rows.map((r) => r.date), rows.map((r) => r.days)],
    )
  }
  const entered = ch.weeks.filter((w) => w.state === 'entered')
  if (entered.length) {
    await tx.query(
      `insert into actual_week (project_id, person_id, week_start, validated_at)
       select $1, t.p, t.m, null from (select unnest($2::uuid[]) as p, unnest($3::date[]) as m) t
       where not exists (select 1 from actual_week w where w.project_id = $1 and w.person_id = t.p and w.week_start = t.m)`,
      [projectId, entered.map((w) => w.personId), entered.map((w) => w.monday)],
    )
  }
}

/** Saisie sans prestation désignée, sur un jour sans réalisé ni staffing dans la semaine. */
export class NeedPrestationError extends Error {
  constructor() {
    super('Choisissez la prestation de ce réalisé (hors staffing).')
  }
}

async function applyActual(
  tx: Transaction,
  projectId: string,
  cells: { personId: string; date: IsoDate; days: number }[],
  scope: string | null,
  dryRun = false,
): Promise<ActualPasteResult> {
  const { changes, ...result } = cmd.applyActual(await loadActualEdit(tx, projectId, cells), { cells, scope })
  if (!dryRun) await writeActualWeeks(tx, projectId, changes)
  return result
}

/**
 * Saisit le réalisé d'une personne un jour donné (0 efface). Sans prestation,
 * imputation automatique ; NeedPrestationError s'il faut la choisir.
 */
export function setActualDay(
  projectId: string,
  personId: string,
  date: IsoDate,
  days: number,
  prestationId: string | null,
): Promise<ActualSnapshot> {
  return writeTx(async (tx) => {
    const r = await applyActual(tx, projectId, [{ personId, date, days }], prestationId)
    const miss = r.missing[0]
    if (miss?.why === cmd.NEED_PRESTATION) throw new NeedPrestationError()
    if (miss) throw new Error(`${fmtShort(date)} : ${miss.why}.`)
    return r.snapshot
  })
}

/** Collage, Retour arrière et Suppr sur le réalisé. `dryRun` : aperçu sans écrire. */
export async function pasteActualCells(
  projectId: string,
  cells: { personId: string; date: IsoDate; days: number }[],
  scope: string | null,
  dryRun = false,
): Promise<ActualPasteResult> {
  if (!dryRun) return writeTx((tx) => applyActual(tx, projectId, cells, scope))
  const db = await getDb()
  return db.transaction((tx) => applyActual(tx, projectId, cells, scope, true))
}

/** Annule une saisie : remet les semaines touchées dans leur état d'avant. */
export function restoreActualCells(projectId: string, snap: ActualSnapshot): Promise<void> {
  return writeTx((tx) => writeActualWeeks(tx, projectId, cmd.restoreActualCells(snap)))
}

/** Abandonne la saisie d'une semaine : elle reprend la proposition du staffing. */
export function resetWeekToStaffing(projectId: string, personId: string, monday: IsoDate): Promise<void> {
  return writeTx((tx) => writeActualWeeks(tx, projectId, cmd.resetWeekToStaffing(personId, monday)))
}

// ───────────── Coûts hors équipe réels ─────────────

export type ExtraCostActualEntry = { id: string; extra_cost_id: string; date: IsoDate; amount: number; label: string }

export type ExtraCostActualRow = {
  id: string
  label: string
  category: string
  prestation_id: string
  /** Montant budgété dans la version de référence (null si absent de cette version). */
  budget: number | null
  entries: ExtraCostActualEntry[]
}

export async function getExtraCostActuals(projectId: string): Promise<ExtraCostActualRow[]> {
  const reference = await referenceOf(projectId)
  const costs = await select<Omit<ExtraCostActualRow, 'entries'>>(
    `select e.id, e.label, e.category, e.prestation_id, b.amount::float8 as budget
     from extra_cost e join prestation p on p.id = e.prestation_id
     left join extra_cost_budget b on b.extra_cost_id = e.id and b.version_id = $2
     where p.project_id = $1
       and (b.extra_cost_id is not null or exists (select 1 from extra_cost_actual a where a.extra_cost_id = e.id))
     order by p.sort_order, e.label`,
    [projectId, reference?.id ?? '00000000-0000-0000-0000-000000000000'],
  )
  const entries = await select<ExtraCostActualEntry>(
    `select a.id, a.extra_cost_id, a.date::text as date, a.amount::float8 as amount, a.label
     from extra_cost_actual a join extra_cost e on e.id = a.extra_cost_id join prestation p on p.id = e.prestation_id
     where p.project_id = $1 order by a.date`,
    [projectId],
  )
  return costs.map((c) => ({ ...c, entries: entries.filter((e) => e.extra_cost_id === c.id) }))
}

export function addExtraCostActual(extraCostId: string, date: IsoDate, amount: number, label: string): Promise<void> {
  return write(`insert into extra_cost_actual (extra_cost_id, date, amount, label) values ($1, $2, $3, $4)`, [
    extraCostId,
    date,
    amount,
    label.trim(),
  ])
}

export function updateExtraCostActual(
  id: string,
  patch: Partial<Pick<ExtraCostActualEntry, 'date' | 'amount' | 'label'>>,
): Promise<void> {
  return write(
    `update extra_cost_actual set date = coalesce($2, date), amount = coalesce($3, amount), label = coalesce($4, label)
     where id = $1`,
    [id, patch.date ?? null, patch.amount ?? null, patch.label?.trim() ?? null],
  )
}

export function deleteExtraCostActual(id: string): Promise<void> {
  return write(`delete from extra_cost_actual where id = $1`, [id])
}

// ───────────── Démo ─────────────

/**
 * Données de démo : réalisé saisi sur la première partie du projet principal
 * (jusqu'à la semaine du 23/11), quelques écarts au staffing, la semaine du
 * 30/11 en cours de saisie pour Claire ; réalisé vérifié jusqu'au 27/11. Usage local.
 */
/**
 * Données de démo volumineuses : réalisé repris du staffing et semaines saisies jusqu'au
 * 27/11, vérifié jusqu'au 30/10 (quatre semaines à vérifier). Usage local.
 */
export async function actualsLargeDemo(projectName: string): Promise<void> {
  await writeTx(async (tx) => {
    const { rows } = await tx.query<{ id: string; s: string }>(
      `select id, start_date::text as s from project where name = $1`,
      [projectName],
    )
    const p = rows[0]
    if (!p) return
    await tx.query(
      `insert into actual_load (project_id, prestation_id, person_id, date, days)
       select project_id, prestation_id, person_id, date, sum(days) from staffed_load
       where project_id = $1 and date <= '2026-11-27' group by project_id, prestation_id, person_id, date`,
      [p.id],
    )
    await tx.query(
      `insert into actual_week (project_id, person_id, week_start, validated_at)
       select $1, m.person_id, w::date, null
       from member m cross join generate_series($2::date, '2026-11-23'::date, interval '7 days') w
       where m.project_id = $1`,
      [p.id, mondayOf(p.s)],
    )
    await tx.query(`update project set actual_checked_until = '2026-10-30' where id = $1`, [p.id])
  })
}

export async function actualsDemo(): Promise<void> {
  await writeTx(async (tx) => {
    const { rows } = await tx.query<{ id: string; s: string }>(
      `select id, start_date::text as s from project where name = 'Portail Horizon (démo)'`,
    )
    const p = rows[0]
    if (!p) return
    const until = '2026-11-27'
    await tx.query(
      `insert into actual_load (project_id, prestation_id, person_id, date, days)
       select project_id, prestation_id, person_id, date, sum(days) from staffed_load
       where project_id = $1 and date <= $2 group by project_id, prestation_id, person_id, date`,
      [p.id, until],
    )
    await tx.query(
      `insert into actual_week (project_id, person_id, week_start, validated_at)
       select $1, m.person_id, w::date, null
       from member m cross join generate_series($2::date, '2026-11-23'::date, interval '7 days') w
       where m.project_id = $1`,
      [p.id, mondayOf(p.s)],
    )
    await tx.query(`update project set actual_checked_until = $2 where id = $1`, [p.id, until])
    // Écarts au staffing : Hugo absent un vendredi, Julien en renfort sur le Lot 1.
    await tx.query(
      `delete from actual_load a using person pe
       where a.person_id = pe.id and pe.first_name = 'Hugo' and a.date = '2026-10-16'`,
    )
    await tx.query(
      `update actual_load a set days = 1 from person pe, prestation pr
       where a.person_id = pe.id and pe.first_name = 'Julien' and a.prestation_id = pr.id
         and pr.label = 'Lot 1 – Socle et authentification' and a.date between '2026-11-16' and '2026-11-20'`,
    )
    // Semaine du 30/11 : Claire en cours de saisie.
    const { rows: claire } = await tx.query<{ id: string }>(`select id from person where first_name = 'Claire'`)
    if (claire[0]) {
      const state = await loadActualEdit(tx, p.id, [{ personId: claire[0].id, date: '2026-11-30' }])
      await writeActualWeeks(tx, p.id, cmd.materializeWeek(state, claire[0].id, '2026-11-30'))
    }
    // Coûts hors équipe réels.
    await tx.query(
      `insert into extra_cost_actual (extra_cost_id, date, amount, label)
       select e.id, v.d::date, v.amount, v.label from extra_cost e
       join (values ('Tests utilisateurs', '2026-08-21', 4200, 'Panel de 12 utilisateurs'),
                    ('Licence cartographie', '2026-11-02', 4800, 'Abonnement annuel'))
         as v(cost, d, amount, label) on v.cost = e.label`,
    )
  })
}
