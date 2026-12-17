import { describe, expect, it } from 'vitest'
import {
  addGenericResourceWithCell,
  pastePlannedCells,
  restorePlannedCells,
  setPlannedAbsences,
  setPlannedCell,
  type PlanEditState,
} from './planEdit'

// Janvier 2027, une phase, prestations A et B (2 j chacune) pour le rôle R, une ressource G1.
const base = (patch: Partial<PlanEditState> = {}): PlanEditState => ({
  holidays: new Set(['2027-01-06']),
  phases: [{ id: 'PH', s: '2027-01-04', e: '2027-01-29' }],
  prestations: [
    { id: 'A', phase_id: 'PH', label: 'Lot A' },
    { id: 'B', phase_id: 'PH', label: 'Lot B' },
  ],
  roles: [{ id: 'R', label: 'Développeur' }],
  resources: [{ id: 'G1', role_id: 'R', rank: 1, label: 'Développeur 1' }],
  lines: [
    { prestation_id: 'A', role_id: 'R', days: 2 },
    { prestation_id: 'B', role_id: 'R', days: 2 },
  ],
  loads: [],
  totals: [],
  absences: [],
  allocations: [],
  ...patch,
})

const load = (date: string, prestation: string, days: number, res = 'G1') => ({ prestation_id: prestation, generic_resource_id: res, date, days })

describe('Commande « saisie d’une case du plan »', () => {
  it('impute un ajout à la prestation qui manque le plus et passe le couple « retouché »', () => {
    const r = setPlannedCell(base({ totals: [{ prestation_id: 'A', role_id: 'R', days: 1.5 }] }), {
      resourceId: 'G1',
      date: '2027-01-05',
      days: 1,
      prestationFilter: null,
    })
    expect(r.message).toBe('+1 → Lot B')
    expect(r.changes.cells).toEqual([{ resourceId: 'G1', date: '2027-01-05' }])
    expect(r.changes.loads).toEqual([load('2027-01-05', 'B', 1)])
    expect(r.changes.allocations).toEqual([{ phase_id: 'PH', role_id: 'R', status: 'manual', strategy: null }])
  })

  it('garde la stratégie d’un couple déjà réparti', () => {
    const r = setPlannedCell(base({ allocations: [{ phase_id: 'PH', role_id: 'R', status: 'auto', strategy: 'smooth' }] }), {
      resourceId: 'G1',
      date: '2027-01-05',
      days: 0.5,
      prestationFilter: 'A',
    })
    expect(r.message).toBe('+0,5 → Lot A')
    expect(r.changes.allocations).toEqual([{ phase_id: 'PH', role_id: 'R', status: 'manual', strategy: 'smooth' }])
  })

  it('un retrait se prend sur la prestation en excédent, les autres parts restent telles quelles', () => {
    const s = base({
      loads: [load('2027-01-05', 'A', 0.5), load('2027-01-05', 'B', 0.5)],
      totals: [
        { prestation_id: 'A', role_id: 'R', days: 3 },
        { prestation_id: 'B', role_id: 'R', days: 1 },
      ],
    })
    const r = setPlannedCell(s, { resourceId: 'G1', date: '2027-01-05', days: 0.75, prestationFilter: null })
    expect(r.message).toBe('−0,25 → Lot A')
    expect(r.changes.loads).toEqual(expect.arrayContaining([load('2027-01-05', 'A', 0.25), load('2027-01-05', 'B', 0.5)]))
  })

  it('refuse fériés, week-ends, congés et le pas de 0,3 j', () => {
    const cell = (patch: Partial<Parameters<typeof setPlannedCell>[1]>, s = base()) =>
      () => setPlannedCell(s, { resourceId: 'G1', date: '2027-01-05', days: 1, prestationFilter: null, ...patch })
    expect(cell({ date: '2027-01-06' })).toThrow('Jour non ouvré')
    expect(cell({ date: '2027-01-09' })).toThrow('Jour non ouvré')
    expect(cell({ days: 0.3 })).toThrow('Charge au pas de 0,25 j')
    expect(cell({}, base({ absences: [{ generic_resource_id: 'G1', date: '2027-01-05', days: 0.5, manual: true }] }))).toThrow(
      'Congé de 0,5 j ce jour-là : 0,5 j de charge au plus.',
    )
    expect(cell({ prestationFilter: 'B' }, base({ loads: [load('2027-01-05', 'A', 0.5)] }))).toThrow('Plus de 1 j')
  })
})

