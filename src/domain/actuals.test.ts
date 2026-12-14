import { describe, expect, it } from 'vitest'
import { imputeActual, isActualDay, uncheckedWeeks } from './actuals'

describe('Réalisé saisi dans le calendrier (1.6)', () => {
  it('frontière : seules les semaines terminées sont en réalisé', () => {
    expect(isActualDay('2026-12-11', '2026-12-14')).toBe(true)
    expect(isActualDay('2026-12-14', '2026-12-14')).toBe(false)
  })

  it('un ajout va à la plus grosse part du jour', () => {
    const r = imputeActual(new Map([['A', 1], ['B', 2]]), 4, null)!
    expect(Object.fromEntries(r)).toEqual({ A: 1, B: 3 })
  })

  it('sans part ce jour-là, à la prestation la plus staffée de la semaine', () => {
    expect(Object.fromEntries(imputeActual(new Map(), 2, 'C')!)).toEqual({ C: 2 })
  })

  it('sans part ni staffing de la semaine : la prestation est à choisir', () => {
    expect(imputeActual(new Map(), 2, null)).toBeNull()
  })

  it('un retrait est pris sur les plus grosses parts', () => {
    const r = imputeActual(new Map([['A', 1], ['B', 2]]), 1, null)!
    expect(Object.fromEntries(r)).toEqual({ A: 1, B: 0 })
  })

  it('0 efface toutes les parts', () => {
    expect(Object.fromEntries(imputeActual(new Map([['A', 1], ['B', 2]]), 0, null)!)).toEqual({ A: 0, B: 0 })
  })
})

describe('Réalisé vérifié jusqu’au (1.7)', () => {
  it('sans date, toutes les semaines terminées sont non vérifiées', () => {
    expect(uncheckedWeeks('2026-11-18', '2026-12-14', null)).toEqual(['2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07'])
  })
  it('vérifié jusqu’au vendredi 27/11 : restent les semaines du 30/11 et du 07/12', () => {
    expect(uncheckedWeeks('2026-11-18', '2026-12-14', '2026-11-27')).toEqual(['2026-11-30', '2026-12-07'])
  })
  it('une date en milieu de semaine laisse la semaine non vérifiée', () => {
    expect(uncheckedWeeks('2026-11-18', '2026-12-14', '2026-12-09')).toEqual(['2026-12-07'])
  })
  it('vérifié jusqu’à la dernière semaine terminée : rien', () => {
    expect(uncheckedWeeks('2026-11-18', '2026-12-14', '2026-12-11')).toEqual([])
  })
})
