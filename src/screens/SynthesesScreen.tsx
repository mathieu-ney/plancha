import { Fragment, useState } from 'react'
import { getSynthesis, moveLeaveLoad, previewLeaveMove, type SynthesisData } from '../data'
import { fmtShort, mondayOf, type IsoDate } from '../domain/dates'
import type { Alert, Days, Money, PrestationSynthesis, Verdict } from '../domain/synthesis'
import { act, fmtEur, showToast } from '../ui/actions'
import { fmtNum } from '../ui/calendarUtils'
import { Card } from '../ui/components'
import { useQuery } from '../ui/hooks'

const pct = (r: number | null) => (r === null ? '—' : `${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 }).format(r * 100)} %`)
const VERDICT: Record<Verdict, string> = { good: 'ok', warn: 'warn', bad: 'bad', none: '' }

/** Synthèses (SPEC §5) : vue Projet et Alertes, sur la version de référence du plan. */
export function SynthesesScreen({ projectId, view }: { projectId: string; view: 'projet' | 'alertes' }) {
  const { data } = useQuery(() => getSynthesis(projectId), [projectId])
  if (!data) return <div className="muted">Chargement…</div>
  const high = data.alerts.filter((a) => a.level === 'high').length
  const low = data.alerts.length - high
  return (
    <div className="stack">
      <div className="page-head" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
        <h1>Synthèses</h1>
        <div className="segmented" role="tablist">
          <a role="tab" aria-selected={view === 'projet'} className={view === 'projet' ? 'active' : ''} href={`#/p/${projectId}/syntheses`}>
            Projet
          </a>
          <a role="tab" aria-selected={view === 'alertes'} className={view === 'alertes' ? 'active' : ''} href={`#/p/${projectId}/syntheses/alertes`}>
            Alertes <span className={`count ${high ? 'high' : ''}`}>{high}</span> <span className="count">{low}</span>
          </a>
        </div>
        {data.reference ? (
          <span className="muted">
            Référence : plan <strong>V{data.reference.number}</strong>
            {data.reference.label ? ` · ${data.reference.label}` : ''}
          </span>
        ) : null}
      </div>
      {!data.reference || !data.project ? (
        <div className="notice warn">⚠ Aucune version du plan n’est enregistrée : les synthèses portent sur la version de référence.</div>
      ) : view === 'projet' ? (
        <ProjectView projectId={projectId} data={data} high={high} />
      ) : (
        <AlertsView projectId={projectId} data={data} />
      )}
    </div>
  )
}

// ───────────── Vue Projet ─────────────

