import { describe, expect, it } from 'vitest'
import { applyActual, materializeWeek, NEED_PRESTATION, resetWeekToStaffing, restoreActualCells, type ActualEditState } from './actualEdit'

// Semaine du lundi 4 janvier 2027, terminée (frontière au 11).
const row = (date: string, prestation: string, days: number) => ({ person_id: 'P1', prestation_id: prestation, date, days })
const base = (patch: Partial<ActualEditState> = {}): ActualEditState => ({
  frontier: '2027-01-11',
  holidays: new Set(['2027-01-06']),
  people: [{ id: 'P1', first_name: 'Anne' }],
  weeks: [],
  actual: [],
  staffed: [row('2027-01-04', 'A', 1), row('2027-01-05', 'A', 0.5), row('2027-01-05', 'B', 0.5)],
  ...patch,
})

describe('Commande « saisie du réalisé »', () => {
  it('une semaine proposée passe en saisie : son staffing est recopié, puis la valeur change', () => {
    const r = applyActual(base(), { cells: [{ personId: 'P1', date: '2027-01-04', days: 0.5 }], scope: null })
    expect(r.message).toBe('1 cellule de réalisé modifiée (−0,5 j).')
    expect(r.snapshot.weeks).toEqual([{ personId: 'P1', monday: '2027-01-04', state: 'suggested', rows: [] }])
    expect(r.changes.weeks).toEqual([
      {
        personId: 'P1',
        monday: '2027-01-04',
        state: 'entered',
        rows: [row('2027-01-04', 'A', 0.5), row('2027-01-05', 'A', 0.5), row('2027-01-05', 'B', 0.5)],
      },
    ])
    // Annulation : la semaine redevient proposée.
    expect(restoreActualCells(r.snapshot).weeks[0]).toMatchObject({ state: 'suggested', rows: [] })
  })

  it('une semaine saisie fait foi ; un ajout va à la plus grosse part, ou à la prestation la plus staffée', () => {
    const s = base({ weeks: [{ person_id: 'P1', week_start: '2027-01-04' }], actual: [row('2027-01-05', 'B', 0.5)] })
    const r = applyActual(s, { cells: [{ personId: 'P1', date: '2027-01-05', days: 1 }], scope: null })
    expect(r.changes.weeks[0].rows).toEqual([row('2027-01-05', 'B', 1)])
    const empty = applyActual(s, { cells: [{ personId: 'P1', date: '2027-01-07', days: 1 }], scope: null })
    expect(empty.changes.weeks[0].rows).toEqual(expect.arrayContaining([row('2027-01-07', 'A', 1)]))
  })

  it('avec une prestation imposée, refuse plus de 1 j ce jour-là', () => {
    const r = applyActual(base(), { cells: [{ personId: 'P1', date: '2027-01-04', days: 0.5 }], scope: 'B' })
    expect(r.missing).toEqual([{ date: '2027-01-04', q: 0.5, why: 'plus de 1 j ce jour-là', who: 'Anne' }])
    expect(r.changes.weeks).toEqual([])
  })

  it('demande la prestation sans staffing ni réalisé dans la semaine', () => {
    const r = applyActual(base({ staffed: [] }), { cells: [{ personId: 'P1', date: '2027-01-04', days: 1 }], scope: null })
    expect(r.missing[0].why).toBe(NEED_PRESTATION)
  })

  it('refuse les semaines pas terminées, les fériés et le pas de 0,3 j', () => {
    const r = applyActual(base(), {
      cells: [
        { personId: 'P1', date: '2027-01-11', days: 1 },
        { personId: 'P1', date: '2027-01-06', days: 1 },
      ],
      scope: null,
    })
    expect(r.missing.map((m) => m.why)).toEqual(['semaine pas terminée', 'férié'])
    expect(() => applyActual(base(), { cells: [{ personId: 'P1', date: '2027-01-04', days: 0.3 }], scope: null })).toThrow('Charge au pas de 0,25 j')
  })

  it('une valeur inchangée ne fait pas passer la semaine en saisie', () => {
    const r = applyActual(base(), { cells: [{ personId: 'P1', date: '2027-01-04', days: 1 }], scope: null })
    expect(r.changed).toBe(0)
    expect(r.changes.weeks).toEqual([])
  })
})

describe('Semaines du réalisé', () => {
  it('matérialiser recopie le staffing ; abandonner remet la proposition', () => {
    expect(materializeWeek(base(), 'P1', '2027-01-04').weeks[0].rows).toHaveLength(3)
    expect(materializeWeek(base({ weeks: [{ person_id: 'P1', week_start: '2027-01-04' }] }), 'P1', '2027-01-04').weeks).toEqual([])
    expect(resetWeekToStaffing('P1', '2027-01-04')).toEqual({ weeks: [{ personId: 'P1', monday: '2027-01-04', state: 'suggested', rows: [] }] })
  })
})
