/**
 * Réalisé (SPEC §3.5, décisions 5, 6, 6 bis) : saisie et validation
 * hebdomadaires par le chef de projet, pré-remplies depuis le staffing ;
 * coûts hors équipe réels.
 *
 * Une semaine d'une personne est « suggérée » (aucune ligne actual_week : le
 * staffing est proposé), « saisie » (ligne sans date de validation : actual_load
 * fait foi, zéros compris) ou « validée ». Seules les semaines validées
 * comptent dans le consommé.
 */
import type { Transaction } from '@electric-sql/pglite'
import { checkDay, type WeekState } from '../domain/actuals'
import { addDays, fmtShort, isWeekend, mondayOf, type IsoDate } from '../domain/dates'
import { holidaySet } from '../domain/holidays'
import type { PlanVersion } from './plan'
import { select, write, writeTx } from './sql'

export type PersonDayLoad = { person_id: string; prestation_id: string; date: IsoDate; days: number }

export type ActualWeekData = {
  reference: PlanVersion | null
  /** Prestations de la version de référence (pour ajouter un réalisé hors staffing). */
  prestationIds: string[]
  staffed: PersonDayLoad[]
  actual: PersonDayLoad[]
  state: Map<string, WeekState>
  timeOff: { person_id: string; date: IsoDate; days: number }[]
}

export type WeekStatus = { week_start: IsoDate; validated: number; entered: number; staffed_people: number }

const friday = (monday: IsoDate) => addDays(monday, 4)

async function referenceOf(projectId: string): Promise<PlanVersion | null> {
  const [r] = await select<PlanVersion>(
    `select id, project_id, number, status, saved_at::text as saved_at, label from plan_version
     where project_id = $1 and status = 'saved' order by number desc limit 1`,
    [projectId],
  )
  return r ?? null
}

export async function getActualWeek(projectId: string, monday: IsoDate): Promise<ActualWeekData> {
  const reference = await referenceOf(projectId)
  const [prestations, staffed, actual, weeks, timeOff] = await Promise.all([
    select<{ id: string }>(
      `select p.id from prestation p join prestation_budget b on b.prestation_id = p.id and b.version_id = $1
       order by p.sort_order, p.label`,
      [reference?.id ?? '00000000-0000-0000-0000-000000000000'],
    ),
    select<PersonDayLoad>(
      `select person_id, prestation_id, date::text as date, sum(days)::float8 as days from staffed_load
       where project_id = $1 and date between $2 and $3 group by person_id, prestation_id, date`,
      [projectId, monday, friday(monday)],
    ),
    select<PersonDayLoad>(
      `select person_id, prestation_id, date::text as date, days::float8 as days from actual_load
       where project_id = $1 and date between $2 and $3`,
      [projectId, monday, friday(monday)],
    ),
    select<{ person_id: string; validated: boolean }>(
      `select person_id, validated_at is not null as validated from actual_week where project_id = $1 and week_start = $2`,
      [projectId, monday],
    ),
    select<{ person_id: string; date: IsoDate; days: number }>(
      `select t.person_id, t.date::text as date, t.days::float8 as days
       from time_off t join member m on m.person_id = t.person_id and m.project_id = $1
       where t.date between $2 and $3`,
      [projectId, monday, friday(monday)],
    ),
  ])
  return {
    reference,
    prestationIds: prestations.map((p) => p.id),
    staffed,
    actual,
    state: new Map(weeks.map((w) => [w.person_id, w.validated ? 'validated' : 'entered'])),
    timeOff,
  }
}

/** État des semaines du projet : personnes validées, en cours de saisie, et staffées. */
export function listWeekStatuses(projectId: string): Promise<WeekStatus[]> {
  return select<WeekStatus>(
    `with w as (
       select week_start,
              count(*) filter (where validated_at is not null)::int as validated,
              count(*) filter (where validated_at is null)::int as entered
       from actual_week where project_id = $1 group by week_start),
     s as (
       select date_trunc('week', date)::date as week_start, count(distinct person_id)::int as staffed_people
       from staffed_load where project_id = $1 group by 1)
     select coalesce(w.week_start, s.week_start)::text as week_start,
            coalesce(w.validated, 0) as validated, coalesce(w.entered, 0) as entered,
            coalesce(s.staffed_people, 0) as staffed_people
     from w full join s on s.week_start = w.week_start
     order by 1`,
    [projectId],
  )
}

// ───────────── Écritures ─────────────

async function weekState(tx: Transaction, projectId: string, personId: string, monday: IsoDate): Promise<WeekState> {
  const { rows } = await tx.query<{ validated: boolean }>(
    `select validated_at is not null as validated from actual_week
     where project_id = $1 and person_id = $2 and week_start = $3`,
    [projectId, personId, monday],
  )
  return rows[0] ? (rows[0].validated ? 'validated' : 'entered') : 'suggested'
}

