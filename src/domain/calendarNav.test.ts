import { describe, expect, it } from 'vitest'
import { monthsOf, nextStart, prevStart } from './calendarNav'

// Phases : A du lun. 05/10 au ven. 30/10, B du mer. 04/11 au ven. 18/12, C du lun. 04/01 au ven. 29/01.
const phases = [
  { start: '2026-10-05', end: '2026-10-30' },
  { start: '2026-11-04', end: '2026-12-18' },
  { start: '2027-01-04', end: '2027-01-29' },
]

describe('Navigation ‹ par période', () => {
  it('ramène d’abord au début de la période coupée à gauche', () => {
    // Fenêtre au lundi 23/11, en pleine phase B (commencée le mercredi 04/11).
    expect(prevStart(phases, '2026-11-23')).toBe('2026-11-02')
  })
  it('puis au début de la période précédente', () => {
    expect(prevStart(phases, '2026-11-02')).toBe('2026-10-05')
  })
  it('rien avant la première période', () => {
    expect(prevStart(phases, '2026-10-05')).toBeNull()
  })
})

describe('Navigation › par période', () => {
  it('montre au moins 3 semaines de la phase suivante en avançant le moins possible', () => {
    // 3 semaines affichées, du 30/11 au 18/12 : C (04/01) n'est pas visible.
    // Ses 3 premières semaines finissent le 24/01 : fenêtre du 04/01 au 22/01.
    expect(nextStart(phases, '2026-11-30', '2026-12-18', 3, 21)).toBe('2027-01-04')
    // 6 semaines affichées du 30/11 au 08/01 : C est coupée ; on avance jusqu'à montrer ses 3 semaines.
    expect(nextStart(phases, '2026-11-30', '2027-01-08', 6, 21)).toBe('2026-12-14')
  })
  it('montre en entier la période suivante si elle tient dans la fenêtre', () => {
    // Sprints de 2 semaines ; 4 semaines affichées du 07/12 au 01/01.
    const sprints = [
      { start: '2026-12-07', end: '2026-12-18' },
      { start: '2026-12-21', end: '2027-01-01' },
      { start: '2027-01-04', end: '2027-01-15' },
    ]
    expect(nextStart(sprints, '2026-12-07', '2027-01-01', 4)).toBe('2026-12-21')
  })
  it('place à gauche une période plus longue que la fenêtre', () => {
    const months = monthsOf('2026-12-01', '2027-01-31')
    // 4 semaines affichées du 07/12 au 01/01 : janvier (5 semaines) ne tient pas, il part du lundi de sa première semaine.
    expect(nextStart(months, '2026-12-07', '2027-01-01', 4)).toBe('2026-12-28')
  })
  it('passe à la phase d’après quand les 3 semaines de la phase coupée sont déjà visibles', () => {
    // 3 semaines du 04/11 (lundi 02/11) au 20/11 : B est coupée mais ses 3 premières semaines sont là.
    expect(nextStart(phases, '2026-11-02', '2026-11-20', 3, 21)).toBe('2027-01-04')
  })
  it('passe au mois suivant quand le mois coupé ne tient pas dans la fenêtre', () => {
    // 3 semaines du 31/08 au 18/09 : septembre (5 semaines) ne tiendra jamais ; octobre part de son lundi 28/09.
    expect(nextStart(monthsOf('2026-08-01', '2026-12-31'), '2026-08-31', '2026-09-18', 3)).toBe('2026-09-28')
  })
  it('rien après la dernière période', () => {
    expect(nextStart(phases, '2027-01-04', '2027-01-29', 4, 21)).toBeNull()
  })
})

describe('Mois d’une période', () => {
  it('couvre les mois de bout en bout', () => {
    expect(monthsOf('2026-11-15', '2027-01-10')).toEqual([
      { start: '2026-11-01', end: '2026-11-30' },
      { start: '2026-12-01', end: '2026-12-31' },
      { start: '2027-01-01', end: '2027-01-31' },
    ])
  })
})
