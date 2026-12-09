/** Référentiel commun à tous les projets (SPEC §3.1). */
import { eachDay, isWeekend, type IsoDate } from '../domain/dates'
import { select, write, writeTx } from './sql'
import type { HolidayOverride, Person, Role, TimeOff } from './types'

// ───────────── Rôles ─────────────

export function listRoles(): Promise<Role[]> {
  return select<Role>(`select id, code, label, sort_order, active from role order by sort_order, code`)
}

export function createRole(code: string, label: string): Promise<void> {
  return write(
    `insert into role (code, label, sort_order)
     values ($1, $2, coalesce((select max(sort_order) from role), 0) + 1)`,
    [code.trim(), label.trim()],
  )
}

export function updateRole(id: string, patch: Partial<Pick<Role, 'code' | 'label' | 'active'>>): Promise<void> {
  return write(
    `update role set code = coalesce($2, code), label = coalesce($3, label), active = coalesce($4, active)
     where id = $1`,
    [id, patch.code?.trim() ?? null, patch.label?.trim() ?? null, patch.active ?? null],
  )
}

/** Échange l'ordre d'un rôle avec son voisin (direction −1 = monter). */
export function moveRole(id: string, direction: -1 | 1): Promise<void> {
  return writeTx(async (tx) => {
    const { rows } = await tx.query<{ id: string }>(`select id from role order by sort_order, code`)
    const i = rows.findIndex((r) => r.id === id)
    const j = i + direction
    if (i < 0 || j < 0 || j >= rows.length) return
    ;[rows[i], rows[j]] = [rows[j], rows[i]]
    for (let k = 0; k < rows.length; k++) {
      await tx.query(`update role set sort_order = $2 where id = $1`, [rows[k].id, k + 1])
    }
  })
}

/** Supprime un rôle s'il n'est utilisé par aucun projet. */
export function deleteRole(id: string): Promise<void> {
  return write(`delete from role where id = $1`, [id])
}

// ───────────── Personnes ─────────────

export function listPersons(): Promise<Person[]> {
  return select<Person>(
    `select id, first_name, last_name, active from person order by active desc, first_name, last_name`,
  )
}

export function createPerson(first_name: string, last_name: string): Promise<void> {
  return write(`insert into person (first_name, last_name) values ($1, $2)`, [
    first_name.trim(),
    last_name.trim(),
  ])
}

export function updatePerson(
  id: string,
  patch: Partial<Pick<Person, 'first_name' | 'last_name' | 'active'>>,
): Promise<void> {
  return write(
    `update person set first_name = coalesce($2, first_name), last_name = coalesce($3, last_name),
       active = coalesce($4, active) where id = $1`,
    [id, patch.first_name?.trim() ?? null, patch.last_name?.trim() ?? null, patch.active ?? null],
  )
}

export function deletePerson(id: string): Promise<void> {
  return write(`delete from person where id = $1`, [id])
}

// ───────────── Congés ─────────────

export function listTimeOff(from?: IsoDate, to?: IsoDate): Promise<TimeOff[]> {
  return select<TimeOff>(
    `select person_id, date::text as date, days::float8 as days from time_off
     where ($1::date is null or date >= $1) and ($2::date is null or date <= $2)
     order by date, person_id`,
    [from ?? null, to ?? null],
  )
}

/**
 * Saisie par période : écrit `days` sur chaque jour de semaine de la période
 * (0 = efface). Les week-ends sont ignorés ; les fériés aussi.
 */
export function setTimeOffPeriod(
  person_id: string,
  from: IsoDate,
  to: IsoDate,
  days: number,
  holidays: Set<IsoDate>,
): Promise<void> {
  const dates = eachDay(from, to).filter((d) => !isWeekend(d) && !holidays.has(d))
  return writeTx(async (tx) => {
    for (const d of dates) {
      if (days <= 0) {
        await tx.query(`delete from time_off where person_id = $1 and date = $2`, [person_id, d])
      } else {
        await tx.query(
          `insert into time_off (person_id, date, days) values ($1, $2, $3)
           on conflict (person_id, date) do update set days = excluded.days`,
          [person_id, d, days],
        )
      }
    }
  })
}

// ───────────── Jours fériés ─────────────

export function listHolidayOverrides(): Promise<HolidayOverride[]> {
  return select<HolidayOverride>(`select date::text as date, kind, label from holiday_override order by date`)
}

/** Ajoute un férié manuel, ou retire / rétablit un férié calculé. */
export function setHolidayOverride(date: IsoDate, kind: 'added' | 'removed', label = ''): Promise<void> {
  return write(
    `insert into holiday_override (date, kind, label) values ($1, $2, $3)
     on conflict (date) do update set kind = excluded.kind, label = excluded.label`,
    [date, kind, label],
  )
}

export function clearHolidayOverride(date: IsoDate): Promise<void> {
  return write(`delete from holiday_override where date = $1`, [date])
}