/** Passe une semaine suggérée en saisie : le staffing de la semaine est recopié comme réalisé. */
async function materialize(tx: Transaction, projectId: string, personId: string, monday: IsoDate): Promise<WeekState> {
  const state = await weekState(tx, projectId, personId, monday)
  if (state !== 'suggested') return state
  await tx.query(
    `insert into actual_load (project_id, prestation_id, person_id, date, days)
     select project_id, prestation_id, person_id, date, sum(days) from staffed_load
     where project_id = $1 and person_id = $2 and date between $3 and $4
     group by project_id, prestation_id, person_id, date`,
    [projectId, personId, monday, friday(monday)],
  )
  await tx.query(`insert into actual_week (project_id, person_id, week_start, validated_at) values ($1, $2, $3, null)`, [
    projectId,
    personId,
    monday,
  ])
  return 'entered'
}

/** Saisit le réalisé d'une personne pour une prestation un jour donné (0 efface). */
export function setActualCell(
  projectId: string,
  personId: string,
  prestationId: string,
  date: IsoDate,
  days: number,
): Promise<void> {
  return writeTx(async (tx) => {
    if (isWeekend(date)) throw new Error('Jour non ouvré.')
    const { rows: ov } = await tx.query<{ date: string; kind: 'added' | 'removed'; label: string }>(
      `select date::text as date, kind, label from holiday_override`,
    )
    if (holidaySet(date, date, ov).has(date)) throw new Error(`${fmtShort(date)} est férié.`)
    const monday = mondayOf(date)
    if ((await materialize(tx, projectId, personId, monday)) === 'validated') {
      throw new Error('Semaine validée : rouvrez-la pour la modifier.')
    }
    const { rows } = await tx.query<{ others: number }>(
      `select coalesce(sum(days), 0)::float8 as others from actual_load
       where project_id = $1 and person_id = $2 and date = $3 and prestation_id <> $4`,
      [projectId, personId, date, prestationId],
    )
    const err = checkDay(rows[0].others, days)
    if (err) throw new Error(err)
    await tx.query(`delete from actual_load where prestation_id = $1 and person_id = $2 and date = $3`, [
      prestationId,
      personId,
      date,
    ])
    if (days > 0) {
      await tx.query(
        `insert into actual_load (project_id, prestation_id, person_id, date, days) values ($1, $2, $3, $4, $5)`,
        [projectId, prestationId, personId, date, days],
      )
    }
  })
}

/** Valide la semaine de ces personnes (une semaine non saisie est validée telle que proposée par le staffing). */
export function validateWeek(projectId: string, monday: IsoDate, personIds: string[]): Promise<void> {
  return writeTx(async (tx) => {
    for (const p of personIds) {
      await materialize(tx, projectId, p, monday)
      await tx.query(
        `update actual_week set validated_at = now()
         where project_id = $1 and person_id = $2 and week_start = $3 and validated_at is null`,
        [projectId, p, monday],
      )
    }
  })
}

/** Rouvre une semaine validée : la saisie redevient modifiable et ne compte plus dans le consommé. */
export function reopenWeek(projectId: string, personId: string, monday: IsoDate): Promise<void> {
  return write(
    `update actual_week set validated_at = null where project_id = $1 and person_id = $2 and week_start = $3`,
    [projectId, personId, monday],
  )
}

/** Abandonne la saisie d'une semaine non validée : elle reprend la proposition du staffing. */
export function resetWeekToStaffing(projectId: string, personId: string, monday: IsoDate): Promise<void> {
  return writeTx(async (tx) => {
    if ((await weekState(tx, projectId, personId, monday)) === 'validated') throw new Error('Semaine validée : rouvrez-la d’abord.')
    await tx.query(`delete from actual_load where project_id = $1 and person_id = $2 and date between $3 and $4`, [
      projectId,
      personId,
      monday,
      friday(monday),
    ])
    await tx.query(`delete from actual_week where project_id = $1 and person_id = $2 and week_start = $3`, [
      projectId,
      personId,
      monday,
    ])
  })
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
 * Données de démo : réalisé validé sur la première partie du projet principal
 * (jusqu'à la semaine du 23/11), quelques écarts au staffing, la semaine du
 * 30/11 en cours de saisie pour Claire et non validée pour les autres. Usage local.
 */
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
       select $1, m.person_id, w::date, w + interval '4 days 18 hours'
       from member m cross join generate_series($2::date, '2026-11-23'::date, interval '7 days') w
       where m.project_id = $1`,
      [p.id, mondayOf(p.s)],
    )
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
    if (claire[0]) await materialize(tx, p.id, claire[0].id, '2026-11-30')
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
