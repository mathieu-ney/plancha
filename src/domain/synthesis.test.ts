import { describe, expect, it } from 'vitest'
import { buildAlerts, buildProjectSynthesis, groupPeriods, remainingToStaff, trimToCapacity, type SynthesisInput } from './synthesis'

const base = (over: Partial<SynthesisInput> = {}): SynthesisInput => ({
  today: '2026-03-11',
  threshold: 0.2,
  phases: [{ id: 'ph', name: 'Réalisation', start_date: '2026-03-02', end_date: '2026-03-20' }],
  prestations: [{ id: 'p1', phase_id: 'ph', label: 'Lot 1', sort_order: 1 }],
  roles: [{ id: 'dev', code: 'Dev', label: 'Développeur', cjm: [{ amount: 500, effective_date: '2026-01-01' }] }],
  holidays: new Set(),
  ref: { budgets: new Map([['p1', 10000]]), lines: new Map([['p1|dev', 10]]), extraCosts: [] },
  planMargin: { value: 5000, rate: 0.5 },
  resources: [{ id: 'g1', role_id: 'dev', label: 'Dev1', rank: 1 }],
  planned: ['02', '03', '04', '05', '06', '09', '10', '11', '12', '13'].map((d) => ({
    prestation_id: 'p1',
    generic_resource_id: 'g1',
    date: `2026-03-${d}`,
    days: 1,
  })),
  staffed: [],
  actual: [],
  validated: new Set(),
  entered: new Set(),
  memberRole: new Map([['hugo', 'dev']]),
  memberName: new Map([['hugo', 'Hugo']]),
  extraActual: [],
  timeOff: new Map(),
  elsewhere: [],
  ...over,
})

/** Hugo staffé sur les jours planifiés de Dev1. */
const staffedHugo = (dates: string[]) =>
  dates.map((d) => ({ prestation_id: 'p1', person_id: 'hugo', generic_resource_id: 'g1', date: `2026-03-${d}`, days: 1 }))

describe('Vue Projet', () => {
  it('prévu = staffing + reste à pourvoir ; consommé = réalisé validé', () => {
    const s = buildProjectSynthesis(
      base({
        staffed: staffedHugo(['02', '03', '04', '05', '06']),
        actual: ['02', '03', '04', '05', '06'].map((d) => ({ prestation_id: 'p1', person_id: 'hugo', date: `2026-03-${d}`, days: 1 })),
        validated: new Set(['hugo|2026-03-02']),
      }),
    )
    const p = s.phases[0].prestations[0]
    expect(p.days).toEqual({ plan: 10, prevu: 10, actual: 5, raf: 5 })
    expect(p.money.consumed).toBe(2500)
    // Attendu à date : jusqu'à la fin de la semaine terminée (5 jours planifiés).
    expect(p.money.expected).toBe(2500)
    // Coût final : 5 j réalisés + 5 j restant à pourvoir.
    expect(p.money.finalCost).toBe(5000)
    expect(p.money.margin).toBe(5000)
    expect(s.whereNow.label).toBe('Conforme')
    expect(s.whereNow.cutoff).toBe('2026-03-08')
    expect(s.whereGoing.verdict).toBe('good')
    expect(p.roles[0]).toMatchObject({ roleId: 'dev', toStaff: 5, arrival: '2026-03-02', departure: '2026-03-13' })
  })

  it('une semaine non validée reste au coût staffé, pas au consommé', () => {
    const s = buildProjectSynthesis(
      base({
        staffed: staffedHugo(['02', '03']),
        actual: [{ prestation_id: 'p1', person_id: 'hugo', date: '2026-03-02', days: 1 }],
      }),
    )
    const p = s.phases[0].prestations[0]
    expect(p.money.consumed).toBe(0)
    expect(p.money.finalCost).toBe(5000)
  })

  it('reste à pourvoir = plan − staffing qui couvre la ressource générique', () => {
    const r = remainingToStaff({ planned: base().planned, staffed: staffedHugo(['02']).map((s) => ({ ...s, days: 0.5 })) })
    expect(r.reduce((a, b) => a + b.days, 0)).toBe(9.5)
  })
})

describe('Alertes', () => {
  it('total différent du plan, poste à pourvoir bientôt', () => {
    const a = buildAlerts(base({ staffed: staffedHugo(['02', '03']) }), 'Projet')
    expect(a.find((x) => x.kind === 'total')).toMatchObject({ plan: 10, staffed: 2, toStaff: 8 })
    expect(a.some((x) => x.kind === 'soon')).toBe(false)
  })

  it('charge sur un congé et surcharge, regroupées par période', () => {
    const a = buildAlerts(
      base({
        staffed: staffedHugo(['11', '12', '13']),
        timeOff: new Map([
          ['hugo|2026-03-12', 1],
          ['hugo|2026-03-13', 0.5],
        ]),
        elsewhere: [{ person_id: 'hugo', date: '2026-03-11', project: 'Autre', days: 0.5 }],
      }),
      'Projet',
    )
    expect(a.find((x) => x.kind === 'leave')).toMatchObject({ from: '2026-03-12', to: '2026-03-13', excess: 1.5, reason: 'congé' })
    expect(a.find((x) => x.kind === 'overload')).toMatchObject({ from: '2026-03-11', days: 1, max: 1.5 })
  })

  it('hors phase et réalisé non validé', () => {
    const a = buildAlerts(
      base({
        today: '2026-03-18',
        staffed: [
          ...staffedHugo(['09']),
          { prestation_id: 'p1', person_id: 'hugo', generic_resource_id: null, date: '2026-03-23', days: 1 },
        ],
      }),
      'Projet',
    )
    expect(a.find((x) => x.kind === 'outside')).toMatchObject({ after: 1, from: '2026-03-23' })
    expect(a.find((x) => x.kind === 'unvalidated')).toMatchObject({ week: '2026-03-09', people: ['Hugo'] })
  })

  it('groupe des dates en périodes de jours ouvrés', () => {
    expect(groupPeriods(['2026-03-13', '2026-03-16', '2026-03-18'], new Set())).toEqual([
      ['2026-03-13', '2026-03-16'],
      ['2026-03-18'],
    ])
  })

  it('ramène une journée à sa capacité en retirant sur la prestation la plus chargée', () => {
    const r = trimToCapacity(
      new Map([
        ['a', 1],
        ['b', 3],
      ]),
      2,
    )
    expect([...r.kept]).toEqual([
      ['a', 1],
      ['b', 1],
    ])
    expect([...r.removed]).toEqual([['b', 2]])
  })
})

describe('Poste à pourvoir bientôt', () => {
  it('ne concerne pas une ressource déjà commencée', () => {
    // Dev1 commence le 02/03 : au 11/03, son reste à pourvoir n'est pas une arrivée.
    const a = buildAlerts(base({ today: '2026-03-11', planned: base().planned }), 'Projet')
    expect(a.some((x) => x.kind === 'soon')).toBe(false)
    const b = buildAlerts(base({ today: '2026-02-20' }), 'Projet')
    expect(b.find((x) => x.kind === 'soon')).toMatchObject({ genericId: 'g1', date: '2026-03-02' })
  })
})
