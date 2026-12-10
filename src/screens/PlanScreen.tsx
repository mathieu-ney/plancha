import { Fragment, useMemo, useState, type ReactNode } from 'react'
import {
  addExtraCost,
  addPrestation,
  createDraftVersion,
  discardDraft,
  getPlanCalendar,
  getProjectSettings,
  getVersionContent,
  listHolidayOverrides,
  listPrestations,
  listVersions,
  movePrestation,
  removeExtraCostFromVersion,
  removePrestationFromVersion,
  saveVersion,
  setLoadLine,
  setLoadLineStrategy,
  setPrestationBudget,
  setVersionLabel,
  STRATEGIES,
  updateExtraCost,
  updatePrestation,
  type AllocationState,
  type PlanVersion,
  type Strategy,
  type ProjectSettings,
} from '../data'
import { fmtShort, todayIso } from '../domain/dates'
import { holidaySet, workingDays } from '../domain/holidays'
import { daysToFte, fteToDays } from '../domain/fte'
import { cjmAt } from '../domain/valuation'
import { buildPlanTable, findRow, lineKey, type Figures, type PlanTable, type PrestationRow } from '../domain/planTable'
import { isEditable } from '../domain/versionLock'
import { PlanCalendar } from './PlanCalendar'
import { act, confirmAction, fmtEur, parseNum } from '../ui/actions'
import { Field, Hint, IconButton } from '../ui/components'
import { useQuery } from '../ui/hooks'

const fmtNum = (n: number) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(n)
const fmtPct = (r: number | null) => (r === null ? '—' : `${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 }).format(r * 100)} %`)

const validDays = (v: string) => {
  if (v.trim() === '') return null
  const n = parseNum(v)
  return Number.isFinite(n) && n >= 0 && n * 4 === Math.trunc(n * 4) ? null : 'Jours au pas de 0,25 j.'
}
const validFte = (v: string) => {
  if (v.trim() === '') return null
  const n = parseNum(v)
  return Number.isFinite(n) && n >= 0 ? null : 'ETP positif (ex. 0,5).'
}

/** Unité de saisie des lignes de charge dans le Tableau, conservée d'une visite à l'autre. */
type LoadUnit = 'days' | 'fte'
const UNIT_KEY = 'plancha.plan.unit'
function useLoadUnit(): [LoadUnit, (u: LoadUnit) => void] {
  const [u, setU] = useState<LoadUnit>(() => (localStorage.getItem(UNIT_KEY) === 'fte' ? 'fte' : 'days'))
  return [
    u,
    (v: LoadUnit) => {
      localStorage.setItem(UNIT_KEY, v)
      setU(v)
    },
  ]
}

/** Charge d'un rôle à afficher : jours, ou ETP sur `wd` jours ouvrés. */
const showLoad = (days: number, unit: LoadUnit, wd: number) => (unit === 'fte' && wd > 0 ? daysToFte(days, wd) : days)

const validEur = (v: string) => {
  if (v.trim() === '') return null
  const n = parseNum(v)
  return Number.isFinite(n) && n >= 0 ? null : 'Montant invalide.'
}

