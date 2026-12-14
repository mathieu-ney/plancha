import { Fragment, useState } from 'react'
import { getSynthesis, moveLeaveLoad, previewLeaveMove, type SynthesisData } from '../data'
import { fmtShort, mondayOf, todayIso, type IsoDate } from '../domain/dates'
import type { Alert, Days, Money, PrestationSynthesis, Verdict } from '../domain/synthesis'
import { act, fmtEur, showToast } from '../ui/actions'
import { fmtNum } from '../ui/calendarUtils'
import { useQuery } from '../ui/hooks'

const NF1 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 })
const pct = (r: number | null) => (r === null ? '—' : `${NF1.format(r * 100)} %`)
/** 115 300 → « 115 k€ » ; 6 500 → « 6,5 k€ ». */
const fmtK = (v: number) => {
  const k = Math.abs(v) / 1000
  return `${v < 0 ? '−' : ''}${k >= 100 ? Math.round(k) : NF1.format(k)} k€`
}
const VERDICT: Record<Verdict, string> = { good: 'ok', warn: 'warn', bad: 'bad', none: '' }

/** Synthèses (SPEC §5) : vue Projet et Alertes, sur la version de référence du plan. */
export function SynthesesScreen({ projectId, view }: { projectId: string; view: 'projet' | 'alertes' }) {
  const { data } = useQuery(() => getSynthesis(projectId), [projectId])
  if (!data) return <div className="muted">Chargement…</div>
  const high = data.alerts.filter((a) => a.level === 'high').length
  const low = data.alerts.length - high
  const draft = data.versions.find((v) => v.version.status === 'draft')
  const ref = data.reference
  return (
    <div className="stack">
      <div className="page-head" style={{ flexWrap: 'wrap' }}>
        <div className="segmented" role="tablist" aria-label="Synthèse">
          <a role="tab" aria-selected={view === 'projet'} className={view === 'projet' ? 'active' : ''} href={`#/p/${projectId}/syntheses`}>
            Projet
          </a>
          <a role="tab" aria-selected={view === 'alertes'} className={view === 'alertes' ? 'active' : ''} href={`#/p/${projectId}/syntheses/alertes`}>
            Alertes <span className={`count ${high ? 'high' : ''}`}>{high}</span> <span className="count">{low}</span>
          </a>
        </div>
        {ref && (
          <span className="sub">
            Au {fmtShort(todayIso())} · plan <strong>V{ref.number}</strong>
            {ref.saved_at ? ` enregistré le ${fmtShort(ref.saved_at.slice(0, 10))}` : ''}
            {ref.label ? ` (${ref.label})` : ''}
            {view === 'alertes' ? ' · recalculé à chaque modification du staffing' : ''}
            {draft ? ` · un brouillon V${draft.version.number} existe, il n’entre pas dans les synthèses` : ''}
          </span>
        )}
        <span className="actions">{ref && <span className="chip" title="Version du plan utilisée comme référence">Référence : V{ref.number}</span>}</span>
      </div>
      {!data.reference || !data.project ? (
        <div className="notice warn">⚠ Aucune version du plan n’est enregistrée : les synthèses portent sur la version de référence.</div>
      ) : view === 'projet' ? (
        <ProjectView projectId={projectId} data={data} high={high} low={low} />
      ) : (
        <AlertsView projectId={projectId} data={data} />
      )}
    </div>
  )
}

// ───────────── Vue Projet ─────────────

