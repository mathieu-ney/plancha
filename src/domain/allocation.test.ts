import { describe, expect, it } from 'vitest'
import { allocate, allocateLines, allocateLocal, leaveDays, placeLeave, spreadAbsence, type AllocCell, type AllocInput } from './allocation'
import { addDays, isoDow, mondayOf, type IsoDate } from './dates'
import { imputeEdit } from './imputation'

/** n jours ouvrés (lun → ven) à partir d'un lundi, sans férié. */
function weekdays(n: number, from: IsoDate = '2026-09-07'): IsoDate[] {
  const out: IsoDate[] = []
  for (let d = from; out.length < n; d = addDays(d, 1)) if (isoDow(d) <= 5) out.push(d)
  return out
}

function run(input: Partial<AllocInput> & Pick<AllocInput, 'strategy' | 'workingDays'>, days: number) {
  const r = allocate({ lines: [{ prestationId: 'P', days }], ...input })
  if (!r.ok) throw new Error(r.error)
  return r
}

/** rang → date → jours */
function byRank(cells: AllocCell[]): Map<number, Map<IsoDate, number>> {
  const m = new Map<number, Map<IsoDate, number>>()
  for (const c of cells) {
    const r = m.get(c.rank) ?? new Map<IsoDate, number>()
    r.set(c.date, (r.get(c.date) ?? 0) + c.days)
    m.set(c.rank, r)
  }
  return m
}
const sum = (m: Map<IsoDate, number> | undefined) => [...(m?.values() ?? [])].reduce((a, b) => a + b, 0)
const total = (cells: AllocCell[]) => cells.reduce((s, c) => s + c.days, 0)

/** Jours par semaine (lundi → total). */
function perWeek(m: Map<IsoDate, number>): number[] {
  const w = new Map<IsoDate, number>()
  for (const [d, v] of [...m].sort()) w.set(mondayOf(d), (w.get(mondayOf(d)) ?? 0) + v)
  return [...w.values()]
}