/** Plan de charge (SPEC §5) : vue Tableau (budget et charge par prestation) et vue Calendrier, versionnées. */
export function PlanScreen({ projectId }: { projectId: string }) {
  const { data: settings } = useQuery(() => getProjectSettings(projectId), [projectId])
  const { data: versions } = useQuery(() => listVersions(projectId), [projectId])
  const { data: prestations } = useQuery(() => listPrestations(projectId), [projectId])
  const { data: overrides } = useQuery(listHolidayOverrides, [])
  const [picked, setPicked] = useState<{ project: string; id: string } | null>(null)
  const [view, setView] = useState<'table' | 'calendar'>('table')

  const draft = versions?.find((v) => v.status === 'draft')
  const saved = versions?.filter((v) => v.status === 'saved') ?? []
  const reference = saved[saved.length - 1]
  const selected =
    versions?.find((v) => picked?.project === projectId && v.id === picked.id) ?? draft ?? reference
  // Comparaison : le brouillon face à la référence ; une version enregistrée face à la précédente.
  const compare =
    selected?.status === 'draft' ? reference : saved.filter((v) => selected && v.number < selected.number).pop()

  const { data: content } = useQuery(
    () => (selected ? getVersionContent(selected.id) : Promise.resolve(undefined)),
    [selected?.id],
  )
  const { data: cal } = useQuery(
    () => (selected ? getPlanCalendar(projectId, selected.id) : Promise.resolve(undefined)),
    [projectId, selected?.id],
  )
  const { data: compareCal } = useQuery(
    () => (compare && view === 'calendar' ? getPlanCalendar(projectId, compare.id) : Promise.resolve(undefined)),
    [projectId, compare?.id, view],
  )
  const { data: compareContent } = useQuery(
    () => (compare ? getVersionContent(compare.id) : Promise.resolve(undefined)),
    [compare?.id],
  )

  if (!settings || !versions || !prestations || !overrides) return <div className="muted">Chargement…</div>

  const holidays = holidaySet(settings.project.start_date, settings.project.end_date, overrides)
  const input = {
    phases: settings.phases,
    prestations,
    roles: settings.roles.map((r) => ({ id: r.role.id, code: r.role.code, cjm: r.cjm })),
    holidays,
  }
  const table = content ? buildPlanTable(input, content) : undefined
  const compareTable = compareContent ? buildPlanTable(input, compareContent) : undefined
  const select = (v: PlanVersion) => setPicked({ project: projectId, id: v.id })

  // Jours planifiés par prestation × rôle, et état de répartition par phase × rôle (pour le Tableau).
  const planned = new Map<string, number>()
  if (cal) {
    const roleOf = new Map(cal.resources.map((r) => [r.id, r.role_id]))
    for (const l of cal.loads) {
      const k = lineKey(l.prestation_id, roleOf.get(l.generic_resource_id) ?? '')
      planned.set(k, (planned.get(k) ?? 0) + l.days)
    }
  }

  return (
    <div className="stack">
      <VersionBar
        versions={versions}
        selected={selected}
        compare={compare}
        projectId={projectId}
        onSelect={select}
        view={view}
        onView={setView}
      />
      {(settings.phases.length === 0 || settings.roles.length === 0) && (
        <div className="notice warn">
          ⚠ Ajoutez d'abord les phases et les rôles du projet dans{' '}
          <a href={`#/p/${projectId}/parametres`}>⚙ Paramètres</a>.
        </div>
      )}
      {settings.roles.some((r) => r.cjm.length === 0) && (
        <div className="notice warn">
          ⚠ CJM manquant pour {settings.roles.filter((r) => r.cjm.length === 0).map((r) => r.role.code).join(', ')} : ces jours
          sont valorisés à 0 €. <a href={`#/p/${projectId}/parametres`}>Compléter dans ⚙ Paramètres</a>
        </div>
      )}
      {view === 'calendar' && selected && content && cal && (
        <PlanCalendar
          settings={settings}
          version={selected}
          prestations={prestations}
          content={content}
          cal={cal}
          compare={compare && compareCal ? { number: compare.number, cal: compareCal } : undefined}
          holidays={holidays}
        />
      )}
      {view === 'table' && selected && table && (
        <PlanGrid
          planned={planned}
          allocations={cal?.allocations ?? []}
          settings={settings}
          version={selected}
          table={table}
          compareTable={compareTable}
          compareLabel={compare ? `V${compare.number}` : undefined}
          strategies={content?.strategies}
          holidays={holidays}
        />
      )}
    </div>
  )
}

// ───────────── Barre des versions ─────────────