function ProjectView({ projectId, data, high, low }: { projectId: string; data: SynthesisData; high: number; low: number }) {
  const s = data.project!
  const { whereNow, whereGoing, toFix } = s
  const money = s.total.money
  const future = toFix.staffedFuture + toFix.toStaffFuture
  const coverage = future > 0 ? toFix.staffedFuture / future : 1
  const going =
    whereGoing.verdict === 'good' ? 'Au-dessus du seuil' : whereGoing.verdict === 'warn' ? 'Sous le seuil' : whereGoing.verdict === 'bad' ? 'Marge négative' : '—'
  const fixState = high ? 'bad' : toFix.toStaffFuture > 0.001 ? 'warn' : 'ok'
  const scale = Math.max(money.budget, money.finalCost, 1)
  const w = (v: number) => `${Math.min(100, (v / scale) * 100)}%`
  return (
    <>
      <div className="kpi-row">
        <section className="card kpi-card">
          <small>Où en est-on ?</small>
          <span className={`verdict-badge ${VERDICT[whereNow.verdict]}`}>{whereNow.label}</span>
          <div className="kpi-value">
            <b>
              {whereNow.gap >= 0 ? '+' : ''}
              {fmtK(whereNow.gap)}
            </b>
            <span className="muted">vs attendu au {fmtShort(whereNow.cutoff)}</span>
          </div>
          <div className="bullet">
            <span className={`trk big ${money.finalCost > money.budget ? 'over' : ''}`}>
              <i className="pj" style={{ width: w(money.finalCost) }} />
              <i className="cs" style={{ width: w(money.consumed) }} />
              {money.expected > 0 && <b className="bl" style={{ left: w(money.expected) }} />}
            </span>
            <span className="axis">
              <span>0</span>
              <span>Budget {fmtK(money.budget)}</span>
            </span>
          </div>
          <div className="kpi-legend">
            <span>
              <i className="sw cs" />
              Consommé<b>{fmtK(money.consumed)}</b>
            </span>
            <span>
              <i className="tk" />
              Attendu à date<b>{fmtK(money.expected)}</b>
            </span>
            <span>
              <i className="sw pj" />
              Coût final prévu<b>{fmtK(money.finalCost)}</b>
            </span>
          </div>
          {whereNow.unvalidatedWeeks > 0 && (
            <p className="kpi-note warn-text">
              {whereNow.unvalidatedWeeks} semaine{whereNow.unvalidatedWeeks > 1 ? 's' : ''} terminée{whereNow.unvalidatedWeeks > 1 ? 's' : ''} non
              validée{whereNow.unvalidatedWeeks > 1 ? 's' : ''} : consommé incomplet (<a href={`#/p/${projectId}/staffing`}>Staffing</a>).
            </p>
          )}
          {whereNow.main && Math.abs(whereNow.main.money.consumed - whereNow.main.money.expected) >= 1 && (
            <p className="kpi-note muted">
              Principal écart : {whereNow.main.label} ({whereNow.main.money.consumed > whereNow.main.money.expected ? '+' : ''}
              {fmtEur(whereNow.main.money.consumed - whereNow.main.money.expected)}).
            </p>
          )}
        </section>

        <section className="card kpi-card">
          <small>Où va-t-on ?</small>
          <span className={`verdict-badge ${VERDICT[whereGoing.verdict]}`}>{going}</span>
          <MarginGauge rate={whereGoing.rate} threshold={whereGoing.threshold} plan={whereGoing.planRate} refNumber={data.reference?.number} />
          <span className="kpi-foot">
            {whereGoing.rate !== null && whereGoing.planRate !== null && (
              <>
                <b className="pmk" />
                <span className={`dl ${whereGoing.rate >= whereGoing.planRate ? 'up' : 'dn'}`}>
                  {whereGoing.rate >= whereGoing.planRate ? '+' : '−'}
                  {NF1.format(Math.abs(whereGoing.rate - whereGoing.planRate) * 100)} pt
                </span>
                vs plan V{data.reference?.number} ({pct(whereGoing.planRate)})
              </>
            )}
            <span className="push" title="Marge prévue">
              {fmtK(whereGoing.margin)}
            </span>
          </span>
        </section>

        <section className="card kpi-card">
          <small>Ce qui reste à régler</small>
          <span className={`verdict-badge ${fixState}`}>{fixState === 'ok' ? 'Rien à signaler' : 'À traiter'}</span>
          <div className="ring-row">
            <Ring value={coverage} />
            <div className="ring-text">
              <b>{fmtNum(toFix.toStaffFuture)} j</b>
              <span className="muted">à pourvoir sur {fmtNum(future)} j à venir</span>
              {toFix.nextArrival && (
                <span className="muted small">
                  Prochaine arrivée : {toFix.nextArrival.label} le {fmtShort(toFix.nextArrival.date)}
                </span>
              )}
            </div>
          </div>
          <div className="alert-line">
            <span className={`lv ${high ? '' : 'zero'}`}>{high}</span>
            <span>
              <b>alerte{high > 1 ? 's' : ''} élevée{high > 1 ? 's' : ''}</b> · {low} basse{low > 1 ? 's' : ''}
            </span>
            <a className="push" href={`#/p/${projectId}/syntheses/alertes`}>
              Voir →
            </a>
          </div>
        </section>

        <section className="card kpi-card wide">
          <div className="kpi-title-row">
            <small className="strong" title="Hauteur de chaque colonne = budget de la version">
              Versions du plan de charge
            </small>
            <span className="push" />
            <span className="lgk">
              <i className="sw cs" />
              Coût du plan
            </span>
            <span className="lgk">
              <i className="sw mgs" />
              Marge
            </span>
            <span className="lgk">
              <i className="dotk" />
              Jours
            </span>
          </div>
          <VersionsChart data={data} />
        </section>
      </div>

      <ProjectTable data={data} threshold={whereGoing.threshold} />
    </>
  )
}