function ProjectView({ projectId, data, high }: { projectId: string; data: SynthesisData; high: number }) {
  const s = data.project!
  const { whereNow, whereGoing, toFix } = s
  const coverage = toFix.staffedFuture + toFix.toStaffFuture > 0 ? toFix.staffedFuture / (toFix.staffedFuture + toFix.toStaffFuture) : 1
  return (
    <>
      <div className="indicators">
        <section className={`indicator ${VERDICT[whereNow.verdict]}`}>
          <h3>Où en est-on ?</h3>
          <div className="verdict">{whereNow.label}</div>
          <MoneyBar money={s.total.money} />
          <p>
            Consommé <strong>{fmtEur(whereNow.consumed)}</strong> pour un attendu au {fmtShort(whereNow.cutoff)} de{' '}
            <strong>{fmtEur(whereNow.expected)}</strong> ({whereNow.gap >= 0 ? '+' : ''}
            {fmtEur(whereNow.gap)}).
          </p>
          {whereNow.unvalidatedWeeks > 0 && (
            <p className="warn-text">
              {whereNow.unvalidatedWeeks} semaine{whereNow.unvalidatedWeeks > 1 ? 's' : ''} terminée{whereNow.unvalidatedWeeks > 1 ? 's' : ''} non
              validée{whereNow.unvalidatedWeeks > 1 ? 's' : ''} : le consommé est incomplet (<a href={`#/p/${projectId}/realise`}>Réalisé</a>).
            </p>
          )}
          {whereNow.main && Math.abs(whereNow.main.money.consumed - whereNow.main.money.expected) >= 1 && (
            <p className="muted">
              Principal écart : {whereNow.main.label} ({whereNow.main.money.consumed > whereNow.main.money.expected ? '+' : ''}
              {fmtEur(whereNow.main.money.consumed - whereNow.main.money.expected)}).
            </p>
          )}
        </section>
        <section className={`indicator ${VERDICT[whereGoing.verdict]}`}>
          <h3>Où va-t-on ?</h3>
          <div className="verdict">Marge prévue {pct(whereGoing.rate)}</div>
          <MarginGauge rate={whereGoing.rate} threshold={whereGoing.threshold} plan={whereGoing.planRate} />
          <p>
            <strong>{fmtEur(whereGoing.margin)}</strong> de marge prévue, seuil {pct(whereGoing.threshold)}.
          </p>
          {whereGoing.rate !== null && whereGoing.planRate !== null && (
            <p className="muted">
              Plan de charge : {pct(whereGoing.planRate)} ({whereGoing.rate >= whereGoing.planRate ? '+' : '−'}
              {new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 }).format(Math.abs(whereGoing.rate - whereGoing.planRate) * 100)} pt).
            </p>
          )}
        </section>
        <section className={`indicator ${high ? 'bad' : toFix.toStaffFuture > 0 ? 'warn' : 'ok'}`}>
          <h3>Ce qui reste à régler</h3>
          <div className="verdict">
            {high ? `${high} alerte${high > 1 ? 's' : ''} élevée${high > 1 ? 's' : ''}` : 'Aucune alerte élevée'}
          </div>
          <div className="ring-row">
            <Ring value={coverage} />
            <div>
              <div>
                <strong>{fmtNum(toFix.staffedFuture)} j</strong> staffés à venir
              </div>
              <div>
                <strong>{fmtNum(toFix.toStaffFuture)} j</strong> restent à pourvoir
              </div>
              {toFix.nextArrival && (
                <div className="muted">
                  Prochaine arrivée à pourvoir : {toFix.nextArrival.label} le {fmtShort(toFix.nextArrival.date)}
                </div>
              )}
            </div>
          </div>
          <p className="links">
            <a href={`#/p/${projectId}/syntheses/alertes`}>Voir les alertes</a> · <a href={`#/p/${projectId}/staffing`}>Ouvrir le staffing</a>
          </p>
        </section>
      </div>

      <ProjectTable data={data} />

      <Card title="Versions du plan de charge" hint="Lignes de charge valorisées aux CJM, comme dans le Plan de charge." flush>
        <table className="t">
          <thead>
            <tr>
              <th>Version</th>
              <th className="num">Budget</th>
              <th className="num">Coût du plan</th>
              <th className="num">Marge</th>
              <th className="num">Taux</th>
              <th className="num">Jours</th>
            </tr>
          </thead>
          <tbody>
            {data.versions.map(({ version: v, totals: t }) => (
              <tr key={v.id} className={v.id === data.reference?.id ? 'ref-row' : ''}>
                <td>
                  <strong>V{v.number}</strong> {v.label && <span className="muted">{v.label}</span>}{' '}
                  {v.status === 'draft' ? (
                    <span className="chip warn">brouillon</span>
                  ) : v.id === data.reference?.id ? (
                    <span className="chip accent">référence</span>
                  ) : null}
                </td>
                <td className="num">{fmtEur(t.budget)}</td>
                <td className="num">{fmtEur(t.teamCost + t.extraCost)}</td>
                <td className={`num ${t.margin < 0 ? 'neg' : ''}`}>{fmtEur(t.margin)}</td>
                <td className="num">{pct(t.rate)}</td>
                <td className="num">{fmtNum(t.days)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  )
}

/** Barre de consommation : la barre entière vaut le budget ; trait = attendu à date ; hachuré rouge = dépassement prévu. */
function MoneyBar({ money, small }: { money: Money; small?: boolean }) {
  const scale = Math.max(money.budget, money.finalCost, 1)
  const w = (v: number) => `${Math.min(100, (v / scale) * 100)}%`
  const over = money.finalCost > money.budget
  const ahead = money.expected > 0 && money.consumed > money.expected * 1.05
  return (
    <div
      className={`money-bar ${small ? 'small' : ''}`}
      title={`Consommé ${fmtEur(money.consumed)} · attendu à date ${fmtEur(money.expected)} · coût final prévu ${fmtEur(money.finalCost)} · budget ${fmtEur(money.budget)}`}
    >
      <div className="budget" style={{ width: w(money.budget) }} />
      <div className={`final ${over ? 'over' : ''}`} style={{ width: w(money.finalCost) }} />
      {over && <div className="overflow" style={{ left: w(money.budget), width: `calc(${w(money.finalCost)} - ${w(money.budget)})` }} />}
      <div className={`consumed ${ahead ? 'ahead' : ''}`} style={{ width: w(money.consumed) }} />
      {money.expected > 0 && <div className="expected" style={{ left: w(money.expected) }} />}
    </div>
  )
}

/** Jauge de marge 0–40 %, avec le seuil et la marge du plan de charge. */
function MarginGauge({ rate, threshold, plan }: { rate: number | null; threshold: number; plan: number | null }) {
  const pos = (r: number) => `${Math.max(0, Math.min(100, (r / 0.4) * 100))}%`
  return (
    <div className="gauge">
      <div className="track">
        <div className="below" style={{ width: pos(threshold) }} />
        <div className="threshold" style={{ left: pos(threshold) }} title={`Seuil ${pct(threshold)}`} />
        {plan !== null && <div className="plan" style={{ left: pos(plan) }} title={`Plan de charge ${pct(plan)}`} />}
        {rate !== null && <div className={`needle ${rate < 0 ? 'neg' : ''}`} style={{ left: pos(rate) }} />}
      </div>
      <div className="scale">
        <span>0 %</span>
        <span>20 %</span>
        <span>40 %</span>
      </div>
    </div>
  )
}

function Ring({ value }: { value: number }) {
  const r = 22
  const c = 2 * Math.PI * r
  return (
    <svg width="56" height="56" viewBox="0 0 56 56" className="ring" aria-label={`Staffing couvert à ${Math.round(value * 100)} %`}>
      <circle cx="28" cy="28" r={r} className="bg" />
      <circle cx="28" cy="28" r={r} className="fg" strokeDasharray={`${c * value} ${c}`} transform="rotate(-90 28 28)" />
      <text x="28" y="32" textAnchor="middle">
        {Math.round(value * 100)}%
      </text>
    </svg>
  )
}

function DaysCells({ d }: { d: Days }) {
  const gap = d.prevu - d.plan
  return (
    <>
      <td className="num">{fmtNum(d.plan)}</td>
      <td className="num">
        {fmtNum(d.prevu)}
        {Math.abs(gap) > 0.001 && (
          <span className={`gap ${gap > 0 ? 'neg' : ''}`}>
            {' '}
            ({gap > 0 ? '+' : '−'}
            {fmtNum(Math.abs(gap))})
          </span>
        )}
      </td>
      <td className="num">{fmtNum(d.actual)}</td>
      <td className="num">{fmtNum(d.raf)}</td>
    </>
  )
}

function MoneyCells({ m }: { m: Money }) {
  return (
    <>
      <td className="num">{fmtEur(m.budget)}</td>
      <td className="bar-cell">
        <MoneyBar money={m} small />
      </td>
      <td className="num">{fmtEur(m.finalCost)}</td>
      <td className={`num ${m.margin < 0 ? 'neg' : ''}`}>
        {fmtEur(m.margin)} <span className="muted small">{pct(m.rate)}</span>
      </td>
    </>
  )
}

function ProjectTable({ data }: { data: SynthesisData }) {
  const s = data.project!
  const [open, setOpen] = useState<Set<string>>(new Set())
  const toggle = (id: string) => {
    const n = new Set(open)
    if (n.has(id)) n.delete(id)
    else n.add(id)
    setOpen(n)
  }
  const prestaRow = (p: PrestationSynthesis) => (
    <Fragment key={p.id}>
      <tr className="presta-row" onClick={() => toggle(p.id)}>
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
        <DaysCells d={p.days} />
        <MoneyCells m={p.money} />
      </tr>
      {open.has(p.id) &&
        p.roles.map((r) => (
          <tr key={r.roleId} className="role-row">
            <td className="indent2">
              <strong>{data.labels.roles[r.roleId]}</strong>{' '}
              <span className="muted small">
                {r.arrival ? `${fmtShort(r.arrival)} → ${fmtShort(r.departure!)}` : 'pas de staffing'}
              </span>
              {r.toStaff > 0.001 && <span className="chip warn">{fmtNum(r.toStaff)} j à pourvoir</span>}
            </td>
            <DaysCells d={r} />
            <td colSpan={4} />
          </tr>
        ))}
    </Fragment>
  )
  return (
    <Card title="Par phase et prestation" hint="Plan de la version de référence ; prévu = staffing + reste à pourvoir ; réalisé validé." flush>
      <table className="t synth">
        <thead>
          <tr>
            <th style={{ minWidth: 260 }}>Phase · prestation</th>
            <th className="num">Plan</th>
            <th className="num">Prévu (écart)</th>
            <th className="num">Réalisé</th>
            <th className="num">Reste à faire</th>
            <th className="num">Budget</th>
            <th style={{ width: 200 }}>Consommation</th>
            <th className="num">Coût final prévu</th>
            <th className="num">Marge prévue</th>
          </tr>
        </thead>
        <tbody>
          {s.phases.map((ph) => (
            <Fragment key={ph.id}>
              <tr className="phase-row">
                <td>
                  <strong>{ph.name}</strong>
                </td>
                <DaysCells d={ph.days} />
                <MoneyCells m={ph.money} />
              </tr>
              {ph.prestations.map(prestaRow)}
            </Fragment>
          ))}
          <tr className="total-row">
            <td>Total</td>
            <DaysCells d={s.total.days} />
            <MoneyCells m={s.total.money} />
          </tr>
        </tbody>
      </table>
      <p className="muted small legend-line">
        Barre : la longueur totale vaut le budget ; foncé = consommé, clair = coût final prévu, trait = attendu à date, hachuré rouge =
        dépassement prévu. Jours en j ; montants HT.
      </p>
    </Card>
  )
}

// ───────────── Alertes ─────────────

const LOW_GROUPS: { kind: Alert['kind']; title: string }[] = [
  { kind: 'outside', title: 'Hors phase' },
  { kind: 'overload', title: 'Surcharge' },
  { kind: 'unvalidated', title: 'Réalisé non validé' },
]

function AlertsView({ projectId, data }: { projectId: string; data: SynthesisData }) {
  const high = data.alerts.filter((a) => a.level === 'high')
  const low = data.alerts.filter((a) => a.level === 'low')
  return (
    <>
      <Card title={`Élevées (${high.length})`} flush>
        {high.length === 0 ? (
          <p className="muted pad">Aucune alerte élevée : le staffing suit le plan de référence.</p>
        ) : (
          <ul className="alerts">
            {high.map((a, i) => (
              <AlertItem key={i} projectId={projectId} data={data} a={a} />
            ))}
          </ul>
        )}
      </Card>
      <Card title={`Basses (${low.length})`} flush>
        {low.length === 0 ? (
          <p className="muted pad">Aucune alerte basse.</p>
        ) : (
          LOW_GROUPS.map((g) => {
            const list = low.filter((a) => a.kind === g.kind)
            if (list.length === 0) return null
            return (
              <div key={g.kind} className="alert-group">
                <h4>
                  {g.title} <span className="muted">({list.length})</span>
                </h4>
                <ul className="alerts">
                  {list.map((a, i) => (
                    <AlertItem key={i} projectId={projectId} data={data} a={a} />
                  ))}
                </ul>
              </div>
            )
          })
        )}
      </Card>
    </>
  )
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
          <span className="tag">Total différent du plan</span>
          <a href={`#/p/${projectId}/staffing`} className="what">
            <strong>{L.roles[a.roleId]}</strong> · {L.phaseOfPrestation[a.prestationId]} · {L.prestations[a.prestationId]}
          </a>
          <MiniBar plan={a.plan} staffed={a.staffed} />
          <span className={`num ${gap > 0 ? 'neg' : 'warn-text'}`}>
            {gap > 0 ? '+' : '−'}
            {fmtNum(Math.abs(gap))} j
          </span>
          <span className="muted why">
            {fmtNum(a.staffed)} j staffés pour {fmtNum(a.plan)} j au plan
            {a.toStaff > 0.001 ? ` : ${fmtNum(a.toStaff)} j à pourvoir sur les ressources génériques` : gap > 0 ? ' : staffing au-delà du plan' : ''}.
          </span>
        </li>
      )
    }
    case 'leave':
      return (
        <li className="with-panel">
          <span className="tag">Charge sur un {a.reason}</span>
          <a href={staffingAt(a.from)} className="what">
            <strong>{L.people[a.personId]}</strong> {a.roleId && <span className="muted">{L.roles[a.roleId]}</span>}
          </a>
          <span>{a.from === a.to ? `le ${fmtShort(a.from)}` : `du ${fmtShort(a.from)} au ${fmtShort(a.to)}`}</span>
          <span className="num neg">{fmtNum(a.excess)} j à déplacer</span>
          <button type="button" className="btn small primary" onClick={() => setMoving(!moving)} aria-expanded={moving}>
            Déplacer…
          </button>
          {moving && <MovePanel projectId={projectId} data={data} personId={a.personId} dates={a.dates} onDone={() => setMoving(false)} />}
        </li>
      )
    case 'soon':
      return (
        <li>
          <span className="tag">Poste à pourvoir bientôt</span>
          <a href={staffingAt(a.date)} className="what">
            <strong>{L.generics[a.genericId]}</strong>
          </a>
          <span>arrivée le {fmtShort(a.date)}</span>
          <span className="muted why">
            {fmtNum(a.toStaff)} j à pourvoir · {fmtNum(a.staffed)} j déjà staffés sur cette ressource
          </span>
        </li>
      )
    case 'outside': {
      const ph = data.phases.find((p) => p.name === L.phaseOfPrestation[a.prestationId])
      return (
        <li>
          <a href={staffingAt(a.from)} className="what">
            <strong>{L.people[a.personId]}</strong> · {L.prestations[a.prestationId]}
          </a>
          <span>
            {a.before > 0 && `${fmtNum(a.before)} j avant la phase`}
            {a.before > 0 && a.after > 0 && ', '}
            {a.after > 0 && `${fmtNum(a.after)} j après la phase`}
          </span>
          <span className="muted why">
            du {fmtShort(a.from)} au {fmtShort(a.to)}
            {ph && ` · phase ${ph.name} du ${fmtShort(ph.start_date)} au ${fmtShort(ph.end_date)}`}
          </span>
        </li>
      )
    }
    case 'overload':
      return (
        <li>
          <a href={staffingAt(a.from)} className="what">
            <strong>{L.people[a.personId]}</strong>
          </a>
          <span>
            {a.days} jour{a.days > 1 ? 's' : ''} {a.from === a.to ? `le ${fmtShort(a.from)}` : `du ${fmtShort(a.from)} au ${fmtShort(a.to)}`}
          </span>
          <span className="num neg">jusqu’à {fmtNum(a.max)} j/jour</span>
          <span className="muted why">Sur ces jours : {a.byProject.map((p) => `${p.project} ${fmtNum(p.days)} j`).join(' · ')}</span>
        </li>
      )
    case 'unvalidated':
      return (
        <li>
          <a href={`#/p/${projectId}/realise/${mondayOf(a.week)}`} className="what">
            <strong>Semaine du {fmtShort(a.week)}</strong>
          </a>
          <span className="muted why">{a.people.join(', ')}</span>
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