function VersionBar({
  versions,
  selected,
  compare,
  projectId,
  onSelect,
  view,
  onView,
}: {
  view: 'table' | 'calendar'
  onView: (v: 'table' | 'calendar') => void
  versions: PlanVersion[]
  selected: PlanVersion | undefined
  compare: PlanVersion | undefined
  projectId: string
  onSelect: (v: PlanVersion) => void
}) {
  const draft = versions.find((v) => v.status === 'draft')
  const hasSaved = versions.some((v) => v.status === 'saved')
  const [label, setLabel] = useState('')

  const create = async () => {
    const p = createDraftVersion(projectId)
    if (await act(p, 'Brouillon créé à partir de la dernière version enregistrée.')) {
      const id = await p
      onSelect({ ...versions[0], id, status: 'draft', edit_state: 'draft' })
    }
  }
  const save = async () => {
    if (!draft) return
    const lbl = label || draft.label
    if (!confirmAction(`Enregistrer la V${draft.number}${lbl ? ` « ${lbl} »` : ''} ? Elle deviendra la version de référence ; elle restera modifiable tant qu'aucun staffing ni réalisé n'est saisi.`))
      return
    if (await act(saveVersion(draft.id, lbl), `V${draft.number} enregistrée : c'est la nouvelle référence.`)) setLabel('')
  }
  const discard = () => {
    if (draft && confirmAction(`Abandonner le brouillon V${draft.number} ? Ses modifications seront perdues.`))
      void act(discardDraft(draft.id), 'Brouillon abandonné.')
  }

  return (
    <div className="page-head" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
      <div className="versions" role="tablist" aria-label="Versions du plan">
        {versions.map((v) => (
          <button
            key={v.id}
            type="button"
            role="tab"
            aria-selected={v.id === selected?.id}
            className={`version ${v.id === selected?.id ? 'active' : ''} ${v.status}`}
            title={v.label || undefined}
            onClick={() => onSelect(v)}
          >
            V{v.number}
            {v.status === 'draft' ? ' · brouillon' : v === versions.filter((x) => x.status === 'saved').pop() ? ' · réf.' : ''}
          </button>
        ))}
      </div>
      <div className="actions">
        <div className="seg" role="tablist" aria-label="Vue">
          <button type="button" className={view === 'table' ? 'active' : ''} onClick={() => onView('table')}>
            Tableau
          </button>
          <button type="button" className={view === 'calendar' ? 'active' : ''} onClick={() => onView('calendar')}>
            Calendrier
          </button>
        </div>
        {!draft && (
          <button type="button" className="btn primary" onClick={create}>
            Nouvelle version
          </button>
        )}
        {draft && selected?.id === draft.id && (
          <>
            <input
              className="field boxed"
              style={{ width: 260 }}
              placeholder="Libellé (ex. Après COPIL du 25/06)"
              value={label || draft.label}
              onChange={(e) => setLabel(e.target.value)}
              onBlur={() => label && act(setVersionLabel(draft.id, label))}
            />
            {hasSaved && (
              <button type="button" className="btn ghost" onClick={discard}>
                Abandonner
              </button>
            )}
            <button type="button" className="btn primary" onClick={save}>
              Enregistrer la version
            </button>
          </>
        )}
        {draft && selected?.id !== draft.id && (
          <button type="button" className="btn" onClick={() => onSelect(draft)}>
            Aller au brouillon V{draft.number}
          </button>
        )}
      </div>
      <div className="version-info">
        {selected?.status === 'saved' ? (
          <>
            <span className={`chip ${selected.edit_state === 'open' ? 'accent' : ''}`}>
              {selected.edit_state === 'open' ? 'Modifiable' : selected.edit_state === 'frozen' ? '🔒 Figée' : '🔒 Lecture seule'}
            </span>
            <Hint
              title={selected.edit_state === 'open' ? 'Version modifiable' : selected.edit_state === 'frozen' ? 'Version figée' : 'Ancienne version'}
              rules={
                selected.edit_state === 'open'
                  ? [
                      'Version de référence : le staffing et les synthèses s’y comparent.',
                      'Modifiable tant qu’aucun staffing ni réalisé n’est saisi sur le projet.',
                      'Les modifications s’appliquent tout de suite aux synthèses.',
                    ]
                  : selected.edit_state === 'frozen'
                    ? [
                        'Du staffing ou du réalisé est saisi : la version de référence ne se modifie plus.',
                        '« Nouvelle version » crée un brouillon à partir d’elle pour la faire évoluer.',
                      ]
                    : ['Une version plus récente existe : celle-ci est conservée pour comparaison.']
              }
            />
            <span className="muted">Enregistrée le {selected.saved_at ? fmtShort(selected.saved_at.slice(0, 10)) : '?'}</span>
            {selected.label && <span>· {selected.label}</span>}
          </>
        ) : (
          <>
            <span className="chip accent">Brouillon</span>
            <Hint
              title="Brouillon"
              rules={[
                'Sans effet sur le staffing ni les synthèses tant qu’il n’est pas enregistré.',
                '« Enregistrer la version » en fait la version de référence.',
                'Elle reste ensuite modifiable tant qu’aucun staffing ni réalisé n’est saisi.',
              ]}
            />
          </>
        )}
        {compare && <span className="muted">· écarts vs V{compare.number}</span>}
      </div>
    </div>
  )
}

// ───────────── Tableau ─────────────