/** Graphique des versions : colonne = budget (coût du plan + marge), courbe des jours. */
function VersionsChart({ data }: { data: SynthesisData }) {
  const vs = data.versions
  if (vs.length === 0) return <p className="muted">Aucune version.</p>
  const W = 380
  const left = 34
  const top = 20
  const base = 106
  const maxMoney = Math.max(...vs.map((v) => Math.max(v.totals.budget, v.totals.teamCost + v.totals.extraCost)), 1)
  const step = niceStep(maxMoney)
  const axisMax = Math.ceil(maxMoney / step) * step
  const y = (v: number) => base - (v / axisMax) * (base - top)
  const slot = (W - left) / vs.length
  const bw = Math.min(58, slot * 0.6)
  const days = vs.map((v) => v.totals.days)
  const dMin = Math.min(...days)
  const dMax = Math.max(...days)
  const dy = (d: number) => (dMax === dMin ? 148 : 158 - ((d - dMin) / (dMax - dMin)) * 16)
  const cx = (i: number) => left + slot * i + slot / 2
  const ticks = [0, axisMax / 2, axisMax]
  return (
    <svg className="versions-chart" width="100%" height="168" viewBox={`0 0 ${W} 168`} role="img" aria-label="Budget, coût du plan, marge et jours par version du plan de charge">
      <defs>
        <pattern id="hv" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="6" height="6" fill="#4338CA" />
          <rect width="2.5" height="6" fill="#7C74E0" />
        </pattern>
      </defs>
      {ticks.map((t, i) => (
        <g key={i}>
          <line x1={left} x2={W} y1={y(t)} y2={y(t)} stroke={i === 0 ? '#C4C6CD' : '#F1F2F5'} />
          <text x={left - 6} y={y(t) + 3} fontSize="9" fill="#8B8F9C" textAnchor="end">
            {t === 0 ? '0' : fmtK(t)}
          </text>
        </g>
      ))}
      {vs.map(({ version: v, totals: t }, i) => {
        const cost = t.teamCost + t.extraCost
        const x = cx(i) - bw / 2
        const draft = v.status === 'draft'
        const isRef = v.id === data.reference?.id
        const costTop = y(Math.min(cost, t.budget || cost))
        const budgetTop = y(t.budget)
        return (
          <g key={v.id}>
            <title>
              {`V${v.number}${draft ? ' (brouillon)' : ''} · budget ${fmtEur(t.budget)} · coût du plan ${fmtEur(cost)} · marge ${fmtEur(t.margin)} (${pct(t.rate)}) · ${fmtNum(t.days)} j`}
            </title>
            <rect x={x} y={costTop} width={bw} height={base - costTop} fill={draft ? 'url(#hv)' : '#4338CA'} />
            {t.margin > 0 && <rect x={x} y={budgetTop} width={bw} height={Math.max(0, costTop - budgetTop - 2)} rx="4" fill="#A9A3EE" />}
            {t.margin < 0 && <rect x={x} y={y(cost)} width={bw} height={Math.max(0, budgetTop - y(cost))} fill="#FCA5A5" />}
            {draft && (
              <rect x={x + 0.75} y={Math.min(budgetTop, y(cost)) + 0.75} width={bw - 1.5} height={base - Math.min(budgetTop, y(cost)) - 0.75} rx="4" fill="none" stroke="#7C74E0" strokeWidth="1.5" strokeDasharray="4 3" />
            )}
            <text x={cx(i)} y={Math.min(budgetTop, y(cost)) - 5} fontSize="10" fontWeight="600" fill="#17181C" textAnchor="middle">
              {fmtK(t.budget)}
            </text>
            {t.margin > 0 && costTop - budgetTop > 14 && (
              <text x={cx(i)} y={(budgetTop + costTop) / 2 + 3} fontSize="10" fontWeight="700" fill="#17181C" textAnchor="middle">
                {t.rate === null ? '' : `${Math.round(t.rate * 100)}%`}
              </text>
            )}
            <text x={cx(i)} y="119" fontSize="10" fontWeight="600" fill="#17181C" textAnchor="middle">
              V{v.number}
              <tspan fontWeight="400" fill="#8B8F9C">
                {draft ? ' · brouillon' : isRef ? ' · réf.' : v.saved_at ? ` · ${fmtShort(v.saved_at.slice(0, 10))}` : ''}
              </tspan>
            </text>
          </g>
        )
      })}
      <line x1={left} x2={W} y1="164" y2="164" stroke="#F1F2F5" />
      <text x={left - 6} y="152" fontSize="9" fill="#8B8F9C" textAnchor="end">
        Jours
      </text>
      <polyline points={vs.map((v, i) => `${cx(i)},${dy(v.totals.days)}`).join(' ')} fill="none" stroke="#17181C" strokeWidth="2" strokeLinejoin="round" />
      {vs.map(({ version: v, totals: t }, i) => (
        <g key={v.id}>
          <circle cx={cx(i)} cy={dy(t.days)} r="4.5" fill={v.status === 'draft' ? '#fff' : '#17181C'} stroke="#17181C" strokeWidth="2" />
          <text x={cx(i) + 9} y={dy(t.days) + 3.5} fontSize="10" fontWeight="600" fill="#17181C">
            {fmtNum(t.days)} j
          </text>
        </g>
      ))}
    </svg>
  )
}

