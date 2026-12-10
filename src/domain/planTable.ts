import type { IsoDate } from './dates'
import type { Strategy } from './allocation'
import { workingDays } from './holidays'
import { averageCjm, margin, type CjmEntry } from './valuation'

/**
 * Tableau du plan de charge d'une version (SPEC §3.3, §3.4, §4.5) :
 * prestations par phase, budget, lignes de charge par rôle, coût et marge.
 */

export type ExtraCostLine = { id: string; prestation_id: string; label: string; category: string; amount: number }

/** Contenu versionné d'une version du plan. */
export type VersionContent = {
  /** Prestations présentes dans la version → budget (€). */
  budgets: Map<string, number>
  /** `${prestationId}|${roleId}` → jours. */
  lines: Map<string, number>
  /** `${prestationId}|${roleId}` → mode de répartition choisi sur la ligne (absent : celui du rôle). */
  strategies?: Map<string, Strategy>
  extraCosts: ExtraCostLine[]
}

export type PlanInput = {
  phases: { id: string; name: string; start_date: IsoDate; end_date: IsoDate }[]
  prestations: { id: string; phase_id: string; label: string; sort_order: number }[]
  roles: { id: string; code: string; cjm: CjmEntry[] }[]
  holidays: Set<IsoDate>
}

export type Figures = {
  budget: number
  days: number
  byRole: Record<string, number>
  teamCost: number
  extraCost: number
  margin: number
  rate: number | null
  /** Une partie des jours n'a pas de CJM applicable. */
  cjmMissing: boolean
}

export type PrestationRow = {
  id: string
  label: string
  phase_id: string
  figures: Figures
  extraCosts: ExtraCostLine[]
}

export type PhaseBlock = {
  phase: PlanInput['phases'][number]
  rows: PrestationRow[]
  totals: Figures
}

export type PlanTable = { phases: PhaseBlock[]; totals: Figures }

export const lineKey = (prestationId: string, roleId: string) => `${prestationId}|${roleId}`

function emptyFigures(): Figures {
  return { budget: 0, days: 0, byRole: {}, teamCost: 0, extraCost: 0, margin: 0, rate: null, cjmMissing: false }
}

function addInto(total: Figures, f: Figures): void {
  total.budget += f.budget
  total.days += f.days
  total.teamCost += f.teamCost
  total.extraCost += f.extraCost
  total.cjmMissing ||= f.cjmMissing
  for (const [r, d] of Object.entries(f.byRole)) total.byRole[r] = (total.byRole[r] ?? 0) + d
}

function finish(f: Figures): Figures {
  const m = margin(f.budget, f.teamCost, f.extraCost)
  return { ...f, margin: m.value, rate: m.rate }
}

export function buildPlanTable(input: PlanInput, content: VersionContent): PlanTable {
  // CJM moyen par phase × rôle, sur les jours ouvrés de la phase.
  const avg = new Map<string, { value: number; missing: boolean }>()
  const cjmFor = (phase: PlanInput['phases'][number], role: PlanInput['roles'][number]) => {
    const k = `${phase.id}|${role.id}`
    let v = avg.get(k)
    if (!v) {
      v = averageCjm(role.cjm, workingDays(phase.start_date, phase.end_date, input.holidays), phase.start_date)
      avg.set(k, v)
    }
    return v
  }

  const totals = emptyFigures()
  const phases: PhaseBlock[] = input.phases.map((phase) => {
    const phaseTotals = emptyFigures()
    const rows: PrestationRow[] = input.prestations
      // Toutes les prestations du projet : une prestation sans rien dans la version y figure à 0.
      .filter((p) => p.phase_id === phase.id)
      .sort((a, b) => a.sort_order - b.sort_order || a.label.localeCompare(b.label))
      .map((p) => {
        const f = emptyFigures()
        f.budget = content.budgets.get(p.id) ?? 0
        for (const role of input.roles) {
          const days = content.lines.get(lineKey(p.id, role.id)) ?? 0
          if (days === 0) continue
          const c = cjmFor(phase, role)
          f.byRole[role.id] = days
          f.days += days
          f.teamCost += days * c.value
          f.cjmMissing ||= c.missing
        }
        const extraCosts = content.extraCosts.filter((e) => e.prestation_id === p.id)
        f.extraCost = extraCosts.reduce((s, e) => s + e.amount, 0)
        const figures = finish(f)
        addInto(phaseTotals, figures)
        return { id: p.id, label: p.label, phase_id: p.phase_id, figures, extraCosts }
      })
    const t = finish(phaseTotals)
    addInto(totals, t)
    return { phase, rows, totals: t }
  })
  return { phases, totals: finish(totals) }
}

/** Retrouve les chiffres d'une prestation dans un tableau (comparaison de versions). */
export function findRow(table: PlanTable, prestationId: string): PrestationRow | undefined {
  for (const b of table.phases) {
    const r = b.rows.find((x) => x.id === prestationId)
    if (r) return r
  }
  return undefined
}