function PlanGrid({
  settings,
  version,
  table,
  compareTable,
  compareLabel,
  planned,
  allocations,
  strategies,
  holidays,
}: {
  holidays: Set<string>
  planned: Map<string, number>
  allocations: AllocationState[]
  /** Mode choisi par ligne de charge (prestation|rôle) ; absent : celui du rôle. */
  strategies: Map<string, Strategy> | undefined
  settings: ProjectSettings
  version: PlanVersion
  table: PlanTable
  compareTable: PlanTable | undefined
  compareLabel: string | undefined
}) {
  const editable = isEditable(version.edit_state)
  const roles = settings.roles.map((r) => r.role)
  const threshold = settings.project.margin_threshold
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [unit, setUnit] = useLoadUnit()
  // Jours ouvrés (hors fériés) de chaque phase et du projet : base des ETP.
  const wdPhase = useMemo(
    () => new Map(settings.phases.map((ph) => [ph.id, workingDays(ph.start_date, ph.end_date, holidays).length])),
    [settings.phases, holidays],
  )
  /** ETP du projet par rôle : somme des ETP de chaque phase. */
  const fteSum = (t: PlanTable | undefined) => {
    if (!t) return undefined
    const out: Record<string, number> = {}
    for (const b of t.phases)
      for (const [role, days] of Object.entries(b.totals.byRole))
        out[role] = (out[role] ?? 0) + daysToFte(days, wdPhase.get(b.phase.id) ?? 0)
    return out
  }
  const [adding, setAdding] = useState<string | null>(null)
  const [newLabel, setNewLabel] = useState('')
  const toggle = (id: string) => {
    const s = new Set(open)
    if (s.has(id)) s.delete(id)
    else s.add(id)
    setOpen(s)
  }

  const addPresta = async (phaseId: string) => {
    if (!newLabel.trim()) return
    if (await act(addPrestation(version.id, phaseId, newLabel))) {
      setNewLabel('')
      setAdding(null)
    }
  }

  const compareRow = (id: string) => (compareTable ? findRow(compareTable, id) : undefined)
  const comparePhase = (id: string) => compareTable?.phases.find((b) => b.phase.id === id)?.totals
  const cols = 7 + roles.length

  return (
    <>
    <div className="form-row unit-row">
      <span className="muted">Charge par rôle en</span>
      <div className="seg" role="tablist" aria-label="Unité de saisie">
        <button type="button" className={unit === 'days' ? 'active' : ''} onClick={() => setUnit('days')} title="Jours de charge par rôle">
          jours
        </button>
        <button
          type="button"
          className={unit === 'fte' ? 'active' : ''}
          onClick={() => setUnit('fte')}
          title="ETP par rôle : 1 ETP = tous les jours ouvrés (hors fériés) de la phase de la prestation ; stocké en jours, au 0,25 j près"
        >
          ETP
        </button>
      </div>
      <Hint
        title="Saisie en ETP"
        rules={[
          '1 ETP = 5 j par semaine sur la phase de la prestation, jours fériés exclus.',
          'Le plan reste enregistré en jours, au 0,25 j près.',
          'Ligne de phase : ETP de la phase ; Total projet : somme des ETP des phases.',
          'Les colonnes Jours et coûts restent en jours et en €.',
        ]}
      />
    </div>
    <div className="card plan-grid-wrap">
      <table className="t plan-grid">
        <thead>
          <tr>
            <th style={{ minWidth: 280 }}>Phase · prestation</th>
            {settings.roles.map(({ role: r, cjm }) => {
              const now = cjmAt(cjm, todayIso())
              const history = [...cjm].sort((a, b) => a.effective_date.localeCompare(b.effective_date))
              return (
                <th
                  key={r.id}
                  className="num role-col"
                  title={[r.label, ...history.map((c) => `depuis le ${fmtShort(c.effective_date)} : ${fmtEur(c.amount)}`)].join('\n')}
                >
                  {r.code}
                  {unit === 'fte' && <small className="cjm">ETP</small>}
                  <small className="cjm">{now !== undefined ? fmtEur(now) : 'CJM ?'}</small>
                </th>
              )
            })}
            <th className="num">Jours</th>
            <th className="num">Coût équipe</th>
            <th className="num">Hors équipe</th>
            <th className="num budget-col">Budget (€)</th>
            <th className="num">Marge</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {table.phases.map((block) => {
            const ref = comparePhase(block.phase.id)
            return (
              <Fragment key={block.phase.id}>
                <tr className="phase-row">
                  <td>
                    <strong>{block.phase.name}</strong>{' '}
                    <span className="muted">
                      {fmtShort(block.phase.start_date)} → {fmtShort(block.phase.end_date)}
                    </span>
                    <AllocationChips phaseId={block.phase.id} allocations={allocations} roles={roles} table={block} />
                  </td>
                  <FigureCells
                    f={block.totals}
                    ref_={ref}
                    roles={roles}
                    threshold={threshold}
                    unit={unit}
                    wd={wdPhase.get(block.phase.id) ?? 0}
                  />
                  <td className="actions">
                    {editable && (
                      <button
                        type="button"
                        className="btn ghost small"
                        onClick={() => {
                          setAdding(block.phase.id)
                          setNewLabel('')
                        }}
                      >
                        + Prestation
                      </button>
                    )}
                  </td>
                </tr>
                {block.rows.map((row, i) => (
                  <PrestationRows
                    key={row.id}
                    row={row}
                    ref_={compareRow(row.id)}
                    isNew={!!compareTable && !compareRow(row.id)}
                    compareLabel={compareLabel}
                    roles={roles}
                    threshold={threshold}
                    editable={editable}
                    versionId={version.id}
                    open={open.has(row.id)}
                    onToggle={() => toggle(row.id)}
                    first={i === 0}
                    last={i === block.rows.length - 1}
                    phases={settings.phases}
                    planned={planned}
                    unit={unit}
                    wd={wdPhase.get(block.phase.id) ?? 0}
                    spread={(roleId) => allocations.some((a) => a.phase_id === block.phase.id && a.role_id === roleId)}
                    strategyOf={(roleId) => ({
                      chosen: strategies?.get(lineKey(row.id, roleId)) ?? null,
                      role: settings.roles.find((x) => x.role.id === roleId)?.strategy ?? 'uniform',
                    })}
                  />
                ))}
                {block.rows.length === 0 && adding !== block.phase.id && (
                  <tr>
                    <td colSpan={cols} className="muted indent">
                      Aucune prestation{editable ? ' — « + Prestation » pour en ajouter une.' : '.'}
                    </td>
                  </tr>
                )}
                {adding === block.phase.id && (
                  <tr>
                    <td colSpan={cols} className="indent">
                      <form
                        className="form-row"
                        onSubmit={(e) => {
                          e.preventDefault()
                          void addPresta(block.phase.id)
                        }}
                      >
                        <input
                          autoFocus
                          className="field boxed"
                          style={{ width: 320 }}
                          placeholder="Libellé de la prestation"
                          value={newLabel}
                          onChange={(e) => setNewLabel(e.target.value)}
                          onKeyDown={(e) => e.key === 'Escape' && setAdding(null)}
                        />
                        <button type="submit" className="btn small primary" disabled={!newLabel.trim()}>
                          Ajouter
                        </button>
                        <button type="button" className="btn small ghost" onClick={() => setAdding(null)}>
                          Annuler
                        </button>
                      </form>
                    </td>
                  </tr>
                )}
              </Fragment>
            )
          })}
          <tr className="total-row">
            <td>Total projet</td>
            <FigureCells
              f={table.totals}
              ref_={compareTable?.totals}
              roles={roles}
              threshold={threshold}
              unit={unit}
              wd={0}
              fte={unit === 'fte' ? { cur: fteSum(table)!, ref: fteSum(compareTable) } : undefined}
            />
            <td />
          </tr>
        </tbody>
      </table>
    </div>
    </>
  )
}

