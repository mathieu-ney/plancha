import { describe, expect, it } from 'vitest'
import { easterSunday, frenchHolidays, holidaySet, holidaysOfYear, workingDays } from './holidays'
import { checkPhases, generateSprints } from './planning'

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
