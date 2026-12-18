import { describe, expect, it } from 'vitest'
import {
  assignGeneric,
  moveLeaveLoad,
  pasteStaffedCells,
  previewLeaveMove,
  restoreStaffedCells,
  restoreStaffedLeave,
  setStaffedLeave,
  staffCell,
  staffPeriod,
  type StaffingState,
} from './staffingModel'

// Janvier 2027 : lundi 4 → vendredi 29, une phase, deux prestations A (10 j) et B (5 j) pour le rôle R.
const base = (patch: Partial<StaffingState> = {}): StaffingState => ({
  projectId: 'pj',
  project: { s: '2027-01-04', e: '2027-01-29' },
  frontier: '2027-01-04',
  hasReference: true,
  prestationOrder: ['A', 'B'],
  lines: [
    { prestation_id: 'A', role_id: 'R', days: 10 },
    { prestation_id: 'B', role_id: 'R', days: 5 },
  ],
  resources: [{ id: 'G1', role_id: 'R', rank: 1, label: 'R 1' }],
  planned: [],
  staffed: [],
  timeOff: [],
  members: [
    { person_id: 'P1', role_id: 'R', first_name: 'Anne' },
    { person_id: 'P2', role_id: 'R', first_name: 'Bruno' },
  ],
  prestations: [
    { id: 'A', phase_id: 'PH', label: 'Lot A' },
    { id: 'B', phase_id: 'PH', label: 'Lot B' },
  ],
  phases: [{ id: 'PH', s: '2027-01-04', e: '2027-01-29' }],
  overrides: [],
  ...patch,
})

const staffed = (person: string, date: string, prestation: string, days: number, generic: string | null = null) => ({
  person_id: person,
  date,
  prestation_id: prestation,
  generic_resource_id: generic,
  days,
})

describe('Commande « saisie d’une case du staffing »', () => {
  it('impute d’abord le reste à pourvoir du jour, en couvrant la ressource générique', () => {
    const s = base({ planned: [{ prestation_id: 'B', generic_resource_id: 'G1', date: '2027-01-05', days: 1 }] })
    const r = staffCell(s, { personId: 'P1', date: '2027-01-05', days: 1, prestationFilter: null })
    expect(r.message).toBe('+1 → Lot B')
    expect(r.changes.keys).toEqual([{ personId: 'P1', date: '2027-01-05' }])
    expect(r.changes.rows).toEqual([staffed('P1', '2027-01-05', 'B', 1, 'G1')])
  })

  it('sans reste à pourvoir, impute à la prestation qui manque le plus', () => {
    const r = staffCell(base(), { personId: 'P1', date: '2027-01-05', days: 0.5, prestationFilter: null })
    expect(r.message).toBe('+0,5 → Lot A')
    expect(r.changes.rows).toEqual([staffed('P1', '2027-01-05', 'A', 0.5)])
  })

  it('avec un filtre, ne change que la part de la prestation', () => {
    const s = base({ staffed: [staffed('P1', '2027-01-05', 'A', 0.5)] })
    const r = staffCell(s, { personId: 'P1', date: '2027-01-05', days: 0.25, prestationFilter: 'B' })
    expect(r.message).toBe('+0,25 → Lot B')
    expect(r.changes.rows).toEqual(expect.arrayContaining([staffed('P1', '2027-01-05', 'A', 0.5), staffed('P1', '2027-01-05', 'B', 0.25)]))
  })

  it('refuse le pas de 0,3 j, plus de 1 j, les semaines terminées, les fériés et les congés', () => {
    const cell = (patch: Partial<Parameters<typeof staffCell>[1]>, s = base()) =>
      () => staffCell(s, { personId: 'P1', date: '2027-01-05', days: 1, prestationFilter: null, ...patch })
    expect(cell({ days: 0.3 })).toThrow('Charge au pas de 0,25 j, 1 j au plus.')
    expect(cell({ days: 1.25 })).toThrow('Charge au pas de 0,25 j, 1 j au plus.')
    expect(cell({}, base({ frontier: '2027-01-11' }))).toThrow('Semaine terminée')
    expect(cell({}, base({ overrides: [{ date: '2027-01-05', kind: 'added', label: 'Pont' }] }))).toThrow('est férié')
    expect(cell({}, base({ timeOff: [{ person_id: 'P1', date: '2027-01-05', days: 1 }] }))).toThrow('congé toute la journée')
    expect(cell({}, base({ timeOff: [{ person_id: 'P1', date: '2027-01-05', days: 0.5 }] }))).toThrow('0,5 j disponible au plus')
  })

  it('refuse une personne qui n’est pas membre du projet', () => {
    expect(() => staffCell(base(), { personId: 'X', date: '2027-01-05', days: 1, prestationFilter: null })).toThrow('pas membre')
  })
})

