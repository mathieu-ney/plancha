import { describe, expect, it } from 'vitest'
import { daysToFte, fteToDays } from './fte'

describe('ETP', () => {
  it('1 ETP = tous les jours ouvrés de la période', () => {
    expect(fteToDays(1, 19)).toBe(19)
    expect(daysToFte(19, 19)).toBe(1)
  })
  it('arrondit au 0,25 j', () => {
    expect(fteToDays(0.33, 19)).toBe(6.25) // 6,27 j
    expect(fteToDays(0.5, 19)).toBe(9.5)
  })
  it('période vide : 0 ETP', () => {
    expect(daysToFte(5, 0)).toBe(0)
  })
})
