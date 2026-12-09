import { describe, expect, it } from 'vitest'
import { bucketsOf, coverDay, imputeStaffing } from './staffing'

describe('Imputation d’une saisie de staffing', () => {
  const order = ['A', 'B', 'C']
  it('remplace d’abord ce qui reste à pourvoir ce jour-là', () => {
    // A manque le plus sur la ligne, mais ce jour-là le plan porte B.
    const r = imputeStaffing({
      order,
      dayRemaining: new Map([['B', 3]]),
      deficit: new Map([['A', 40], ['B', 10], ['C', 0]]),
      parts: new Map(),
      delta: 4,
    })
    expect(Object.fromEntries(r.moves)).toEqual({ B: 3, A: 1 })
  })

  it('sans reste à pourvoir le jour, va à la prestation qui manque le plus', () => {
    const r = imputeStaffing({
      order,
      dayRemaining: new Map(),
      deficit: new Map([['A', 2], ['B', 8], ['C', 8]]),
      parts: new Map(),
      delta: 2,
    })
    expect(Object.fromEntries(r.moves)).toEqual({ B: 1, C: 1 })
  })

  it('un retrait part de la prestation en excédent', () => {
    const r = imputeStaffing({
      order,
      dayRemaining: new Map(),
      deficit: new Map([['A', 4], ['B', -2]]),
      parts: new Map([['A', 2], ['B', 2]]),
      delta: -1,
    })
    expect(Object.fromEntries(r.parts)).toEqual({ A: 2, B: 1 })
  })
})

describe('Couverture des ressources génériques', () => {
  it('couvre dans l’ordre de préférence, le reliquat hors couverture', () => {
    const parts = coverDay(
      new Map([['A', 4], ['B', 1]]),
      new Map([['A', [{ genericId: 'g2', q: 1 }, { genericId: 'g1', q: 2 }]]]),
    )
    expect(parts).toEqual([
      { prestationId: 'A', genericId: 'g2', q: 1 },
      { prestationId: 'A', genericId: 'g1', q: 2 },
      { prestationId: 'A', genericId: null, q: 1 },
      { prestationId: 'B', genericId: null, q: 1 },
    ])
  })
})

describe('Échelles', () => {
  const days = ['2026-06-29', '2026-06-30', '2026-07-01', '2026-07-02']
  it('Sprint : les jours hors sprints en tête', () => {
    const { periods, keyOf } = bucketsOf(
      'sprint',
      days,
      [{ id: 's1', number: 1, start_date: '2026-07-01', end_date: '2026-07-21' }],
      [],
    )
    expect(periods.map((p) => p.label)).toEqual(['Hors sprints', 'S1'])
    expect(keyOf('2026-06-30')).toBe('hors')
  })
  it('Mois', () => {
    const { periods } = bucketsOf('month', days, [], [])
    expect(periods.map((p) => [p.start, p.end])).toEqual([
      ['2026-06-29', '2026-06-30'],
      ['2026-07-01', '2026-07-02'],
    ])
  })
})