describe('Répartition automatique — cas de test SPEC §4.2', () => {
  it('T1 Uniforme : 25 j de Dev sur 20 jours → 2 ressources de 12,5 j', () => {
    const wd = weekdays(20)
    const r = run({ strategy: 'uniform', workingDays: wd }, 25)
    expect(r.resourceCount).toBe(2)
    const m = byRank(r.cells)
    for (const rank of [1, 2]) {
      const days = m.get(rank)!
      expect(sum(days)).toBe(12.5)
      expect(wd.slice(0, 10).map((d) => days.get(d))).toEqual(Array(10).fill(0.75))
      expect(wd.slice(10).map((d) => days.get(d))).toEqual(Array(10).fill(0.5))
    }
  })

  it('T2 Uniforme : 10 j de CP sur 23 jours → 0,5 j les 17 premiers jours, 0,25 j ensuite', () => {
    const wd = weekdays(23)
    const r = run({ strategy: 'uniform', workingDays: wd }, 10)
    expect(r.resourceCount).toBe(1)
    const days = byRank(r.cells).get(1)!
    expect(wd.slice(0, 17).every((d) => days.get(d) === 0.5)).toBe(true)
    expect(wd.slice(17).every((d) => days.get(d) === 0.25)).toBe(true)
    expect(total(r.cells)).toBe(10)
  })

  it('T3 Uniforme : 18 j de LT, LT 1 absent 4 j → 2 ressources de 9 j, rien sur les absences', () => {
    const wd = weekdays(20)
    const absent = new Map(wd.slice(2, 6).map((d) => [d, 1]))
    const r = run({ strategy: 'uniform', workingDays: wd, absences: new Map([[1, absent]]) }, 18)
    expect(r.resourceCount).toBe(2)
    const m = byRank(r.cells)
    expect(sum(m.get(1))).toBe(9)
    expect(sum(m.get(2))).toBe(9)
    for (const d of absent.keys()) expect(m.get(1)!.get(d)).toBeUndefined()
  })

  it('T4 : phase sans jour ouvré → erreur, rien n’est produit', () => {
    for (const strategy of ['uniform', 'asap', 'availability', 'weekly'] as const) {
      const r = allocate({ strategy, workingDays: [], lines: [{ prestationId: 'P', days: 5 }] })
      expect(r.ok).toBe(false)
    }
  })

  it('T5 Au plus vite : 25 j sur 20 jours → 2 ressources en parallèle, fin au 13e jour', () => {
    const wd = weekdays(20)
    const r = run({ strategy: 'asap', workingDays: wd }, 25)
    const m = byRank(r.cells)
    expect(r.resourceCount).toBe(2)
    // 12 jours à 1 j chacun, puis 1 j pour Dev 1 le 13e jour.
    expect([...m.get(1)!.keys()]).toEqual(wd.slice(0, 13))
    expect([...m.get(2)!.keys()]).toEqual(wd.slice(0, 12))
    expect(sum(m.get(1)) + sum(m.get(2))).toBe(25)
  })

  it('T5b Au plus vite : 180 j sur 73 jours → 3 ressources en parallèle (60 j chacune), pas 73 + 73 + 34', () => {
    const wd = weekdays(73)
    const m = byRank(run({ strategy: 'asap', workingDays: wd }, 180).cells)
    expect([1, 2, 3].map((r) => sum(m.get(r)))).toEqual([60, 60, 60])
    expect([...m.get(3)!.keys()].pop()).toBe(wd[59])
  })

  it('T6 Au plus vite : 7,5 j → 1 j les 7 premiers jours, 0,5 j le 8e', () => {
    const wd = weekdays(20)
    const days = byRank(run({ strategy: 'asap', workingDays: wd }, 7.5).cells).get(1)!
    expect(wd.slice(0, 7).every((d) => days.get(d) === 1)).toBe(true)
    expect(days.get(wd[7])).toBe(0.5)
    expect(days.size).toBe(8)
  })

  it('T7 Disponibilité : 10 j sur 20 semaines → 0,5 j le lundi de chaque semaine', () => {
    const wd = weekdays(100)
    const days = byRank(run({ strategy: 'availability', workingDays: wd }, 10).cells).get(1)!
    expect(days.size).toBe(20)
    for (const [d, v] of days) {
      expect(isoDow(d)).toBe(1)
      expect(v).toBe(0.5)
    }
  })

  it('T8 Disponibilité : 23 j sur 10 semaines → 2,5 j en S1–S2, 2,25 j ensuite, groupés', () => {
    const wd = weekdays(50)
    const days = byRank(run({ strategy: 'availability', workingDays: wd }, 23).cells).get(1)!
    expect(perWeek(days)).toEqual([2.5, 2.5, 2.25, 2.25, 2.25, 2.25, 2.25, 2.25, 2.25, 2.25])
    // Semaine 3 : 1 j lun + 1 j mar + 0,25 j mer.
    expect([days.get(wd[10]), days.get(wd[11]), days.get(wd[12]), days.get(wd[13])]).toEqual([1, 1, 0.25, undefined])
  })

  it('T9 Jours fixes : 30 j sur 10 semaines → lun → mer chaque semaine', () => {
    const wd = weekdays(50)
    const days = byRank(run({ strategy: 'weekly', workingDays: wd }, 30).cells).get(1)!
    expect(perWeek(days)).toEqual(Array(10).fill(3))
    for (const d of days.keys()) expect(isoDow(d)).toBeLessThanOrEqual(3)
  })

  it('T10 Jours fixes : 26 j sur 10 semaines → 8 × 3 j, puis 2 j, puis semaine vide', () => {
    const wd = weekdays(50)
    const days = byRank(run({ strategy: 'weekly', workingDays: wd }, 26).cells).get(1)!
    expect(perWeek(days)).toEqual([3, 3, 3, 3, 3, 3, 3, 3, 2])
    expect(total([...days].map(([date, d]) => ({ rank: 1, date, prestationId: 'P', days: d })))).toBe(26)
  })

  it('T11 Jours fixes : 60 j sur 10 semaines → 2 ressources de 30 j au rythme 3 j', () => {
    const wd = weekdays(50)
    const r = run({ strategy: 'weekly', workingDays: wd }, 60)
    expect(r.resourceCount).toBe(2)
    const m = byRank(r.cells)
    expect(perWeek(m.get(1)!)).toEqual(Array(10).fill(3))
    expect(perWeek(m.get(2)!)).toEqual(Array(10).fill(3))
  })

  it('T12 Jours fixes : lundi de Pâques férié en semaine 4 → pas de rattrapage le jeudi, la charge glisse', () => {
    // 10 semaines à partir du lundi 16/03/2026 ; lundi de Pâques = 06/04/2026 (semaine 4).
    const wd = weekdays(50, '2026-03-16').filter((d) => d !== '2026-04-06')
    const days = byRank(run({ strategy: 'weekly', workingDays: wd }, 26).cells).get(1)!
    expect([...days.keys()].filter((d) => mondayOf(d) === '2026-04-06').sort()).toEqual(['2026-04-07', '2026-04-08'])
    expect(perWeek(days)).toEqual([3, 3, 3, 2, 3, 3, 3, 3, 3])
    for (const d of days.keys()) expect(isoDow(d)).toBeLessThanOrEqual(3)
  })

  it('T12b Jours fixes : 30 j sur 10 semaines dont un lundi férié → rythme 3 j insuffisant, rythme 4 j', () => {
    const wd = weekdays(50, '2026-03-16').filter((d) => d !== '2026-04-06')
    const r = run({ strategy: 'weekly', workingDays: wd }, 30)
    expect(r.resourceCount).toBe(1)
    const days = byRank(r.cells).get(1)!
    for (const d of days.keys()) expect(isoDow(d)).toBeLessThanOrEqual(4)
    expect(sum(days)).toBe(30)
  })

  it('T12c Jours fixes : 25 j sur 10 semaines → jours entiers uniquement (pas de 2,5 j), lun → mer', () => {
    const wd = weekdays(50)
    const days = byRank(run({ strategy: 'weekly', workingDays: wd }, 25).cells).get(1)!
    expect(perWeek(days)).toEqual([3, 3, 3, 3, 3, 3, 3, 3, 1])
    for (const v of days.values()) expect(v).toBe(1)
  })
})

