import { Fragment, useState, type ReactNode } from 'react'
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
  setPrestationBudget,
  setVersionLabel,
  updateExtraCost,
  updatePrestation,
  type AllocationState,
  type PlanVersion,
  type ProjectSettings,
} from '../data'
import { fmtShort, todayIso } from '../domain/dates'
import { holidaySet } from '../domain/holidays'
import { cjmAt } from '../domain/valuation'
import { buildPlanTable, findRow, lineKey, type Figures, type PlanTable, type PrestationRow } from '../domain/planTable'
import { PlanCalendar } from './PlanCalendar'
import { act, confirmAction, fmtEur, parseNum } from '../ui/actions'
import { Field, IconButton } from '../ui/components'
import { useQuery } from '../ui/hooks'

const fmtNum = (n: number) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(n)
const fmtPct = (r: number | null) => (r === null ? '—' : `${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 }).format(r * 100)} %`)

const validDays = (v: string) => {
  if (v.trim() === '') return null
  const n = parseNum(v)
  return Number.isFinite(n) && n >= 0 && n * 4 === Math.trunc(n * 4) ? null : 'Jours au pas de 0,25 j.'
}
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
      onSelect({ ...versions[0], id, status: 'draft' })
    }
  }
  const save = async () => {
    if (!draft) return
    const lbl = label || draft.label
    if (!confirmAction(`Enregistrer la V${draft.number}${lbl ? ` « ${lbl} »` : ''} ? Elle deviendra la version de référence et ne sera plus modifiable.`))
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
            <span className="chip">🔒 Enregistrée le {selected.saved_at ? fmtShort(selected.saved_at.slice(0, 10)) : '?'}</span>
            {selected.label && <span>{selected.label}</span>}
            <span className="muted">· lecture seule</span>
          </>
        ) : (
          <span className="chip accent">Brouillon : sans effet sur le staffing ni les synthèses tant qu'il n'est pas enregistré</span>
        )}
        {compare && <span className="muted">· écarts affichés par rapport à la V{compare.number}</span>}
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
}: {
  planned: Map<string, number>
  allocations: AllocationState[]
  settings: ProjectSettings
  version: PlanVersion
  table: PlanTable
  compareTable: PlanTable | undefined
  compareLabel: string | undefined
}) {
  const editable = version.status === 'draft'
  const roles = settings.roles.map((r) => r.role)
  const threshold = settings.project.margin_threshold
  const [open, setOpen] = useState<Set<string>>(new Set())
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
                  <FigureCells f={block.totals} ref_={ref} roles={roles} threshold={threshold} />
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
                    spread={(roleId) => allocations.some((a) => a.phase_id === block.phase.id && a.role_id === roleId)}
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
            <FigureCells f={table.totals} ref_={compareTable?.totals} roles={roles} threshold={threshold} />
            <td />
          </tr>
        </tbody>
      </table>
    </div>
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
}: {
  f: Figures
  ref_: Figures | undefined
  roles: { id: string }[]
  threshold: number
}) {
  return (
    <>
      {roles.map((r) => (
        <td key={r.id} className="num role-col">
          {f.byRole[r.id] ? fmtNum(f.byRole[r.id]) : <span className="muted">·</span>}
          <Delta value={f.byRole[r.id] ?? 0} ref_={ref_ ? (ref_.byRole[r.id] ?? 0) : undefined} />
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
}: {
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
            <button type="button" className="disclosure" onClick={onToggle} aria-expanded={open} title="Coûts hors équipe">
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
          return (
            <td key={r.id} className="num role-col">
              {editable ? (
                <Field
                  value={days ? fmtNum(days) : ''}
                  placeholder="·"
                  onCommit={(v) => act(setLoadLine(versionId, row.id, r.id, v.trim() ? parseNum(v) : 0))}
                  validate={validDays}
                  ariaLabel={`${r.code} ${row.label}`}
                  className="num"
                />
              ) : days ? (
                fmtNum(days)
              ) : (
                <span className="muted">·</span>
              )}
              <Delta value={days} ref_={ref_ ? (ref_.figures.byRole[r.id] ?? 0) : undefined} />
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