describe('Commande « nouvelle ressource générique »', () => {
  it('crée le rang suivant du rôle et y saisit la charge', () => {
    const r = addGenericResourceWithCell(base(), { id: 'G2', roleId: 'R', date: '2027-01-05', days: 1, prestationFilter: null })
    expect(r).toMatchObject({ id: 'G2', label: 'Développeur 2', message: '+0,5 → Lot A, +0,5 → Lot B' })
    expect(r.changes.resources).toEqual([{ id: 'G2', role_id: 'R', rank: 2, label: 'Développeur 2' }])
    expect(r.changes.loads).toEqual([load('2027-01-05', 'A', 0.5, 'G2'), load('2027-01-05', 'B', 0.5, 'G2')])
    expect(() => addGenericResourceWithCell(base(), { id: 'G2', roleId: 'R', date: '2027-01-05', days: 0, prestationFilter: null })).toThrow(
      'Saisissez une charge',
    )
  })
})

describe('Commande « coller » (plan)', () => {
  it('saute les fériés, plafonne les congés, et l’annulation remet cases et état du couple', () => {
    const s = base({ absences: [{ generic_resource_id: 'G1', date: '2027-01-07', days: 0.5, manual: true }] })
    const r = pastePlannedCells(s, {
      cells: [
        { resourceId: 'G1', date: '2027-01-05', days: 1 },
        { resourceId: 'G1', date: '2027-01-06', days: 1 },
        { resourceId: 'G1', date: '2027-01-07', days: 1 },
      ],
      prestationFilter: null,
    })
    expect(r.message).toBe('2 cellules modifiées (+1,5 j).')
    expect(r.missing).toEqual([
      { date: '2027-01-06', q: 1, why: 'férié', who: 'Développeur 1' },
      { date: '2027-01-07', q: 0.5, why: 'congé', who: 'Développeur 1' },
    ])
    expect(r.snapshot.statuses).toEqual([{ phase_id: 'PH', role_id: 'R', before: null, strategy: null, after: 'manual' }])

    // Annulation sur la version après le collage.
    const after = base({
      loads: r.changes.loads,
      absences: s.absences,
      allocations: r.changes.allocations,
    })
    const back = restorePlannedCells(after, r.snapshot)
    expect(back.loads).toEqual([])
    expect(back.absences).toEqual(s.absences)
    expect(back.removedAllocations).toEqual([{ phase_id: 'PH', role_id: 'R' }])
  })

  it('Suppr retire aussi les congés ; l’annulation ne remet pas un état changé depuis', () => {
    const s = base({ absences: [{ generic_resource_id: 'G1', date: '2027-01-07', days: 1, manual: true }] })
    const r = pastePlannedCells(s, { cells: [{ resourceId: 'G1', date: '2027-01-07', days: 0 }], prestationFilter: null, clearAbsences: true })
    expect(r.changed).toBe(1)
    expect(r.changes.absenceCells).toEqual([{ resourceId: 'G1', date: '2027-01-07' }])
    expect(r.changes.absences).toEqual([])
    const back = restorePlannedCells(base({ allocations: [{ phase_id: 'PH', role_id: 'R', status: 'auto', strategy: null }] }), {
      ...r.snapshot,
      statuses: [{ phase_id: 'PH', role_id: 'R', before: null, strategy: null, after: 'manual' }],
    })
    expect(back.allocations).toEqual([])
    expect(back.removedAllocations).toEqual([])
  })
})

describe('Commande « congé C » (plan)', () => {
  it('pose le congé et retire la charge au-delà de 1 − congé', () => {
    const s = base({ loads: [load('2027-01-05', 'A', 1)], totals: [{ prestation_id: 'A', role_id: 'R', days: 1 }] })
    const r = setPlannedAbsences(s, { cells: [{ resourceId: 'G1', date: '2027-01-05' }], days: 0.5 })
    expect(r.message).toBe('Congé de 0,5 j saisi sur 1 jour. 0,5 j de Lot A retiré : à replacer.')
    expect(r.changes.absences).toEqual([{ generic_resource_id: 'G1', date: '2027-01-05', days: 0.5, manual: true }])
    expect(r.changes.loads).toEqual([load('2027-01-05', 'A', 0.5)])
    expect(r.gaps.get('G1')).toBe(-0.5)
  })

  it('refuse fériés et week-ends ; ne refait pas un congé déjà saisi', () => {
    const s = base({ absences: [{ generic_resource_id: 'G1', date: '2027-01-05', days: 1, manual: true }] })
    const r = setPlannedAbsences(s, {
      cells: [
        { resourceId: 'G1', date: '2027-01-05' },
        { resourceId: 'G1', date: '2027-01-06' },
        { resourceId: 'G1', date: '2027-01-09' },
      ],
      days: 1,
    })
    expect(r.changed).toBe(0)
    expect(r.missing.map((m) => m.why)).toEqual(['férié', 'férié'])
    expect(() => setPlannedAbsences(s, { cells: [], days: 2 })).toThrow('Congé au pas de 0,25 j')
  })
})