describe('Ventilation par prestation', () => {
  it('respecte exactement chaque ligne de charge', () => {
    const r = allocate({
      strategy: 'uniform',
      workingDays: weekdays(23),
      lines: [
        { prestationId: 'A', days: 7.25 },
        { prestationId: 'B', days: 3 },
        { prestationId: 'C', days: 0.5 },
      ],
    })
    if (!r.ok) throw new Error(r.error)
    const by = (p: string) => r.cells.filter((c) => c.prestationId === p).reduce((s, c) => s + c.days, 0)
    expect([by('A'), by('B'), by('C')]).toEqual([7.25, 3, 0.5])
    // Pas de jour à plus de 1 j par ressource.
    const perDay = new Map<string, number>()
    for (const c of r.cells) perDay.set(`${c.rank}${c.date}`, (perDay.get(`${c.rank}${c.date}`) ?? 0) + c.days)
    expect(Math.max(...perDay.values())).toBeLessThanOrEqual(1)
  })
})

describe('Absences', () => {
  it('répartit les jours d’absence régulièrement sur la période', () => {
    const period = weekdays(20)
    const m = spreadAbsence(4.5, period)
    expect([...m.values()].reduce((a, b) => a + b, 0)).toBe(4.5)
    expect(m.size).toBe(5)
  })
})

