import { describe, expect, it, vi } from 'vitest'
import type { StaffingData } from '../data'

// Les écarts enregistrés par le projet en mémoire, simulés ici (pas de base dans ce test).
const deltas = vi.hoisted(() => new WeakMap<object, unknown>())
vi.mock('../data', () => ({ staffedDeltaOf: (rows: object) => deltas.get(rows) }))

import { buildPlanPart, buildRemaining, buildStaffedPart, previousPart, remainingFor, staffedPartFor } from './staffingViewModel'

type Row = StaffingData['staffed'][number]

/** Générateur pseudo-aléatoire reproductible. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed / 2147483648
  }
}

/** Forme comparable : clés extérieures triées, détails par prestation dans leur ordre. */
function norm(v: unknown): unknown {
  if (v instanceof Set) return [...v].sort()
  if (v instanceof Map) {
    const entries = [...v.entries()].map(([k, x]) => [k, x instanceof Map ? [...x.entries()] : norm(x)])
    return entries.sort((a, b) => String(a[0]).localeCompare(String(b[0])))
  }
  return v
}
const comparable = (part: object) =>
  Object.fromEntries(Object.entries(part).filter(([k]) => k !== 'touched').map(([k, v]) => [k, norm(v)]))

describe('modèle du Staffing après une saisie (lot D)', () => {
  it('la mise à jour donne le même modèle que le calcul complet', () => {
    const rand = rng(42)
    const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)]
    const quarter = () => (1 + Math.floor(rand() * 4)) / 4
    const persons = ['p1', 'p2', 'p3', 'p4', 'p5']
    const roleOfPerson = new Map([['p1', 'r1'], ['p2', 'r1'], ['p3', 'r2'], ['p4', 'r2']]) // p5 : sans rôle
    const prestas = ['a', 'b', 'c']
    const prestaById = new Map(prestas.map((id, i) => [id, { id, phase_id: i < 2 ? 'ph1' : 'ph2' } as never]))
    const generics = ['g1', 'g2', 'g3']
    const resById = new Map(generics.map((id, i) => [id, { id, role_id: i < 2 ? 'r1' : 'r2', rank: i, label: id }]))
    const dates: string[] = []
    for (let d = new Date('2026-11-30T00:00:00Z'); dates.length < 20; d.setUTCDate(d.getUTCDate() + 1)) {
      if (d.getUTCDay() % 6 !== 0) dates.push(d.toISOString().slice(0, 10))
    }
    const frontier = '2026-12-14'
    const newRows = (person: string, date: string): Row[] =>
      [...new Set([pick(prestas), pick(prestas)])].map((prestation_id) => ({
        person_id: person,
        prestation_id,
        date,
        days: quarter(),
        generic_resource_id: rand() < 0.5 ? pick(generics) : null,
      })) as Row[]

    let staffed: Row[] = []
    for (const p of persons) for (const d of dates) if (rand() < 0.5) staffed.push(...newRows(p, d))
    const actual = persons.flatMap((p) =>
      dates.filter((d) => d < frontier && rand() < 0.6).map((date) => ({ person_id: p, prestation_id: pick(prestas), date, days: quarter() })),
    )
    const weeks = [
      { person_id: 'p1', week_start: '2026-11-30' },
      { person_id: 'p3', week_start: '2026-12-07' },
    ]
    const planned = generics.flatMap((g) =>
      dates.flatMap((date) => prestas.filter(() => rand() < 0.5).map((prestation_id) => ({ generic_resource_id: g, prestation_id, date, days: quarter() }))),
    )
    planned.push({ generic_resource_id: 'inconnue', prestation_id: 'a', date: dates[0], days: 1 })
    const planPart = buildPlanPart(planned, [], prestaById, resById, new Set(prestas))
    const inputs = (rows: Row[]) => ({ staffed: rows, actual, weeks, prestaById, roleOfPerson, frontier })

    let part = staffedPartFor(inputs(staffed))
    remainingFor(planned, planPart, part)
    let incremental = 0
    for (let step = 0; step < 300; step++) {
      // Comme le projet en mémoire : on retire toutes les lignes des journées touchées, puis on ajoute.
      const keys = new Set(Array.from({ length: 1 + Math.floor(rand() * 3) }, () => `${pick(persons)}|${pick(dates)}`))
      const removed = staffed.filter((r) => keys.has(`${r.person_id}|${r.date}`))
      const added = [...keys].filter(() => rand() < 0.7).flatMap((k) => newRows(...(k.split('|') as [string, string])))
      if (rand() < 0.1) added.push(...newRows(pick(persons), pick(dates))) // ajout sans retrait annoncé
      const next = staffed.filter((r) => !removed.includes(r)).concat(added)
      deltas.set(next, { from: staffed, removed, added })
      staffed = next

      part = staffedPartFor(inputs(staffed))
      if (previousPart(part)) incremental++
      const full = buildStaffedPart(inputs(staffed))
      expect(comparable(part)).toEqual(comparable(full))
      expect(comparable(remainingFor(planned, planPart, part))).toEqual(comparable(buildRemaining(planned, planPart, full)))
    }
    expect(incremental).toBe(300)
  })

  it('repart du calcul complet quand autre chose que le staffing change', () => {
    const rows: Row[] = [{ person_id: 'p1', prestation_id: 'a', date: '2026-12-15', days: 1, generic_resource_id: null } as Row]
    const base = { actual: [], weeks: [], prestaById: new Map(), roleOfPerson: new Map(), frontier: '2026-12-14' }
    staffedPartFor({ ...base, staffed: rows })
    const next = [...rows]
    deltas.set(next, { from: rows, removed: [], added: [] })
    const part = staffedPartFor({ ...base, staffed: next, actual: [] }) // réalisé rechargé : autre tableau
    expect(part.touched).toBeNull()
    expect(previousPart(part)).toBeUndefined()
  })
})
