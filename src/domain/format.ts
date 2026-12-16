/**
 * Formats des nombres à la française. Les `Intl.NumberFormat` sont créés une
 * seule fois : en créer un à chaque appel coûte ≈ 40 fois plus cher, ce qui
 * pèse quand chaque case d'un calendrier formate sa valeur (docs/PERF-LOTS.md).
 */

const NF2 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 })
const NF1 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 })
const EUR = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 })

/** Nombre, 2 décimales au plus : 12,5 */
export const fmtNum = (n: number) => NF2.format(n)

/** Jours : 12,5 j */
export const fmtDays = (n: number) => `${NF2.format(n)} j`

/** Montant en euros, sans décimales : 12 500 €. */
export const fmtEur = (n: number) => EUR.format(n)

/** Taux en pourcentage, 1 décimale au plus : 12,5 % ; « — » sans valeur. */
export const fmtPct = (r: number | null) => (r === null ? '—' : `${NF1.format(r * 100)} %`)

/** Quarts de journée en jours (valeur absolue) : 6 → 1,5 */
export const fmtQ = (q: number) => NF2.format(Math.abs(q) / 4)