describe('Imputation des retouches', () => {
  const order = ['L1', 'L2', 'L3']
  it('ajoute à la prestation au plus grand manque, à égalité la première', () => {
    const r = imputeEdit({ order, deficit: new Map([['L1', 0], ['L2', 2], ['L3', 2]]), parts: new Map(), delta: 3 })
    // 1er quart : L2 (manque 2, premier à égalité), 2e : L3 (2 > 1), 3e : L2 (1 = 1 → premier).
    expect(Object.fromEntries(r.moves)).toEqual({ L2: 2, L3: 1 })
  })
  it('retire sur le plus grand excédent, sinon la plus grosse part du jour', () => {
    const parts = new Map([['L1', 1], ['L2', 3]])
    const withExcess = imputeEdit({ order, deficit: new Map([['L1', -2], ['L2', 0]]), parts, delta: -1 })
    expect(Object.fromEntries(withExcess.moves)).toEqual({ L1: -1 })
    const noExcess = imputeEdit({ order, deficit: new Map([['L1', 1], ['L2', 0]]), parts, delta: -2 })
    expect(Object.fromEntries(noExcess.moves)).toEqual({ L2: -2 })
  })
})

describe('répartition par prestation (mode par ligne, ressources partagées)', () => {
  const wd = weekdays(20)
  const lines = (...l: [string, number, AllocInput['strategy']][]) =>
    l.map(([prestationId, days, strategy]) => ({ prestationId, days, strategy }))
  const ok = (r: ReturnType<typeof allocateLines>) => {
    if (!r.ok) throw new Error(r.error)
    return r
  }
  const ofPresta = (cells: AllocCell[], id: string) => cells.filter((c) => c.prestationId === id)

  it('une seule ligne : même résultat que la répartition classique', () => {
    const a = ok(allocateLines({ workingDays: wd, lines: lines(['P', 13, 'weekly']) }))
    const b = run({ strategy: 'weekly', workingDays: wd }, 13)
    expect(a.resourceCount).toBe(b.resourceCount)
    expect(a.cells).toEqual(b.cells)
  })

  it('la seconde prestation utilise la place laissée libre sur la même ressource', () => {
    const r = ok(allocateLines({ workingDays: wd, lines: lines(['A', 10, 'uniform'], ['B', 10, 'uniform']) }))
    expect(r.resourceCount).toBe(1)
    for (const d of wd) expect(byRank(r.cells).get(1)?.get(d)).toBe(1)
    expect(total(ofPresta(r.cells, 'A'))).toBe(10)
    expect(total(ofPresta(r.cells, 'B'))).toBe(10)
  })

  it('une ressource saturée est sautée : la prestation suivante ajoute une ressource', () => {
    const r = ok(allocateLines({ workingDays: wd, lines: lines(['A', 20, 'asap'], ['B', 5, 'uniform']) }))
    expect(r.resourceCount).toBe(2)
    expect(ofPresta(r.cells, 'A').every((c) => c.rank === 1)).toBe(true)
    expect(ofPresta(r.cells, 'B').every((c) => c.rank === 2)).toBe(true)
    expect(total(ofPresta(r.cells, 'B'))).toBe(5)
  })

  it('chaque ligne suit son propre mode', () => {
    const r = ok(allocateLines({ workingDays: wd, lines: lines(['A', 5, 'uniform'], ['B', 3, 'asap']) }))
    const b = ofPresta(r.cells, 'B').sort((x, y) => x.date.localeCompare(y.date))
    // Au plus vite : B prend toute la place libre dès le premier jour (1 − 0,25 j de A).
    expect(b[0].date).toBe(wd[0])
    expect(b[0].days).toBe(0.75)
    expect(total(b)).toBe(3)
    // Jamais plus d'1 j par jour et par ressource.
    for (const days of byRank(r.cells).values()) for (const v of days.values()) expect(v).toBeLessThanOrEqual(1)
  })

  it('les absences réduisent la place disponible pour toutes les lignes', () => {
    const absences = new Map([[1, new Map(wd.slice(0, 10).map((d) => [d, 1]))]])
    const r = ok(allocateLines({ workingDays: wd, absences, lines: lines(['A', 10, 'asap']) }))
    expect(r.resourceCount).toBe(1)
    expect(r.cells.every((c) => !wd.slice(0, 10).includes(c.date))).toBe(true)
  })

  it('signale la prestation en échec', () => {
    const r = allocateLines({ workingDays: wd, maxResources: 1, lines: lines(['A', 20, 'asap'], ['B', 1, 'uniform']) })
    expect(r.ok).toBe(false)
    if (!r.ok && 'prestationId' in r) expect(r.prestationId).toBe('B')
  })
})