describe('Commande « saisie par période »', () => {
  it('place X j par jour ouvré, signale fériés et congés sans les reporter', () => {
    const s = base({
      overrides: [{ date: '2027-01-06', kind: 'added', label: 'Pont' }],
      timeOff: [{ person_id: 'P1', date: '2027-01-07', days: 0.5 }],
    })
    const r = staffPeriod(s, { personId: 'P1', from: '2027-01-04', to: '2027-01-10', daysPerDay: 1, prestationFilter: null })
    expect(r.message).toMatch(/^3,5 j staffés\. 1,5 j non placés : 06\/01 férié, 07\/01 congé\.$/)
    expect(r.changes.rows.reduce((a, x) => a + x.days, 0)).toBe(3.5)
  })

  it('0 efface la période ; une période terminée est refusée', () => {
    const s = base({ staffed: [staffed('P1', '2027-01-05', 'A', 1)] })
    const r = staffPeriod(s, { personId: 'P1', from: '2027-01-04', to: '2027-01-08', daysPerDay: 0, prestationFilter: null })
    expect(r.message).toBe('Période effacée.')
    expect(r.changes.rows).toEqual([])
    expect(() =>
      staffPeriod(base({ frontier: '2027-01-11' }), { personId: 'P1', from: '2027-01-04', to: '2027-01-08', daysPerDay: 1, prestationFilter: null }),
    ).toThrow('Semaine terminée')
  })
})

describe('Commande « affecter une ressource générique »', () => {
  it('reprend le reste à pourvoir jour par jour, dans la limite des disponibilités', () => {
    const s = base({
      planned: [
        { prestation_id: 'A', generic_resource_id: 'G1', date: '2027-01-05', days: 1 },
        { prestation_id: 'A', generic_resource_id: 'G1', date: '2027-01-06', days: 1 },
      ],
      timeOff: [{ person_id: 'P2', date: '2027-01-06', days: 1 }],
    })
    const r = assignGeneric(s, { genericId: 'G1', personId: 'P2', from: '2027-01-04', to: '2027-01-29' })
    expect(r.message).toBe('1 j affectés. 1 j non placé : 06/01 congé : ils restent à pourvoir.')
    expect(r.changes.rows).toEqual([staffed('P2', '2027-01-05', 'A', 1, 'G1')])
  })

  it('refuse sans version enregistrée', () => {
    expect(() => assignGeneric(base({ hasReference: false }), { genericId: 'G1', personId: 'P2', from: '2027-01-04', to: '2027-01-29' })).toThrow(
      'Aucune version',
    )
  })
})

