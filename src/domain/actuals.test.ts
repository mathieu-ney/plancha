import { describe, expect, it } from 'vitest'
import { checkDay, personWeek } from './actuals'

const staffed = [
  { prestationId: 'A', date: '2026-11-30', days: 1 },
  { prestationId: 'A', date: '2026-12-01', days: 0.5 },
  { prestationId: 'B', date: '2026-12-01', days: 0.5 },
]

describe('Semaine de réalisé', () => {
  it('pré-remplie depuis le staffing tant que rien n’est saisi', () => {
    const w = personWeek('suggested', staffed, [])
    expect(w.map((l) => [l.prestationId, l.total, l.staffed])).toEqual([
      ['A', 1.5, 1.5],
      ['B', 0.5, 0.5],
    ])
  })

  it('une fois saisie, seule la saisie compte (zéros compris), le staffé reste en repère', () => {
    const w = personWeek('entered', staffed, [{ prestationId: 'A', date: '2026-11-30', days: 0.75 }])
    expect(w.map((l) => [l.prestationId, l.total, l.staffed])).toEqual([
      ['A', 0.75, 1.5],
      ['B', 0, 0.5],
    ])
  })

  it('une prestation hors staffing peut être ajoutée (décision 6)', () => {
    const w = personWeek('entered', [], [], ['C'])
    expect(w).toHaveLength(1)
    expect(w[0].prestationId).toBe('C')
  })

  it('refuse plus de 1 j par jour', () => {
    expect(checkDay(0.5, 0.5)).toBeNull()
    expect(checkDay(0.75, 0.5)).toMatch(/Plus de 1 j/)
    expect(checkDay(0, 0.3)).toMatch(/pas de 0,25/)
  })
})