describe('répartition locale d’une prestation (les autres restent en place)', () => {
  const wd = weekdays(10)
  const full = (dates: IsoDate[]) => new Map(dates.map((d) => [d, 1]))
  const sum = (cells: AllocCell[]) => cells.reduce((t, c) => t + c.days, 0)
  const ok = (r: ReturnType<typeof allocateLocal>) => {
    if (!r.ok) throw new Error(r.error)
    return r
  }

  it('place toute la charge, sans dépasser 1 j par ressource et par jour', () => {
    const busy = new Map([[1, new Map(wd.slice(0, 5).map((d) => [d, 0.5]))]])
    const r = ok(allocateLocal({ workingDays: wd, prestationId: 'P', days: 7, strategy: 'uniform', busy, preferred: [], existingTop: 1 }))
    expect(sum(r.cells)).toBe(7)
    expect(r.cells.every((c) => c.prestationId === 'P')).toBe(true)
    for (const c of r.cells) expect(c.days + (busy.get(c.rank)?.get(c.date) ?? 0)).toBeLessThanOrEqual(1)
  })

  it('saute une ressource saturée par les autres prestations et en crée une nouvelle', () => {
    const r = ok(
      allocateLocal({ workingDays: wd, prestationId: 'P', days: 4, strategy: 'asap', busy: new Map([[1, full(wd)]]), preferred: [], existingTop: 1 }),
    )
    expect(r.cells.every((c) => c.rank === 2)).toBe(true)
    expect(r.resourceCount).toBe(2)
  })

  it('essaie d’abord les ressources déjà utilisées par la prestation', () => {
    const r = ok(allocateLocal({ workingDays: wd, prestationId: 'P', days: 3, strategy: 'asap', busy: new Map(), preferred: [3], existingTop: 3 }))
    expect(r.cells.every((c) => c.rank === 3)).toBe(true)
  })

  it('zéro jour : rien à placer', () => {
    const r = ok(allocateLocal({ workingDays: wd, prestationId: 'P', days: 0, strategy: 'uniform', busy: new Map(), preferred: [], existingTop: 0 }))
    expect(r.cells).toEqual([])
  })
})

describe('allocateLines : ressources déjà presque pleines', () => {
  it('une ressource avec peu de place restante prend moins, les autres le reste (démo Portail Horizon, Dev en Réalisation)', () => {
    const wd = weekdays(120, '2026-08-31')
    const r = allocateLines({
      workingDays: wd,
      lines: [
        { prestationId: 'L1', days: 140, strategy: 'uniform' },
        { prestationId: 'L2', days: 230, strategy: 'uniform' },
        { prestationId: 'L3', days: 110, strategy: 'uniform' },
        { prestationId: 'L4', days: 35, strategy: 'uniform' },
      ],
    })
    if (!r.ok) throw new Error(r.error)
    expect(total(r.cells)).toBe(515)
    for (const days of byRank(r.cells).values()) for (const v of days.values()) expect(v).toBeLessThanOrEqual(1)
  })
})