/** Écart à la version comparée, en petit à côté de la valeur. */
function Delta({ value, ref_, eur }: { value: number; ref_: number | undefined; eur?: boolean }) {
  if (ref_ === undefined) return null
  const d = value - ref_
  if (Math.abs(d) < 0.005) return null
  const txt = `${d > 0 ? '+' : '−'}${eur ? fmtEur(Math.abs(d)) : fmtNum(Math.abs(d))}`
  return <span className="delta">{txt}</span>
}

function rateClass(rate: number | null, threshold: number) {
  if (rate === null) return ''
  if (rate < 0) return 'neg'
  return rate < threshold ? 'low' : 'good'
}

/** Cellules calculées (lecture seule) : budget, rôles, jours, coût, marge. */
function FigureCells({
  f,
  ref_,
  roles,
  threshold,
  unit,
  wd,
  fte,
}: {
  unit: LoadUnit
  /** Jours ouvrés de la période (base des ETP). */
  wd: number
  /** ETP déjà calculés par rôle (total projet : somme des phases), à la place de jours ÷ wd. */
  fte?: { cur: Record<string, number>; ref: Record<string, number> | undefined }
  f: Figures
  ref_: Figures | undefined
  roles: { id: string }[]
  threshold: number
}) {
  return (
    <>
      {roles.map((r) => (
        <td key={r.id} className="num role-col">
          <span
            title={
              unit === 'fte' && f.byRole[r.id]
                ? fte
                  ? `${fmtNum(f.byRole[r.id])} j · somme des ETP des phases`
                  : `${fmtNum(f.byRole[r.id])} j sur ${wd} j ouvrés`
                : undefined
            }
          >
            {f.byRole[r.id] ? fmtNum(fte ? (fte.cur[r.id] ?? 0) : showLoad(f.byRole[r.id], unit, wd)) : <span className="muted">·</span>}
          </span>
          <Delta
            value={fte ? (fte.cur[r.id] ?? 0) : showLoad(f.byRole[r.id] ?? 0, unit, wd)}
            ref_={ref_ ? (fte ? (fte.ref?.[r.id] ?? 0) : showLoad(ref_.byRole[r.id] ?? 0, unit, wd)) : undefined}
          />
        </td>
      ))}
      <MoneyTail
        f={f}
        ref_={ref_}
        threshold={threshold}
        budget={
          <td className="num">
            {fmtEur(f.budget)}
            <Delta value={f.budget} ref_={ref_?.budget} eur />
          </td>
        }
      />
    </>
  )
}