describe('Commande « coller » (staffing)', () => {
  it('écrase, saute les fériés, plafonne les congés et garde l’état d’avant', () => {
    const s = base({
      staffed: [staffed('P1', '2027-01-05', 'A', 1)],
      overrides: [{ date: '2027-01-06', kind: 'added', label: 'Pont' }],
      timeOff: [{ person_id: 'P1', date: '2027-01-07', days: 0.5 }],
    })
    const r = pasteStaffedCells(s, {
      cells: [
        { personId: 'P1', date: '2027-01-05', days: 0.5 },
        { personId: 'P1', date: '2027-01-06', days: 1 },
        { personId: 'P1', date: '2027-01-07', days: 1 },
      ],
      prestationFilter: null,
    })
    expect(r.message).toBe('2 cellules modifiées (+0 j).')
    expect(r.missing).toEqual([
      { date: '2027-01-06', q: 1, why: 'férié', who: 'Anne' },
      { date: '2027-01-07', q: 0.5, why: 'congé', who: 'Anne' },
    ])
    expect(r.gaps.get('P1')).toBe(0)
    expect(r.snapshot.rows).toEqual([staffed('P1', '2027-01-05', 'A', 1)])
    expect(restoreStaffedCells(r.snapshot)).toEqual({ keys: r.snapshot.keys, rows: r.snapshot.rows })
  })

  it('ne touche pas aux semaines terminées', () => {
    const r = pasteStaffedCells(base({ frontier: '2027-01-11' }), {
      cells: [{ personId: 'P1', date: '2027-01-05', days: 1 }],
      prestationFilter: null,
    })
    expect(r.changed).toBe(0)
    expect(r.missing[0].why).toBe('semaine terminée')
    expect(r.changes.keys).toEqual([])
  })
})

describe('Commande « congé C » (staffing)', () => {
  it('pose le congé et retire la charge qui dépasse : elle redevient à pourvoir', () => {
    const s = base({ staffed: [staffed('P1', '2027-01-07', 'A', 1)] })
    const r = setStaffedLeave(s, { cells: [{ personId: 'P1', date: '2027-01-07' }], days: 1 })
    expect(r.message).toBe('1 jour de congé saisi. 1 j de Lot A retiré : il reste à pourvoir.')
    expect(r.timeOffChanges).toEqual({ keys: [{ personId: 'P1', date: '2027-01-07' }], rows: [{ person_id: 'P1', date: '2027-01-07', days: 1 }] })
    expect(r.changes).toEqual({ keys: [{ personId: 'P1', date: '2027-01-07' }], rows: [] })
    expect(r.gaps.get('P1')).toBe(-1)
    // Annulation : congé retiré, charge remise.
    const back = restoreStaffedLeave(r.snapshot)
    expect(back.timeOffChanges.rows).toEqual([])
    expect(back.changes.rows).toEqual([staffed('P1', '2027-01-07', 'A', 1)])
  })

  it('refuse fériés et semaines terminées ; 0 retire le congé', () => {
    const s = base({ frontier: '2027-01-11', timeOff: [{ person_id: 'P1', date: '2027-01-12', days: 1 }] })
    const r = setStaffedLeave(s, {
      cells: [
        { personId: 'P1', date: '2027-01-05' },
        { personId: 'P1', date: '2027-01-16' },
      ],
      days: 1,
    })
    expect(r.missing.map((m) => m.why)).toEqual(['semaine terminée', 'férié'])
    const off = setStaffedLeave(s, { cells: [{ personId: 'P1', date: '2027-01-12' }], days: 0 })
    expect(off.message).toBe('1 congé retiré.')
    expect(off.timeOffChanges).toEqual({ keys: [{ personId: 'P1', date: '2027-01-12' }], rows: [] })
    expect(() => setStaffedLeave(s, { cells: [], days: 0.3 })).toThrow('Congé au pas de 0,25 j')
  })
})