function niceStep(max: number) {
  const raw = max / 2
  const p = 10 ** Math.floor(Math.log10(raw))
  const n = raw / p
  return (n <= 1 ? 1 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p
}

/** Jauge en demi-cercle 0–40 % : marge prévue, seuil (trait) et marge du plan de charge (rond). */
function MarginGauge({ rate, threshold, plan, refNumber }: { rate: number | null; threshold: number; plan: number | null; refNumber?: number }) {
  const R = 84
  const C = { x: 105, y: 104 }
  const frac = (r: number) => Math.max(0, Math.min(1, r / 0.4))
  const pt = (f: number, r: number) => {
    const a = Math.PI - f * Math.PI
    return { x: C.x + r * Math.cos(a), y: C.y - r * Math.sin(a) }
  }
  const t1 = pt(frac(threshold), R - 14)
  const t2 = pt(frac(threshold), R + 14)
  const tl = pt(frac(threshold), R + 22)
  const arc = `M ${C.x - R} ${C.y} A ${R} ${R} 0 0 1 ${C.x + R} ${C.y}`
  const below = rate !== null && rate < threshold
  return (
    <div className="gauge-wrap">
      <svg width="210" height="138" viewBox="0 -20 210 144" role="img" aria-label={`Marge prévue ${pct(rate)}, seuil ${pct(threshold)}`}>
        <path d={arc} fill="none" stroke="#F1F2F5" strokeWidth="18" strokeLinecap="round" />
        {rate !== null && rate > 0 && (
          <path
            d={arc}
            fill="none"
            stroke={below ? '#C2410C' : '#4338CA'}
            strokeWidth="18"
            strokeLinecap="round"
            pathLength="100"
            strokeDasharray={`${frac(rate) * 100} 100`}
          />
        )}
        <line x1={t1.x} y1={t1.y} x2={t2.x} y2={t2.y} stroke="#17181C" strokeWidth="2" strokeDasharray="3 2" />
        <text x={tl.x} y={tl.y} fontSize="10" fill="#5B5F6B" textAnchor="middle">
          seuil {pct(threshold)}
        </text>
        {plan !== null && (
          <g>
            <title>{`Marge du plan V${refNumber ?? ''} : ${pct(plan)}`}</title>
            <circle cx={pt(frac(plan), R).x} cy={pt(frac(plan), R).y} r="5.5" fill="#fff" stroke="#17181C" strokeWidth="2.5" />
          </g>
        )}
        <text x={C.x} y="90" fontSize="32" fontWeight="650" fill={rate !== null && rate < 0 ? '#B42318' : '#17181C'} textAnchor="middle" letterSpacing="-0.5">
          {rate === null ? '—' : `${NF1.format(rate * 100)}%`}
        </text>
        <text x={C.x} y="106" fontSize="11" fill="#5B5F6B" textAnchor="middle">
          marge prévue
        </text>
        <text x={C.x - R} y="122" fontSize="10" fill="#8B8F9C" textAnchor="middle">
          0 %
        </text>
        <text x={C.x + R} y="122" fontSize="10" fill="#8B8F9C" textAnchor="middle">
          40 %
        </text>
      </svg>
    </div>
  )
}

function Ring({ value }: { value: number }) {
  const r = 42
  const c = 2 * Math.PI * r
  return (
    <svg width="104" height="104" viewBox="0 0 104 104" className="ring" role="img" aria-label={`Staffing couvert à ${Math.round(value * 100)} %`}>
      <circle cx="52" cy="52" r={r} fill="none" stroke="#E3E1FB" strokeWidth="12" />
      <circle cx="52" cy="52" r={r} fill="none" stroke="#4338CA" strokeWidth="12" strokeLinecap="round" strokeDasharray={`${c * value} ${c}`} transform="rotate(-90 52 52)" />
      <text x="52" y="54" fontSize="20" fontWeight="650" fill="#17181C" textAnchor="middle">
        {Math.round(value * 100)} %
      </text>
      <text x="52" y="69" fontSize="10" fill="#5B5F6B" textAnchor="middle">
        staffé
      </text>
    </svg>
  )
}

function DaysCells({ d, bold }: { d: Days; bold?: boolean }) {
  const gap = d.prevu - d.plan
  const b = bold ? ' b' : ''
  return (
    <>
      <td className={`num${b}`}>{fmtNum(d.plan)}</td>
      <td className={`num${b}`}>
        {fmtNum(d.prevu)}
        {Math.abs(gap) > 0.001 ? (
          <sup className={`gap-sup ${gap > 0 ? 'up' : 'dn'}`} title="Prévu − plan de charge">
            {gap > 0 ? '+' : '−'}
            {fmtNum(Math.abs(gap))}
          </sup>
        ) : (
          <sup className="gap-sup eq" title="Prévu = plan de charge">
            =
          </sup>
        )}
      </td>
      <td className={`num${b}`}>{fmtNum(d.actual)}</td>
      <td className={`num${b}`}>{d.raf ? fmtNum(d.raf) : '—'}</td>
    </>
  )
}

/** Barre de consommation : la barre entière vaut le budget ; trait = attendu à date ; hachuré rouge = dépassement prévu. */
function ConsumptionBar({ money }: { money: Money }) {
  const scale = Math.max(money.budget, money.finalCost, 1)
  const w = (v: number) => `${Math.min(100, (v / scale) * 100)}%`
  const over = money.finalCost > money.budget
  const ahead = money.expected > 0 && money.consumed > money.expected * 1.05
  const share = money.budget > 0 ? money.consumed / money.budget : null
  return (
    <span
      className="cbar"
      title={`Consommé ${fmtEur(money.consumed)} · attendu à date ${fmtEur(money.expected)} · coût final prévu ${fmtEur(money.finalCost)} · budget ${fmtEur(money.budget)}`}
    >
      <span className="trk">
        <i className={`pj ${over ? 'ov' : ''}`} style={{ width: w(money.finalCost) }} />
        <i className="cs" style={{ width: w(money.consumed) }} />
        {money.expected > 0 && <b className="bl" style={{ left: w(money.expected) }} />}
      </span>
      <small className={ahead ? 'ah' : ''}>{share === null ? '' : `${Math.round(share * 100)} %`}</small>
    </span>
  )
}

function MoneyCells({ m, threshold, bold }: { m: Money; threshold: number; bold?: boolean }) {
  const b = bold ? ' b' : ''
  const cls = m.rate === null ? '' : m.rate < 0 ? 'neg' : m.rate < threshold ? 'low' : 'good'
  return (
    <>
      <td className={`num${b}`}>{fmtEur(m.budget)}</td>
      <td className="bar-cell">
        <ConsumptionBar money={m} />
      </td>
      <td className={`num${b}`}>{fmtEur(m.finalCost)}</td>
      <td className="num margin-cell">
        <span className="muted">{fmtEur(m.margin)}</span> <span className={`rate-pill ${cls}`}>{pct(m.rate)}</span>
      </td>
    </>
  )
}

function ProjectTable({ data, threshold }: { data: SynthesisData; threshold: number }) {
  const s = data.project!
  const today = todayIso()
  const [open, setOpen] = useState<Set<string>>(new Set())
  const toggle = (id: string) => {
    const n = new Set(open)
    if (n.has(id)) n.delete(id)
    else n.add(id)
    setOpen(n)
  }
  const prestaRow = (p: PrestationSynthesis) => (
    <Fragment key={p.id}>
      <tr className={`presta-row ${open.has(p.id) ? 'open' : ''}`} onClick={() => toggle(p.id)}>
        <td className="indent">
          <button type="button" className="disclose" aria-expanded={open.has(p.id)} aria-label={`Détail par rôle de ${p.label}`}>
            {open.has(p.id) ? '▾' : '▸'}
          </button>{' '}
          {p.label}
          {p.ahead && (
            <span className="chip warn" title="Consommé en avance de plus de 5 % sur l’attendu à date">
              en avance
            </span>
          )}
        </td>
        <td />
        <DaysCells d={p.days} />
        <MoneyCells m={p.money} threshold={threshold} />
      </tr>
      {open.has(p.id) &&
        p.roles.map((r) => (
          <tr key={r.roleId} className="role-row">
            <td className="indent2">
              <strong>{data.labels.roles[r.roleId]}</strong>
              {r.toStaff > 0.001 && <span className="open-chip">{fmtNum(r.toStaff)} j à pourvoir</span>}
            </td>
            <td className="dates">{r.arrival ? `${fmtShort(r.arrival)} → ${fmtShort(r.departure!)}` : 'pas de staffing'}</td>
            <DaysCells d={r} />
            <td colSpan={4} />
          </tr>
        ))}
    </Fragment>
  )
  return (
    <div className="card synth-card">
      <table className="t synth">
        <thead>
          <tr>
            <th style={{ minWidth: 280 }}>Phase · prestation · rôle</th>
            <th>Arrivée → sortie</th>
            <th className="num" title="Lignes de charge de la version de référence">
              Plan (j)
            </th>
            <th className="num" title="Staffing + reste à pourvoir">
              Prévu (j)
            </th>
            <th className="num" title="Réalisé validé">
              Réalisé (j)
            </th>
            <th className="num" title="Prévu des jours à venir">
              Reste à faire
            </th>
            <th className="num">Budget</th>
            <th style={{ width: 220 }}>Consommation du budget</th>
            <th className="num" title="Coût équipe prévu + hors équipe">
              Coût final prévu
            </th>
            <th className="num" title="Restant = budget − coût final prévu">
              Marge prévue
            </th>
          </tr>
        </thead>
        <tbody>
          <tr className="tot-row">
            <td>Total projet</td>
            <td />
            <DaysCells d={s.total.days} bold />
            <MoneyCells m={s.total.money} threshold={threshold} bold />
          </tr>
          {s.phases.map((ph) => {
            const info = data.phases.find((x) => x.id === ph.id)
            const status = !info ? null : info.end_date < today ? 'done' : info.start_date <= today ? 'cur' : null
            return (
              <Fragment key={ph.id}>
                <tr className="phase-row">
                  <td>
                    <strong>{ph.name}</strong>
                    {info && (
                      <small className="muted">
                        {' '}
                        {fmtShort(info.start_date)} – {fmtShort(info.end_date)}
                      </small>
                    )}
                    {status && <span className={`ps ${status}`}>{status === 'done' ? 'Terminée' : 'En cours'}</span>}
                  </td>
                  <td />
                  <DaysCells d={ph.days} bold />
                  <MoneyCells m={ph.money} threshold={threshold} bold />
                </tr>
                {ph.prestations.map(prestaRow)}
              </Fragment>
            )
          })}
        </tbody>
      </table>
      <div className="legend synth-legend">
        <span>
          <i className="sw-bar cs" /> Consommé
        </span>
        <span>
          <i className="sw-bar pj" /> Coût final prévu
        </span>
        <span>
          <i className="tk" /> Attendu à date
        </span>
        <span>
          <i className="sw-bar ov" /> Dépassement prévu
        </span>
        <span>
          <sup className="gap-sup up">+2</sup> Prévu au-dessus du plan
        </span>
        <span className="push">La barre entière vaut le budget · jours en j · montants HT</span>
      </div>
    </div>
  )
}

// ───────────── Alertes ─────────────

const GROUPS: { kind: Alert['kind']; title: string; hint: string }[] = [
  { kind: 'total', title: 'Total différent du plan', hint: 'Le total staffé diffère du plan pour un rôle sur une prestation et une phase' },
  { kind: 'leave', title: 'Charge sur un congé ou un férié', hint: 'Des jours staffés tombent sur une absence : à déplacer' },
  { kind: 'soon', title: 'Postes à pourvoir bientôt', hint: 'Une ressource générique arrive prochainement sans personne nommée' },
  { kind: 'outside', title: 'Hors phase', hint: 'Du staffing avant ou après les dates de la phase de la prestation' },
  { kind: 'overload', title: 'Surcharge', hint: 'Plus d’1 j par jour, tous projets confondus' },
  { kind: 'unvalidated', title: 'Réalisé non validé', hint: 'Semaines terminées dont le réalisé reste à valider' },
]

function AlertsView({ projectId, data }: { projectId: string; data: SynthesisData }) {
  const levels = [
    { level: 'high' as const, title: 'Élevées', hint: 'À traiter en priorité', empty: 'Aucune alerte élevée : le staffing suit le plan de référence.' },
    { level: 'low' as const, title: 'Basses', hint: 'À surveiller, au jour près', empty: 'Aucune alerte basse.' },
  ]
  return (
    <div className="card alerts-card">
      {levels.map((lv) => {
        const list = data.alerts.filter((a) => a.level === lv.level)
        return (
          <Fragment key={lv.level}>
            <div className={`gh top ${lv.level}`}>
              <h3>{lv.title}</h3>
              <span className="gc">{list.length}</span>
              <p>{lv.hint}</p>
            </div>
            {list.length === 0 && <p className="muted pad">{lv.empty}</p>}
            {GROUPS.map((g) => {
              const items = list.filter((a) => a.kind === g.kind)
              if (items.length === 0) return null
              return (
                <Fragment key={g.kind}>
                  <div className="gh sub">
                    <h3>{g.title}</h3>
                    <span className="gc">{items.length}</span>
                    <p>{g.hint}</p>
                  </div>
                  <ul className="alerts">
                    {items.map((a, i) => (
                      <AlertItem key={i} projectId={projectId} data={data} a={a} />
                    ))}
                  </ul>
                </Fragment>
              )
            })}
          </Fragment>
        )
      })}
    </div>
  )
}

function Level({ a }: { a: Alert }) {
  return <span className={`lv ${a.level}`}>{a.level === 'high' ? 'Élevée' : 'Basse'}</span>
}

function MiniBar({ plan, staffed }: { plan: number; staffed: number }) {
  const scale = Math.max(plan, staffed, 0.25)
  return (
    <div className="mini-bar" title={`Plan ${fmtNum(plan)} j · staffé ${fmtNum(staffed)} j`}>
      <div className="plan" style={{ width: `${(plan / scale) * 100}%` }} />
      <div className={`staffed ${staffed > plan ? 'over' : ''}`} style={{ width: `${(staffed / scale) * 100}%` }} />
    </div>
  )
}

function AlertItem({ projectId, data, a }: { projectId: string; data: SynthesisData; a: Alert }) {
  const [moving, setMoving] = useState(false)
  const L = data.labels
  const staffingAt = (d: IsoDate) => `#/p/${projectId}/staffing/${d}`
  switch (a.kind) {
    case 'total': {
      const gap = a.staffed - a.plan
      return (
        <li>
          <Level a={a} />
          <a href={`#/p/${projectId}/staffing`} className="what">
            <strong>{L.roles[a.roleId]}</strong>
            <small>
              {L.phaseOfPrestation[a.prestationId]} · {L.prestations[a.prestationId]}
            </small>
          </a>
          <MiniBar plan={a.plan} staffed={a.staffed} />
          <span className="cv">
            Plan <b>{fmtNum(a.plan)} j</b> · Staffé <b>{fmtNum(a.staffed)} j</b>
          </span>
          <span className={`dlt ${gap > 0 ? 'up' : 'dn'}`}>
            {gap > 0 ? '+' : '−'}
            {fmtNum(Math.abs(gap))} j
          </span>
          <span className="muted why">
            {a.toStaff > 0.001 ? `${fmtNum(a.toStaff)} j à pourvoir sur les ressources génériques` : gap > 0 ? 'Staffing au-delà du plan' : 'Staffing en deçà du plan'}
          </span>
          <a href={`#/p/${projectId}/staffing`} className="go">
            Staffing →
          </a>
        </li>
      )
    }
    case 'leave':
      return (
        <li className="with-panel">
          <Level a={a} />
          <a href={staffingAt(a.from)} className="what">
            <strong>{L.people[a.personId]}</strong>
            <small>{a.roleId ? L.roles[a.roleId] : ''}</small>
          </a>
          <span className="tag">Charge sur un {a.reason}</span>
          <span className="cv">{a.from === a.to ? `le ${fmtShort(a.from)}` : `du ${fmtShort(a.from)} au ${fmtShort(a.to)}`}</span>
          <span className="dlt up">{fmtNum(a.excess)} j à déplacer</span>
          <button type="button" className="btn small primary go" onClick={() => setMoving(!moving)} aria-expanded={moving}>
            Déplacer…
          </button>
          {moving && <MovePanel projectId={projectId} data={data} personId={a.personId} dates={a.dates} onDone={() => setMoving(false)} />}
        </li>
      )
    case 'soon':
      return (
        <li>
          <Level a={a} />
          <a href={staffingAt(a.date)} className="what">
            <strong>{L.generics[a.genericId]}</strong>
            <small>Ressource générique</small>
          </a>
          <span className="cv">
            Arrivée le <b>{fmtShort(a.date)}</b>
          </span>
          <span className="dlt mu">{fmtNum(a.toStaff)} j à pourvoir</span>
          <span className="muted why">{fmtNum(a.staffed)} j déjà staffés sur cette ressource</span>
          <a href={staffingAt(a.date)} className="go">
            Affecter →
          </a>
        </li>
      )
    case 'outside': {
      const ph = data.phases.find((p) => p.name === L.phaseOfPrestation[a.prestationId])
      return (
        <li>
          <Level a={a} />
          <a href={staffingAt(a.from)} className="what">
            <strong>{L.people[a.personId]}</strong>
            <small>{L.prestations[a.prestationId]}</small>
          </a>
          <span className="dlt mu">
            {a.before > 0 && `${fmtNum(a.before)} j avant la phase`}
            {a.before > 0 && a.after > 0 && ', '}
            {a.after > 0 && `${fmtNum(a.after)} j après la phase`}
          </span>
          <span className="muted why">
            du {fmtShort(a.from)} au {fmtShort(a.to)}
            {ph && ` · phase ${ph.name} du ${fmtShort(ph.start_date)} au ${fmtShort(ph.end_date)}`}
          </span>
          <a href={staffingAt(a.from)} className="go">
            Staffing →
          </a>
        </li>
      )
    }
    case 'overload':
      return (
        <li>
          <Level a={a} />
          <a href={staffingAt(a.from)} className="what">
            <strong>{L.people[a.personId]}</strong>
            <small>
              {a.days} jour{a.days > 1 ? 's' : ''} {a.from === a.to ? `le ${fmtShort(a.from)}` : `du ${fmtShort(a.from)} au ${fmtShort(a.to)}`}
            </small>
          </a>
          <span className="tag">Surcharge</span>
          <span className="dlt up">jusqu’à {fmtNum(a.max)} j/jour</span>
          <span className="muted why">Sur ces jours : {a.byProject.map((p) => `${p.project} ${fmtNum(p.days)} j`).join(' · ')}</span>
          <a href={staffingAt(a.from)} className="go">
            Staffing →
          </a>
        </li>
      )
    case 'unvalidated':
      return (
        <li>
          <Level a={a} />
          <a href={`#/p/${projectId}/staffing/${mondayOf(a.week)}`} className="what">
            <strong>Semaine du {fmtShort(a.week)}</strong>
            <small>{a.people.length} personne{a.people.length > 1 ? 's' : ''}</small>
          </a>
          <span className="muted why">{a.people.join(', ')}</span>
          <a href={`#/p/${projectId}/staffing/${mondayOf(a.week)}`} className="go">
            Staffing →
          </a>
        </li>
      )
  }
}

/** Déplacer… : plus tard (même personne), ou sur une autre personne du même rôle, les mêmes jours. */
function MovePanel({
  projectId,
  data,
  personId,
  dates,
  onDone,
}: {
  projectId: string
  data: SynthesisData
  personId: string
  dates: IsoDate[]
  onDone: () => void
}) {
  const { data: preview } = useQuery(() => previewLeaveMove(projectId, personId, dates), [projectId, personId, dates.join()])
  if (!preview) return <div className="move-panel muted">Calcul des possibilités…</div>
  const range = (to: IsoDate[]) => (to.length === 0 ? '' : to.length === 1 ? `le ${fmtShort(to[0])}` : `du ${fmtShort(to[0])} au ${fmtShort(to[to.length - 1])}`)
  const go = async (p: Promise<string>) => {
    let msg = ''
    if (await act(p.then((m) => void (msg = m)))) {
      showToast(msg)
      onDone()
    }
  }
  return (
    <div className="move-panel">
      <div className="option">
        <div>
          <strong>Plus tard</strong> : {placedText(preview.later)} sur les prochains jours libres de {data.labels.people[personId]} dans la phase{' '}
          <span className="muted">{range(preview.later.to)}</span>
        </div>
        <button type="button" className="btn small" disabled={preview.later.placed === 0} onClick={() => go(moveLeaveLoad(projectId, personId, dates, { kind: 'later' }))}>
          Déplacer plus tard
        </button>
      </div>
      {preview.others.length === 0 ? (
        <div className="option muted">Aucune autre personne de ce rôle dans le projet.</div>
      ) : (
        preview.others.map((o) => (
          <div key={o.personId} className="option">
            <div>
              <strong>Sur {data.labels.people[o.personId]}</strong> : {placedText(o.plan)}, les mêmes jours
            </div>
            <button
              type="button"
              className="btn small"
              disabled={o.plan.placed === 0}
              onClick={() => go(moveLeaveLoad(projectId, personId, dates, { kind: 'person', personId: o.personId }))}
            >
              Confier à {data.labels.people[o.personId].split(' ')[0]}
            </button>
          </div>
        ))
      )}
    </div>
  )
}

function placedText(p: { placed: number; missing: number }) {
  return `${fmtNum(p.placed)} j replacés${p.missing > 0 ? `, ${fmtNum(p.missing)} j sans place (restent à staffer)` : ''}`
}
