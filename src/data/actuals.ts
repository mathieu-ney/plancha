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
import { imputeActual, isActualDay, type WeekState } from '../domain/actuals'
import { addDays, fmtShort, isWeekend, mondayOf, todayIso, type IsoDate } from '../domain/dates'
import { holidaySet } from '../domain/holidays'
import type { PlanVersion } from './plan'
import { select, write, writeTx } from './sql'

export type PersonDayLoad = { person_id: string; prestation_id: string; date: IsoDate; days: number }

const friday = (monday: IsoDate) => addDays(monday, 4)

async function referenceOf(projectId: string): Promise<PlanVersion | null> {
  const [r] = await select<PlanVersion>(
    `select id, project_id, number, status, saved_at::text as saved_at, label from plan_version
     where project_id = $1 and status = 'saved' order by number desc limit 1`,
    [projectId],
  )
  return r ?? null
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

// ───────────── Saisie dans le calendrier du Staffing (SPEC §3.5, §4.6, 1.6) ─────────────

/** Semaine d'une personne telle qu'avant une saisie (pour Ctrl + Z). */
export type ActualSnapshot = { weeks: { personId: string; monday: IsoDate; state: WeekState; rows: PersonDayLoad[] }[] }

export type ActualPasteResult = {
  message: string
  changed: number
  missing: { date: IsoDate; q: number; why: string; who: string }[]
  gaps: Map<string, number>
  snapshot: ActualSnapshot
}

/** Saisie sans prestation désignée, sur un jour sans réalisé ni staffing dans la semaine. */
export class NeedPrestationError extends Error {
  constructor() {
    super('Choisissez la prestation de ce réalisé (hors staffing).')
  }
}

const NEED_PRESTATION = 'prestation à choisir'
const DRY_RUN = 'dry-run'
const Qa = (d: number) => Math.round(d * 4)
const fmtQa = (q: number) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(Math.abs(q) / 4)

/**
 * Écrit du réalisé jour par jour (écrasement, zéros compris). Seules les
 * semaines terminées sont modifiables ; un férié ou une semaine validée ne
 * reçoit rien ; un congé ne bloque pas. `scope` : prestation imposée (calendrier
 * regroupé par prestation) ; sinon imputation `imputeActual`. Une semaine
 * proposée passe à l'état « saisie » dès qu'une valeur y change.
 */
async function applyActual(
  tx: Transaction,
  projectId: string,
  cells: { personId: string; date: IsoDate; days: number }[],
  scope: string | null,
): Promise<ActualPasteResult> {
  const frontier = mondayOf(todayIso())
  const { rows: ov } = await tx.query<{ date: string; kind: 'added' | 'removed'; label: string }>(
    `select date::text as date, kind, label from holiday_override`,
  )
  const dates = cells.map((c) => c.date).sort()
  const holidays = dates.length ? holidaySet(dates[0], dates[dates.length - 1], ov) : new Set<IsoDate>()
  const { rows: people } = await tx.query<{ id: string; first_name: string }>(
    `select id, first_name from person where id = any($1::uuid[])`,
    [[...new Set(cells.map((c) => c.personId))]],
  )
  const who = new Map(people.map((p) => [p.id, p.first_name]))
  const weeks = new Map<string, ActualSnapshot['weeks'][number]>()
  const missing: ActualPasteResult['missing'] = []
  const gaps = new Map<string, number>()
  let changed = 0
  for (const c of cells) {
    const name = who.get(c.personId) ?? ''
    const target = Qa(c.days)
    if (target < 0 || target > 4 || c.days * 4 !== Math.trunc(c.days * 4)) throw new Error('Charge au pas de 0,25 j, entre 0 et 1.')
    if (!isActualDay(c.date, frontier)) {
      missing.push({ date: c.date, q: c.days, why: 'semaine pas terminée', who: name })
      continue
    }
    if (isWeekend(c.date)) continue
    if (holidays.has(c.date)) {
      if (target > 0) missing.push({ date: c.date, q: c.days, why: 'férié', who: name })
      continue
    }
    const monday = mondayOf(c.date)
    const wk = `${c.personId}|${monday}`
    if (!weeks.has(wk)) {
      const state = await weekState(tx, projectId, c.personId, monday)
      const { rows } = await tx.query<PersonDayLoad>(
        `select person_id, prestation_id, date::text as date, days::float8 as days from actual_load
         where project_id = $1 and person_id = $2 and date between $3 and $4`,
        [projectId, c.personId, monday, friday(monday)],
      )
      weeks.set(wk, { personId: c.personId, monday, state, rows })
    }
    const week = weeks.get(wk)!
    if (week.state === 'validated') {
      missing.push({ date: c.date, q: c.days, why: 'semaine validée', who: name })
      continue
    }
    // Parts du jour telles qu'affichées : la proposition du staffing tant que la semaine n'est pas saisie.
    const source = (await weekState(tx, projectId, c.personId, monday)) === 'suggested' ? 'staffed_load' : 'actual_load'
    const { rows: dayRows } = await tx.query<{ prestation_id: string; days: number }>(
      `select prestation_id, sum(days)::float8 as days from ${source}
       where project_id = $1 and person_id = $2 and date = $3 group by prestation_id`,
      [projectId, c.personId, c.date],
    )
    const parts = new Map(dayRows.map((r) => [r.prestation_id, Qa(r.days)]))
    const before = [...parts.values()].reduce((a, b) => a + b, 0)
    let next: Map<string, number> | null
    if (scope) {
      const others = before - (parts.get(scope) ?? 0)
      if (others + target > 4) {
        missing.push({ date: c.date, q: c.days, why: 'plus de 1 j ce jour-là', who: name })
        continue
      }
      next = new Map(parts).set(scope, target)
    } else {
      const { rows: fb } = await tx.query<{ prestation_id: string }>(
        `select prestation_id from staffed_load where project_id = $1 and person_id = $2 and date between $3 and $4
         group by prestation_id order by sum(days) desc limit 1`,
        [projectId, c.personId, monday, friday(monday)],
      )
      next = imputeActual(parts, target, fb[0]?.prestation_id ?? null)
      if (!next) {
        if (target > 0) missing.push({ date: c.date, q: c.days, why: NEED_PRESTATION, who: name })
        continue
      }
    }
    const after = [...next.values()].reduce((a, b) => a + b, 0)
    if ([...next].every(([p, q]) => (parts.get(p) ?? 0) === q)) continue
    await materialize(tx, projectId, c.personId, monday)
    for (const [p, q] of next) {
      if ((parts.get(p) ?? 0) === q) continue
      await tx.query(`delete from actual_load where prestation_id = $1 and person_id = $2 and date = $3`, [p, c.personId, c.date])
      if (q > 0) {
        await tx.query(
          `insert into actual_load (project_id, prestation_id, person_id, date, days) values ($1, $2, $3, $4, $5)`,
          [projectId, p, c.personId, c.date, q / 4],
        )
      }
    }
    changed++
    gaps.set(c.personId, (gaps.get(c.personId) ?? 0) + (after - before) / 4)
  }
  const total = [...gaps.values()].reduce((a, b) => a + b, 0)
  return {
    message: `${changed} cellule${changed > 1 ? 's' : ''} de réalisé modifiée${changed > 1 ? 's' : ''} (${total >= 0 ? '+' : '−'}${fmtQa(Qa(total))} j).`,
    changed,
    missing,
    gaps,
    snapshot: { weeks: [...weeks.values()] },
  }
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
    if (miss?.why === NEED_PRESTATION) throw new NeedPrestationError()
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
  let preview: ActualPasteResult | undefined
  try {
    await writeTx(async (tx) => {
      preview = await applyActual(tx, projectId, cells, scope)
      throw new Error(DRY_RUN)
    })
  } catch (e) {
    if (!preview) throw e
  }
  return preview!
}

/** Annule une saisie : remet les semaines touchées dans leur état d'avant. */
export function restoreActualCells(projectId: string, snap: ActualSnapshot): Promise<void> {
  return writeTx(async (tx) => {
    for (const w of snap.weeks) {
      await tx.query(`delete from actual_load where project_id = $1 and person_id = $2 and date between $3 and $4`, [
        projectId,
        w.personId,
        w.monday,
        friday(w.monday),
      ])
      await tx.query(`delete from actual_week where project_id = $1 and person_id = $2 and week_start = $3`, [
        projectId,
        w.personId,
        w.monday,
      ])
      if (w.state === 'suggested') continue
      for (const r of w.rows) {
        await tx.query(
          `insert into actual_load (project_id, prestation_id, person_id, date, days) values ($1, $2, $3, $4, $5)`,
          [projectId, r.prestation_id, r.person_id, r.date, r.days],
        )
      }
      await tx.query(
        `insert into actual_week (project_id, person_id, week_start, validated_at) values ($1, $2, $3, ${w.state === 'validated' ? 'now()' : 'null'})`,
        [projectId, w.personId, w.monday],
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

/** Rouvre la semaine validée de ces personnes : la saisie redevient modifiable et ne compte plus dans le consommé. */
export function reopenWeek(projectId: string, monday: IsoDate, personIds: string[]): Promise<void> {
  return write(
    `update actual_week set validated_at = null where project_id = $1 and week_start = $2 and person_id = any($3::uuid[])`,
    [projectId, monday, personIds],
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