describe('absences calculées (SPEC 1.5)', () => {
  const wd = weekdays(20)

  it('nombre de jours : taux × jours ouvrés de la phase, arrondi au jour le plus proche', () => {
    expect(leaveDays(0.15, 23)).toBe(3) // 3,45
    expect(leaveDays(0.15, 5)).toBe(1) // 0,75
    expect(leaveDays(0.15, 20)).toBe(3)
    expect(leaveDays(0.1, 25)).toBe(3) // 2,5 → 3
    expect(leaveDays(0, 20)).toBe(0)
  })

  it('placement : jours entiers régulièrement espacés, au milieu de chaque intervalle', () => {
    const d1 = [...placeLeave(3, wd).keys()]
    expect(d1).toEqual([wd[3], wd[10], wd[16]])
    expect([...placeLeave(3, wd).values()]).toEqual([1, 1, 1])
  })

  it('T13 : 15 % sur 20 jours → 3 j par ressource chargée, posés avant la charge', () => {
    const r = allocateLines({ workingDays: wd, leaveRate: 0.15, lines: [{ prestationId: 'P', days: 25, strategy: 'uniform' }] })
    if (!r.ok) throw new Error(r.error)
    const ranks = new Set(r.cells.map((c) => c.rank))
    expect(ranks.size).toBe(2)
    for (const rank of ranks) {
      const off = r.absences.filter((a) => a.rank === rank)
      expect(off.reduce((t, a) => t + a.days, 0)).toBe(3)
      // Aucune charge un jour d'absence.
      for (const a of off) expect(r.cells.some((c) => c.rank === rank && c.date === a.date)).toBe(false)
    }
    // Pas de décalage entre ressources : Dev 1 et Dev 2 sont absents les mêmes jours.
    const days1 = new Set(r.absences.filter((a) => a.rank === 1).map((a) => a.date))
    expect(r.absences.filter((a) => a.rank === 2).every((a) => days1.has(a.date))).toBe(true)
    expect(total(r.cells)).toBe(25)
  })

  it('un rang sans charge dans la phase n’a pas d’absence', () => {
    const r = allocateLines({ workingDays: wd, leaveRate: 0.15, lines: [{ prestationId: 'P', days: 5, strategy: 'uniform' }] })
    if (!r.ok) throw new Error(r.error)
    expect(new Set(r.absences.map((a) => a.rank))).toEqual(new Set([1]))
  })

  it('1 ETP avec 15 % de congés : une seconde ressource prend le reliquat', () => {
    const r = allocateLines({ workingDays: wd, leaveRate: 0.15, lines: [{ prestationId: 'P', days: 20, strategy: 'asap' }] })
    if (!r.ok) throw new Error(r.error)
    expect(r.resourceCount).toBe(2)
    expect(total(r.cells)).toBe(20)
  })

  it('T15 : taux 0 % → aucune absence, répartition inchangée', () => {
    const lines = [{ prestationId: 'P', days: 25, strategy: 'uniform' as const }]
    const a = allocateLines({ workingDays: wd, leaveRate: 0, lines })
    const b = allocateLines({ workingDays: wd, lines })
    if (!a.ok || !b.ok) throw new Error('échec')
    expect(a.absences).toEqual([])
    expect(a.cells).toEqual(b.cells)
  })

  it('répartition d’une prestation : une ressource déjà présente garde ses absences, une nouvelle reçoit les siennes', () => {
    const busy = new Map([[1, new Map<IsoDate, number>([...wd.map((d) => [d, 1] as [IsoDate, number])])]])
    const r = allocateLocal({
      workingDays: wd,
      prestationId: 'P',
      days: 5,
      strategy: 'uniform',
      busy,
      preferred: [],
      existingTop: 1,
      leaveRate: 0.15,
      settled: new Set([1]),
    })
    if (!r.ok) throw new Error(r.error)
    expect(new Set(r.cells.map((c) => c.rank))).toEqual(new Set([2]))
    expect(r.absences.filter((a) => a.rank === 2)).toHaveLength(3)
    expect(r.absences.some((a) => a.rank === 1)).toBe(false)
  })
})
