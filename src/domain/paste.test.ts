import { describe, expect, it } from 'vitest'
import { coversWholeWeeks, describeUnplaced, eraseWrites, makeBlock, planPaste, planRepeat, selectionStats } from './paste'

// Semaine du lundi 2 mars 2026.
const week = (row: number, monday: string, values: number[]) =>
  values.map((value, i) => ({ row, date: `2026-03-0${Number(monday.slice(8)) + i}`, value }))

describe('Copier-coller', () => {
  it('aligne sur les jours de la semaine : un lundi se colle sur un lundi', () => {
    const b = makeBlock([{ row: 0, date: '2026-03-02', value: 1 }, { row: 0, date: '2026-03-03', value: 0.5 }])!
    // Collé depuis un mercredi : le bloc arrive sur le lundi et le mardi de cette semaine-là.
    const w = planPaste(b, { row: 2, date: '2026-03-11' }, 5)
    expect(w).toEqual([
      { row: 2, date: '2026-03-09', value: 1 },
      { row: 2, date: '2026-03-10', value: 0.5 },
    ])
  })

  it('répète le bloc pour remplir une destination plus grande (lignes et semaines)', () => {
    const b = makeBlock(week(0, '2026-03-02', [1, 1, 0, 0, 0]))!
    const w = planPaste(b, { row: 1, date: '2026-03-09' }, 10, {
      rowFrom: 1,
      rowTo: 2,
      dateFrom: '2026-03-09',
      dateTo: '2026-03-20',
    })
    expect(w).toHaveLength(20)
    expect(w.filter((x) => x.value === 1).map((x) => `${x.row} ${x.date}`).sort()).toEqual([
      '1 2026-03-09',
      '1 2026-03-10',
      '1 2026-03-16',
      '1 2026-03-17',
      '2 2026-03-09',
      '2 2026-03-10',
      '2 2026-03-16',
      '2 2026-03-17',
    ])
  })

  it('ignore les lignes au-delà du calendrier', () => {
    const b = makeBlock([...week(0, '2026-03-02', [1]), ...week(1, '2026-03-02', [1])])!
    expect(planPaste(b, { row: 4, date: '2026-03-02' }, 5)).toHaveLength(1)
  })
})

describe('Semaine type', () => {
  it('détecte des semaines entières', () => {
    expect(coversWholeWeeks(week(0, '2026-03-02', [1, 1, 1, 1, 1]))).toBe(true)
    expect(coversWholeWeeks(week(0, '2026-03-02', [1, 1, 1, 1]))).toBe(false)
  })

  it('répète jusqu’à une date', () => {
    const b = makeBlock(week(3, '2026-03-02', [1, 0.5, 0, 0, 0.25]))!
    const w = planRepeat(b, 3, '2026-03-18')
    // Semaine du 9 (5 jours) et lundi → mercredi de la semaine du 16.
    expect(w).toHaveLength(8)
    expect(w[0]).toEqual({ row: 3, date: '2026-03-09', value: 1 })
    expect(w[w.length - 1]).toEqual({ row: 3, date: '2026-03-18', value: 0 })
  })
})

describe('Somme de la sélection', () => {
  it('ne recompte pas une ligne de total quand ses détails sont sélectionnés', () => {
    const v: Record<string, number> = { 'role|d1': 2, 'a|d1': 1, 'b|d1': 1, 'role|d2': 1 }
    const s = selectionStats(
      [
        { row: 'role', col: 'd1' },
        { row: 'a', col: 'd1' },
        { row: 'b', col: 'd1' },
        { row: 'role', col: 'd2' },
      ],
      (r, c) => v[`${r}|${c}`] ?? 0,
      (r) => (r === 'role' ? undefined : 'role'),
    )
    expect(s).toEqual({ sum: 3, count: 4, mean: 1 })
  })
})

describe('Jours non placés', () => {
  it('regroupe les jours consécutifs par motif', () => {
    expect(
      describeUnplaced([
        { date: '2026-07-14', q: 1, why: 'férié', who: 'Hugo' },
        { date: '2026-08-10', q: 0.5, why: 'congé', who: 'Hugo' },
        { date: '2026-08-11', q: 0.5, why: 'congé', who: 'Hugo' },
        { date: '2026-08-14', q: 1, why: 'congé', who: 'Hugo' },
      ]),
    ).toBe('3 j non placés : congé de Hugo du 10/08 au 11/08, congé de Hugo le 14/08, 14/07 férié')
  })
})

describe('eraseWrites', () => {
  const cells = [
    { row: 0, date: '2026-03-02', value: 1 },
    { row: 0, date: '2026-03-03', value: 0.25 },
    { row: 1, date: '2026-03-02', value: 0 },
    { row: 1, date: '2026-03-03', value: 0.5 },
  ]
  it('Retour arrière retire 0,25 j et ignore les cellules vides', () => {
    expect(eraseWrites(cells, 'step').map((c) => c.value)).toEqual([0.75, 0, 0.25])
  })
  it('Suppr remet à 0', () => {
    expect(eraseWrites(cells, 'clear')).toEqual([
      { row: 0, date: '2026-03-02', value: 0 },
      { row: 0, date: '2026-03-03', value: 0 },
      { row: 1, date: '2026-03-03', value: 0 },
    ])
  })
  it('1 → 0,75 → 0,5 → 0,25 → 0', () => {
    let v = 1
    const seen = []
    while (v > 0) {
      v = eraseWrites([{ row: 0, date: '2026-03-02', value: v }], 'step')[0].value
      seen.push(v)
    }
    expect(seen).toEqual([0.75, 0.5, 0.25, 0])
  })
})