/** Jours, coût équipe, hors équipe, budget (cellule fournie) et marge avec son taux. */
function MoneyTail({ f, ref_, threshold, budget }: { f: Figures; ref_: Figures | undefined; threshold: number; budget: ReactNode }) {
  return (
    <>
      <td className="num">
        {fmtNum(f.days)}
        <Delta value={f.days} ref_={ref_?.days} />
      </td>
      <td className="num" title={f.cjmMissing ? 'Une partie des jours n’a pas de CJM applicable (0 €)' : undefined}>
        {fmtEur(f.teamCost)}
        {f.cjmMissing && <span className="warn-mark"> ⚠</span>}
      </td>
      <td className="num">{f.extraCost ? fmtEur(f.extraCost) : <span className="muted">·</span>}</td>
      {budget}
      <td className="num margin-cell">
        <span className="margin-amount">
          {fmtEur(f.margin)}
          <Delta value={f.margin} ref_={ref_?.margin} eur />
        </span>
        <span className={`rate-pill ${rateClass(f.rate, threshold)}`}>{fmtPct(f.rate)}</span>
      </td>
    </>
  )
}

function PrestationRows({
  row,
  ref_,
  isNew,
  compareLabel,
  roles,
  threshold,
  editable,
  versionId,
  open,
  onToggle,
  first,
  last,
  phases,
  planned,
  spread,
  strategyOf,
  unit,
  wd,
}: {
  unit: LoadUnit
  /** Jours ouvrés de la phase (base des ETP). */
  wd: number
  /** Mode de répartition de la ligne (prestation × rôle) : choisi, sinon celui du rôle. */
  strategyOf: (roleId: string) => { chosen: Strategy | null; role: Strategy }
  planned: Map<string, number>
  /** Le couple phase × rôle a déjà été réparti (ou saisi à la main). */
  spread: (roleId: string) => boolean
  row: PrestationRow
  ref_: PrestationRow | undefined
  isNew: boolean
  compareLabel: string | undefined
  roles: { id: string; code: string }[]
  threshold: number
  editable: boolean
  versionId: string
  open: boolean
  onToggle: () => void
  first: boolean
  last: boolean
  phases: { id: string; name: string }[]
}) {
  const f = row.figures
  const [costLabel, setCostLabel] = useState('')
  const [costCat, setCostCat] = useState('')
  const remove = () => {
    if (confirmAction(`Retirer « ${row.label} » de cette version (budget, charges et coûts) ?`))
      void act(removePrestationFromVersion(versionId, row.id))
  }
  const addCost = async () => {
    if (!costLabel.trim()) return
    if (await act(addExtraCost(versionId, row.id, costLabel, costCat))) {
      setCostLabel('')
      setCostCat('')
    }
  }
  const refCost = (id: string) => ref_?.extraCosts.find((e) => e.id === id)?.amount

  return (
    <>
      <tr className="presta-row">
        <td>
          <div className="presta-label">
            <button type="button" className="disclosure" onClick={onToggle} aria-expanded={open} title="Détails : répartition, phase, coûts hors équipe">
              {open ? '▾' : '▸'}
            </button>
            {editable ? (
              <Field value={row.label} onCommit={(v) => act(updatePrestation(versionId, row.id, { label: v }))} />
            ) : (
              <span>{row.label}</span>
            )}
            {isNew && <span className="chip accent" title={`Absente de la ${compareLabel}`}>nouvelle</span>}
          </div>
        </td>
        {roles.map((r) => {
          const days = f.byRole[r.id] ?? 0
          const fte = unit === 'fte' && wd > 0
          const shown = showLoad(days, unit, wd)
          return (
            <td key={r.id} className="num role-col" title={fte && days ? `${fmtNum(days)} j sur ${wd} j ouvrés` : undefined}>
              {editable ? (
                <Field
                  value={days ? fmtNum(shown) : ''}
                  placeholder="·"
                  onCommit={(v) => {
                    const n = v.trim() ? parseNum(v) : 0
                    return act(setLoadLine(versionId, row.id, r.id, fte ? fteToDays(n, wd) : n))
                  }}
                  validate={fte ? validFte : validDays}
                  ariaLabel={`${r.code} ${row.label}${fte ? ' (ETP)' : ''}`}
                  className="num"
                />
              ) : days ? (
                fmtNum(shown)
              ) : (
                <span className="muted">·</span>
              )}
              <Delta value={shown} ref_={ref_ ? showLoad(ref_.figures.byRole[r.id] ?? 0, unit, wd) : undefined} />
              {spread(r.id) && Math.abs((planned.get(lineKey(row.id, r.id)) ?? 0) - days) > 0.001 && (
                <span
                  className="plan-gap"
                  title={`Planifié au jour : ${fmtNum(planned.get(lineKey(row.id, r.id)) ?? 0)} j ≠ ligne de charge ${fmtNum(days)} j`}
                >
                  ◆ {fmtNum(planned.get(lineKey(row.id, r.id)) ?? 0)}
                </span>
              )}
            </td>
          )
        })}
        <MoneyTail
          f={f}
          ref_={ref_?.figures}
          threshold={threshold}
          budget={
          <td className="num">
            {editable ? (
              <Field
                value={f.budget ? fmtNum(f.budget) : ''}
                placeholder="0"
                onCommit={(v) => act(setPrestationBudget(versionId, row.id, v.trim() ? parseNum(v) : 0))}
                validate={validEur}
                ariaLabel={`Budget ${row.label}`}
                className="num"
              />
            ) : (
              fmtEur(f.budget)
            )}
            <Delta value={f.budget} ref_={ref_?.figures.budget} eur />
          </td>
          }
        />
        <td className="actions">
          {editable && (
            <>
              <IconButton label="Monter" onClick={() => act(movePrestation(versionId, row.id, -1))} disabled={first}>
                ↑
              </IconButton>
              <IconButton label="Descendre" onClick={() => act(movePrestation(versionId, row.id, 1))} disabled={last}>
                ↓
              </IconButton>
              <IconButton label="Retirer de la version" danger onClick={remove}>
                ✕
              </IconButton>
            </>
          )}
        </td>
      </tr>
      {open && (
        <>
          {roles.some((r) => (f.byRole[r.id] ?? 0) > 0) && (
            <tr className="sub-row">
              <td colSpan={roles.length + 7}>
                <div className="form-row indent2 strategy-row">
                  <span className="muted">Répartition :</span>
                  {roles
                    .filter((r) => (f.byRole[r.id] ?? 0) > 0)
                    .map((r) => {
                      const s = strategyOf(r.id)
                      const roleLabel = STRATEGIES.find((x) => x.value === s.role)?.label
                      return (
                        <label key={r.id} className="inline">
                          <strong>{r.code}</strong>
                          {editable ? (
                            <select
                              className={`field boxed${s.chosen ? ' chosen' : ''}`}
                              value={s.chosen ?? ''}
                              aria-label={`Mode de répartition ${r.code} ${row.label}`}
                              onChange={(e) =>
                                act(setLoadLineStrategy(versionId, row.id, r.id, (e.target.value || null) as Strategy | null))
                              }
                            >
                              <option value="">Mode du rôle ({roleLabel})</option>
                              {STRATEGIES.map((x) => (
                                <option key={x.value} value={x.value} title={x.hint}>
                                  {x.label}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span>{STRATEGIES.find((x) => x.value === (s.chosen ?? s.role))?.label}{s.chosen ? '' : ' (mode du rôle)'}</span>
                          )}
                        </label>
                      )
                    })}
                </div>
              </td>
            </tr>
          )}
          {editable && (
            <tr className="sub-row">
              <td colSpan={roles.length + 7}>
                <label className="inline indent2">
                  Phase
                  <select
                    className="field boxed"
                    style={{ width: 220 }}
                    value={row.phase_id}
                    onChange={(e) => act(updatePrestation(versionId, row.id, { phase_id: e.target.value }))}
                  >
                    {phases.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <span className="muted"> — libellé et phase valent pour toutes les versions.</span>
              </td>
            </tr>
          )}
          {row.extraCosts.map((e) => (
            <tr key={e.id} className="sub-row">
              <td colSpan={roles.length + 3}>
                <div className="form-row indent2" style={{ gap: 4 }}>
                  <span className="muted">Hors équipe :</span>
                  {editable ? (
                    <>
                      <Field value={e.label} width={220} onCommit={(v) => act(updateExtraCost(versionId, e.id, { label: v }))} />
                      <Field
                        value={e.category}
                        width={150}
                        placeholder="Catégorie"
                        onCommit={(v) => act(updateExtraCost(versionId, e.id, { category: v }))}
                      />
                    </>
                  ) : (
                    <>
                      <span>{e.label}</span>
                      {e.category && <span className="chip">{e.category}</span>}
                    </>
                  )}
                </div>
              </td>
              <td className="num">
                {editable ? (
                  <Field
                    value={fmtNum(e.amount)}
                    onCommit={(v) => act(updateExtraCost(versionId, e.id, { amount: v.trim() ? parseNum(v) : 0 }))}
                    validate={validEur}
                    className="num"
                    ariaLabel={`Montant ${e.label}`}
                  />
                ) : (
                  fmtEur(e.amount)
                )}
                <Delta value={e.amount} ref_={refCost(e.id)} eur />
              </td>
              <td colSpan={2} />
              <td className="actions">
                {editable && (
                  <IconButton label="Retirer ce coût de la version" danger onClick={() => act(removeExtraCostFromVersion(versionId, e.id))}>
                    ✕
                  </IconButton>
                )}
              </td>
            </tr>
          ))}
          {row.extraCosts.length === 0 && !editable && (
            <tr className="sub-row">
              <td colSpan={roles.length + 7} className="muted">
                <span className="indent2">Aucun coût hors équipe.</span>
              </td>
            </tr>
          )}
          {editable && (
            <tr className="sub-row">
              <td colSpan={roles.length + 7}>
                <form
                  className="form-row indent2"
                  style={{ gap: 4 }}
                  onSubmit={(ev) => {
                    ev.preventDefault()
                    void addCost()
                  }}
                >
                  <input
                    className="field boxed"
                    style={{ width: 220 }}
                    placeholder="Coût hors équipe (ex. licence)"
                    value={costLabel}
                    onChange={(ev) => setCostLabel(ev.target.value)}
                  />
                  <input
                    className="field boxed"
                    style={{ width: 150 }}
                    placeholder="Catégorie"
                    value={costCat}
                    onChange={(ev) => setCostCat(ev.target.value)}
                  />
                  <button type="submit" className="btn ghost small" disabled={!costLabel.trim()}>
                    + Coût hors équipe
                  </button>
                </form>
              </td>
            </tr>
          )}
        </>
      )}
    </>
  )
}

/** États de répartition des couples phase × rôle « à refaire » ou retouchés à la main. */
function AllocationChips({
  phaseId,
  allocations,
  roles,
  table,
}: {
  phaseId: string
  allocations: AllocationState[]
  roles: { id: string; code: string }[]
  table: { totals: Figures }
}) {
  const code = (id: string) => roles.find((r) => r.id === id)?.code ?? '?'
  const mine = allocations.filter((a) => a.phase_id === phaseId)
  const manual = mine.filter((a) => a.status === 'manual').map((a) => code(a.role_id))
  const stale = mine.filter((a) => a.status === 'stale').map((a) => code(a.role_id))
  const todo = Object.keys(table.totals.byRole).filter((r) => !mine.some((a) => a.role_id === r)).map(code)
  return (
    <>
      {manual.length > 0 && <span className="chip accent" title="Retouché à la main dans le Calendrier">✎ {manual.join(', ')}</span>}
      {[...stale, ...todo].length > 0 && (
        <span className="chip warn" title="Répartition à faire ou à refaire dans le Calendrier">↻ {[...stale, ...todo].join(', ')}</span>
      )}
    </>
  )
}
