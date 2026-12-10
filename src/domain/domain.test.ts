import { describe, expect, it } from 'vitest'
import { easterSunday, frenchHolidays, holidaySet, holidaysOfYear, workingDays } from './holidays'
import { checkPhases, generateSprints } from './planning'
import { buildPlanTable, lineKey } from './planTable'
import { averageCjm, cjmAt } from './valuation'

describe('fériés', () => {
  it('calcule Pâques', () => {
    expect(easterSunday(2026)).toBe('2026-04-05')
    expect(easterSunday(2027)).toBe('2027-03-28')
    expect(easterSunday(2024)).toBe('2024-03-31')
  })

  it('liste les 11 fériés français', () => {
    const h = frenchHolidays(2026).map((x) => x.date)
    expect(h).toHaveLength(11)
    expect(h).toContain('2026-04-06') // lundi de Pâques
    expect(h).toContain('2026-05-14') // Ascension
    expect(h).toContain('2026-05-25') // Pentecôte
  })

  it('applique ajouts et retraits', () => {
    const o = [
      { date: '2026-05-25', kind: 'removed' as const, label: '' },
      { date: '2026-12-24', kind: 'added' as const, label: 'Pont' },
    ]
    const list = holidaysOfYear(2026, o)
    expect(list.find((x) => x.date === '2026-05-25')?.kind).toBe('removed')
    expect(list.find((x) => x.date === '2026-12-24')?.kind).toBe('added')
    const set = holidaySet('2026-01-01', '2026-12-31', o)
    expect(set.has('2026-05-25')).toBe(false)
    expect(set.has('2026-12-24')).toBe(true)
  })

  it('compte les jours ouvrés', () => {
    const set = holidaySet('2026-07-01', '2026-07-31', [])
    // juillet 2026 : 23 jours de semaine, dont le 14 férié
    expect(workingDays('2026-07-01', '2026-07-31', set)).toHaveLength(22)
  })
})

describe('sprints', () => {
  it('génère des sprints de 3 semaines du lundi au vendredi, sans Sprint 0', () => {
    const s = generateSprints('2026-08-31', 3, '2027-02-12')
    expect(s).toHaveLength(8)
    expect(s[0]).toEqual({ number: 1, start_date: '2026-08-31', end_date: '2026-09-18' })
    expect(s[7]).toEqual({ number: 8, start_date: '2027-01-25', end_date: '2027-02-12' })
  })
})

describe('phases', () => {
  const project = { start_date: '2026-06-01', end_date: '2026-07-31' }
  it('accepte des phases contiguës (vendredi → lundi)', () => {
    expect(
      checkPhases(project, [
        { name: 'A', start_date: '2026-06-01', end_date: '2026-06-26' },
        { name: 'B', start_date: '2026-06-29', end_date: '2026-07-31' },
      ]),
    ).toEqual([])
  })
  it('signale trou et chevauchement', () => {
    const issues = checkPhases(project, [
      { name: 'A', start_date: '2026-06-01', end_date: '2026-06-24' },
      { name: 'B', start_date: '2026-06-29', end_date: '2026-07-15' },
      { name: 'C', start_date: '2026-07-10', end_date: '2026-07-31' },
    ])
    expect(issues.map((i) => i.message)).toEqual(['Trou entre A et B.', 'C chevauche B.'])
  })
})

describe('valorisation', () => {
  const cjm = [
    { amount: 480, effective_date: '2026-06-01' },
    { amount: 500, effective_date: '2027-01-01' },
  ]
  it('prend le CJM de date d\'effet la plus récente ≤ jour', () => {
    expect(cjmAt(cjm, '2026-05-31')).toBeUndefined()
    expect(cjmAt(cjm, '2026-12-31')).toBe(480)
    expect(cjmAt(cjm, '2027-01-04')).toBe(500)
  })
  it('moyenne le CJM sur les jours ouvrés', () => {
    expect(averageCjm(cjm, ['2026-12-30', '2026-12-31', '2027-01-04', '2027-01-05'], '2026-12-30')).toEqual({
      value: 490,
      missing: false,
    })
    expect(averageCjm(cjm, ['2026-05-29', '2026-06-01'], '2026-05-29').missing).toBe(true)
  })

  it('calcule coût, marge et totaux du tableau', () => {
    const t = buildPlanTable(
      {
        phases: [{ id: 'ph', name: 'Réalisation', start_date: '2026-09-07', end_date: '2026-09-11' }],
        prestations: [
          { id: 'a', phase_id: 'ph', label: 'Lot A', sort_order: 1 },
          { id: 'b', phase_id: 'ph', label: 'Lot B', sort_order: 2 },
        ],
        roles: [
          { id: 'dev', code: 'Dev', cjm },
          { id: 'cp', code: 'CP', cjm: [{ amount: 600, effective_date: '2026-01-01' }] },
        ],
        holidays: new Set(),
      },
      {
        budgets: new Map([['a', 10000]]), // rien pour b dans la version
        lines: new Map([
          [lineKey('a', 'dev'), 10],
          [lineKey('a', 'cp'), 2.5],
        ]),
        extraCosts: [{ id: 'x', prestation_id: 'a', label: 'Licence', category: 'licence', amount: 500 }],
      },
    )
    const row = t.phases[0].rows
    // b appartient au projet : elle figure dans la version, à 0.
    expect(row.map((r) => r.id)).toEqual(['a', 'b'])
    expect(row[1].figures).toMatchObject({ budget: 0, days: 0, extraCost: 0 })
    expect(row[0].figures.teamCost).toBe(10 * 480 + 2.5 * 600)
    expect(row[0].figures.margin).toBe(10000 - 6300 - 500)
    expect(row[0].figures.rate).toBeCloseTo(0.32)
    expect(t.totals.days).toBe(12.5)
    expect(t.totals.byRole).toEqual({ dev: 10, cp: 2.5 })
  })
})

describe('Numéro de semaine ISO', () => {
  it('suit la norme ISO 8601', async () => {
    const { isoWeek } = await import('./dates')
    expect(isoWeek('2026-11-30')).toBe(49)
    expect(isoWeek('2026-12-09')).toBe(50)
    expect(isoWeek('2026-01-01')).toBe(1)
    expect(isoWeek('2027-01-01')).toBe(53)
    expect(isoWeek('2027-01-04')).toBe(1)
    expect(isoWeek('2026-06-01')).toBe(23)
  })
})