describe('Commande « Déplacer… » (charge sur un congé)', () => {
  const s = base({
    staffed: [staffed('P1', '2027-01-07', 'A', 1), staffed('P1', '2027-01-08', 'A', 0.5)],
    timeOff: [{ person_id: 'P1', date: '2027-01-07', days: 1 }],
  })

  it('plus tard : sur les prochains jours libres de la phase', () => {
    const r = moveLeaveLoad(s, { personId: 'P1', dates: ['2027-01-07'], target: { kind: 'later' } })
    expect(r.message).toBe('1 j déplacé (du 08/01 au 11/01).')
    const rows = r.changes.rows.filter((x) => x.days > 0)
    expect(rows).toEqual(expect.arrayContaining([staffed('P1', '2027-01-08', 'A', 1), staffed('P1', '2027-01-11', 'A', 0.5)]))
  })

  it('sur une autre personne du même rôle, et aperçu sans écrire', () => {
    const r = moveLeaveLoad(s, { personId: 'P1', dates: ['2027-01-07'], target: { kind: 'person', personId: 'P2' } })
    expect(r.message).toBe('1 j déplacé (le 07/01).')
    expect(r.changes.rows).toEqual([staffed('P2', '2027-01-07', 'A', 1)])
    const p = previewLeaveMove(s, 'P1', ['2027-01-07'])
    expect(p.later.placed).toBe(1)
    expect(p.others).toEqual([{ personId: 'P2', plan: { excess: 1, placed: 1, missing: 0, to: ['2027-01-07'] } }])
  })

  it('rien à déplacer sans dépassement', () => {
    expect(moveLeaveLoad(base(), { personId: 'P1', dates: ['2027-01-07'], target: { kind: 'later' } }).message).toBe('Rien à déplacer.')
  })
})

describe('Index gardés d’une commande à l’autre (lot D)', () => {
  it('une commande ne modifie pas l’état partagé : la suivante donne le même résultat que sur un état neuf', () => {
    const rows = [
      staffed('P1', '2027-01-05', 'A', 0.5, 'G1'),
      staffed('P2', '2027-01-05', 'B', 1, 'G1'),
      staffed('P1', '2027-01-06', 'B', 0.5),
    ]
    const planned = [
      { prestation_id: 'A', generic_resource_id: 'G1', date: '2027-01-05', days: 1 },
      { prestation_id: 'B', generic_resource_id: 'G1', date: '2027-01-05', days: 1 },
      { prestation_id: 'A', generic_resource_id: 'G1', date: '2027-01-07', days: 1 },
    ]
    const shared = base({ staffed: rows, planned })
    const fresh = () => base({ staffed: rows.map((r) => ({ ...r })), planned: planned.map((p) => ({ ...p })) })
    // Plusieurs commandes sur le même état : chacune part d'une copie des index.
    staffCell(shared, { personId: 'P1', date: '2027-01-05', days: 1, prestationFilter: null })
    staffCell(shared, { personId: 'P2', date: '2027-01-07', days: 1, prestationFilter: null })
    staffPeriod(shared, { personId: 'P1', from: '2027-01-05', to: '2027-01-08', daysPerDay: 0.25, prestationFilter: null })
    for (const cmd of [
      { personId: 'P1', date: '2027-01-05', days: 1, prestationFilter: null },
      { personId: 'P2', date: '2027-01-07', days: 0.75, prestationFilter: 'A' },
      { personId: 'P1', date: '2027-01-06', days: 0, prestationFilter: null },
    ]) {
      expect(staffCell(shared, cmd)).toEqual(staffCell(fresh(), cmd))
    }
    // Totaux par prestation (choix de la prestation qui manque le plus) : pas repris d'une commande à l'autre.
    const lines = [
      { prestation_id: 'A', role_id: 'R', days: 2 },
      { prestation_id: 'B', role_id: 'R', days: 1.5 },
    ]
    const empty = base({ lines, staffed: [] })
    const second = { personId: 'P2', date: '2027-01-08', days: 1, prestationFilter: null }
    staffCell(empty, { personId: 'P1', date: '2027-01-07', days: 1, prestationFilter: null }) // construit l'index
    staffCell(empty, { personId: 'P1', date: '2027-01-11', days: 1, prestationFilter: null }) // part d'une copie
    expect(staffCell(empty, second)).toEqual(staffCell(base({ lines, staffed: [] }), second))
    // Membres changés : les totaux par rôle ne sont pas repris de l'index.
    const otherRoles = { ...shared, members: [{ person_id: 'P1', role_id: 'R', first_name: 'Anne' }] }
    const cmd = { personId: 'P1', date: '2027-01-07', days: 1, prestationFilter: null }
    expect(staffCell(otherRoles, cmd)).toEqual(staffCell({ ...fresh(), members: otherRoles.members }, cmd))
  })
})
