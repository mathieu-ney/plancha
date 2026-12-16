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
  deletePrestation,
  stopPrestation,
  getPrestationUsage,
  canDeletePrestation,
  type PrestationUsage,
  saveVersion,
  setLoadLine,
  setPrestationBudget,
  updateExtraCost,
  savePrestation,
  type PrestationEdits,
  type AllocationState,
  type PlanVersion,
  type ProjectSettings,
} from '../data'
import { fmtShort, todayIso } from '../domain/dates'
import { fmtNum, fmtPct } from '../domain/format'
import { holidaySet, workingDays } from '../domain/holidays'
import { daysToFte, fteToDays } from '../domain/fte'
import { cjmAt } from '../domain/valuation'
import { buildPlanTable, findRow, lineKey, type Figures, type PlanTable, type PrestationRow } from '../domain/planTable'
import { isEditable } from '../domain/versionLock'
import { PlanCalendar } from './PlanCalendar'
import { act, confirmAction, fmtEur, parseNum } from '../ui/actions'
import { Field, Hint, IconButton } from '../ui/components'
import { useQuery } from '../ui/hooks'
import { Modal } from '../ui/modal'

/** Rien sur la prestation dans la version : ni budget, ni charge, ni coût hors équipe. */
const isEmpty = (row: PrestationRow | undefined) =>
  !row || (row.figures.budget === 0 && row.figures.days === 0 && row.extraCosts.every((e) => e.amount === 0))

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

  // Calculés une fois par chargement (et non à chaque rendu) : fériés, tableaux de la version et de la comparée.
  const startDate = settings?.project.start_date
  const endDate = settings?.project.end_date
  const holidays = useMemo(
    () => (startDate && endDate && overrides ? holidaySet(startDate, endDate, overrides) : undefined),
    [startDate, endDate, overrides],
  )
  const input = useMemo(
    () =>
      settings && prestations && holidays
        ? {
            phases: settings.phases,
            prestations,
            roles: settings.roles.map((r) => ({ id: r.role.id, code: r.role.code, cjm: r.cjm })),
            holidays,
          }
        : undefined,
    [settings, prestations, holidays],
  )
  const table = useMemo(() => (input && content ? buildPlanTable(input, content) : undefined), [input, content])
  const compareTable = useMemo(
    () => (input && compareContent ? buildPlanTable(input, compareContent) : undefined),
    [input, compareContent],
  )

  // Jours planifiés par prestation × rôle, et état de répartition par phase × rôle (pour le Tableau).
  const planned = useMemo(() => {
    const m = new Map<string, number>()
    if (cal) {
      const roleOf = new Map(cal.resources.map((r) => [r.id, r.role_id]))
      for (const l of cal.loads) {
        const k = lineKey(l.prestation_id, roleOf.get(l.generic_resource_id) ?? '')
        m.set(k, (m.get(k) ?? 0) + l.days)
      }
    }
    return m
  }, [cal])

  if (!settings || !versions || !prestations || !overrides || !holidays) return <div className="muted">Chargement…</div>

  const select = (v: PlanVersion) => setPicked({ project: projectId, id: v.id })

  // Ligne 2, commune aux deux vues : vue, puis (dans chaque vue) regroupement et saisie ; écarts au bout.
  const viewToggle = (
    <div className="seg" role="tablist" aria-label="Vue">
      <button type="button" className={view === 'table' ? 'active' : ''} onClick={() => setView('table')}>
        Tableau
      </button>
      <button type="button" className={view === 'calendar' ? 'active' : ''} onClick={() => setView('calendar')}>
        Calendrier
      </button>
    </div>
  )
  const diffChip = compare && (
    <span className="chip" title={`Les écarts affichés se comparent à la V${compare.number}`}>
      Écarts vs V{compare.number}
    </span>
  )

  return (
    <div className="stack">
      <VersionBar versions={versions} selected={selected} projectId={projectId} onSelect={select} />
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
          toolbarLead={viewToggle}
          toolbarTrail={diffChip}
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
          holidays={holidays}
          toolbarLead={viewToggle}
          toolbarTrail={diffChip}
        />
      )}
    </div>
  )
}

// ───────────── Barre des versions ─────────────

function VersionBar({
  versions,
  selected,
  projectId,
  onSelect,
}: {
  versions: PlanVersion[]
  selected: PlanVersion | undefined
  projectId: string
  onSelect: (v: PlanVersion) => void
}) {
  const draft = versions.find((v) => v.status === 'draft')
  const hasSaved = versions.some((v) => v.status === 'saved')
  const [saving, setSaving] = useState(false)

  const create = async () => {
    const p = createDraftVersion(projectId)
    if (await act(p, 'Brouillon créé à partir de la dernière version enregistrée.')) {
      const id = await p
      onSelect({ ...versions[0], id, status: 'draft', edit_state: 'draft' })
    }
  }
  const save = async (lbl: string) => {
    if (!draft) return
    if (await act(saveVersion(draft.id, lbl.trim()), `V${draft.number} enregistrée : c'est la nouvelle référence.`)) setSaving(false)
  }
  const discard = async () => {
    if (
      draft &&
      (await confirmAction(`Abandonner le brouillon V${draft.number} ? Ses modifications seront perdues.`, {
        title: 'Abandonner le brouillon',
        confirmLabel: 'Abandonner',
        danger: true,
      }))
    )
      void act(discardDraft(draft.id), 'Brouillon abandonné.')
  }

  const info = (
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
          <span className="muted">
            {selected.label ? `${selected.label} · ` : ''}
            {selected.saved_at ? fmtShort(selected.saved_at.slice(0, 10)) : ''}
          </span>
        </>
      ) : (
        <>
          <span className="muted">Non enregistré</span>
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
    </div>
  )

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
            {v.status === 'draft' ? (
              <span className="version-tag">brouillon</span>
            ) : v === versions.filter((x) => x.status === 'saved').pop() ? (
              <span className="version-tag">réf.</span>
            ) : null}
          </button>
        ))}
      </div>
      {info}
      <div className="actions">
        {!draft && (
          <button type="button" className="btn primary" onClick={create}>
            Nouvelle version
          </button>
        )}
        {draft && selected?.id === draft.id && (
          <>
            {hasSaved && (
              <button type="button" className="btn ghost" onClick={discard}>
                Abandonner
              </button>
            )}
            <button type="button" className="btn primary" onClick={() => setSaving(true)}>
              Enregistrer la version
            </button>
            {saving && (
              <SaveVersionModal
                number={draft.number}
                initial={draft.label}
                onCancel={() => setSaving(false)}
                onSubmit={save}
              />
            )}
          </>
        )}
        {draft && selected?.id !== draft.id && (
          <button type="button" className="btn" onClick={() => onSelect(draft)}>
            Aller au brouillon V{draft.number}
          </button>
        )}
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
  holidays,
  toolbarLead,
  toolbarTrail,
}: {
  /** Début et fin de la ligne d'outils (vue, écarts), posés par l'écran. */
  toolbarLead?: ReactNode
  toolbarTrail?: ReactNode
  holidays: Set<string>
  planned: Map<string, number>
  allocations: AllocationState[]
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
      {toolbarLead}
      <div className="seg" role="tablist" aria-label="Unité de saisie de la charge par rôle">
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
      {toolbarTrail && <span className="toolbar-end">{toolbarTrail}</span>}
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
                  <td className="actions" />
                </tr>
                {block.rows.map((row, i) => (
                  <PrestationRows
                    key={row.id}
                    row={row}
                    ref_={compareRow(row.id)}
                    isNew={!!compareTable && isEmpty(compareRow(row.id)) && !isEmpty(row)}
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
                  />
                ))}
                {block.rows.length === 0 && !editable && (
                  <tr>
                    <td colSpan={cols} className="muted indent">
                      Aucune prestation.
                    </td>
                  </tr>
                )}
                {editable && adding !== block.phase.id && (
                  <tr className="add-presta-row">
                    <td colSpan={cols} className="indent">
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
  unit,
  wd,
}: {
  unit: LoadUnit
  /** Jours ouvrés de la phase (base des ETP). */
  wd: number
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
  /** Coût hors équipe en cours de saisie (null : bouton d'ajout seul). */
  const [draft, setDraft] = useState<{ label: string; amount: string } | null>(null)
  const draftError = draft ? validEur(draft.amount) : null
  const draftOk = !!draft && draft.label.trim() !== '' && !draftError
  const [editing, setEditing] = useState(false)
  // Confirmés dans la modale elle-même (pas de confirm() du navigateur).
  const remove = async () => {
    if (await act(deletePrestation(versionId, row.id), `« ${row.label} » supprimée.`)) setEditing(false)
  }
  const stop = async () => {
    if (await act(stopPrestation(versionId, row.id), `« ${row.label} » arrêtée dans cette version.`)) setEditing(false)
  }
  const addCost = async () => {
    if (!draft || !draftOk) return
    const amount = draft.amount.trim() ? parseNum(draft.amount) : 0
    if (await act(addExtraCost(versionId, row.id, draft.label, amount))) setDraft(null)
  }
  const refCost = (id: string) => ref_?.extraCosts.find((e) => e.id === id)?.amount

  return (
    <>
      {editing && (
        <PrestationModal
          row={row}
          roles={roles}
          phases={phases}
          onCancel={() => setEditing(false)}
          onDelete={() => void remove()}
          onStop={() => void stop()}
          onSubmit={async (edits) => {
            if (await act(savePrestation(versionId, row.id, edits))) setEditing(false)
          }}
        />
      )}
      <tr
        className={`presta-row${isEmpty(row) ? ' stopped' : ''}${
          roles.some((r) => spread(r.id) && Math.abs((planned.get(lineKey(row.id, r.id)) ?? 0) - (row.figures.byRole[r.id] ?? 0)) > 0.001)
            ? ' has-gap'
            : ''
        }`} title={isEmpty(row) ? 'Rien sur cette prestation dans cette version' : undefined}>
        <td>
          <div className="presta-label">
            <button type="button" className="disclosure" onClick={onToggle} aria-expanded={open} title="Coûts hors équipe">
              {open ? '▾' : '▸'}
            </button>
            <span className="presta-name">{row.label}</span>
            {isNew && <span className="chip accent" title={`Rien sur cette prestation dans la ${compareLabel}`}>nouvelle</span>}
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
              <IconButton label="Modifier la prestation" onClick={() => setEditing(true)}>
                ✎
              </IconButton>
              <IconButton label="Monter" onClick={() => act(movePrestation(versionId, row.id, -1))} disabled={first}>
                ↑
              </IconButton>
              <IconButton label="Descendre" onClick={() => act(movePrestation(versionId, row.id, 1))} disabled={last}>
                ↓
              </IconButton>
            </>
          )}
        </td>
      </tr>
      {open && (
        <>
          {row.extraCosts.map((e) => (
            <tr key={e.id} className="sub-row">
              <td colSpan={roles.length + 3}>
                <div className="form-row indent2" style={{ gap: 4 }}>
                  <span className="muted">Hors équipe :</span>
                  {editable ? (
                    <Field value={e.label} width={260} onCommit={(v) => act(updateExtraCost(versionId, e.id, { label: v }))} />
                  ) : (
                    <span>{e.label}</span>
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
          {editable && !draft && (
            <tr className="sub-row">
              <td colSpan={roles.length + 7}>
                <button type="button" className="btn ghost small indent2" onClick={() => setDraft({ label: '', amount: '' })}>
                  + Coût hors équipe
                </button>
              </td>
            </tr>
          )}
          {editable && draft && (
            <tr
              className="sub-row"
              onKeyDown={(ev) => {
                if (ev.key === 'Enter') {
                  ev.preventDefault()
                  void addCost()
                } else if (ev.key === 'Escape') setDraft(null)
              }}
            >
              <td colSpan={roles.length + 3}>
                <div className="form-row indent2" style={{ gap: 4 }}>
                  <span className="muted">Hors équipe :</span>
                  <input
                    className="field boxed"
                    style={{ width: 260 }}
                    placeholder="Libellé (ex. licence)"
                    aria-label="Libellé du coût hors équipe"
                    autoFocus
                    value={draft.label}
                    onChange={(ev) => setDraft({ ...draft, label: ev.target.value })}
                  />
                </div>
              </td>
              <td className="num">
                <input
                  className={`field boxed num${draftError ? ' invalid' : ''}`}
                  placeholder="Montant (€)"
                  aria-label="Montant du coût hors équipe"
                  title={draftError ?? undefined}
                  value={draft.amount}
                  onChange={(ev) => setDraft({ ...draft, amount: ev.target.value })}
                />
              </td>
              <td colSpan={2} />
              <td className="actions">
                <button type="button" className="btn primary small" disabled={!draftOk} onClick={() => void addCost()}>
                  Ajouter
                </button>
                <IconButton label="Annuler" onClick={() => setDraft(null)}>
                  ✕
                </IconButton>
              </td>
            </tr>
          )}
        </>
      )}
    </>
  )
}

type CostDraft = { key: string; id?: string; label: string; amount: string }

/** Texte de confirmation d'une suppression : ce que la version affichée perd. */
function deleteLines(row: PrestationRow): string[] {
  const f = row.figures
  const parts = [
    f.days ? `${fmtNum(f.days)} j de charge` : '',
    f.budget ? `${fmtEur(f.budget)} de budget` : '',
    row.extraCosts.length ? `${row.extraCosts.length} coût${row.extraCosts.length > 1 ? 's' : ''} hors équipe` : '',
  ].filter(Boolean)
  return [
    `Supprimer « ${row.label} » du projet ?`,
    parts.length ? `Cette version perd : ${parts.join(', ')}.` : '',
    'Cette action est définitive.',
  ].filter(Boolean)
}

/** Texte de confirmation d'un arrêt : ce qui passe à 0, le budget engagé, ce qui reste en place. */
function stopLines(row: PrestationRow, u: PrestationUsage): string[] {
  const lastBudget = [...u.saved].reverse().find((s) => s.budget)
  const kept = [u.staffedDays ? `${fmtNum(u.staffedDays)} j staffés` : '', u.actualDays ? `${fmtNum(u.actualDays)} j réalisés` : ''].filter(Boolean)
  return [
    `Arrêter « ${row.label} » ? Dans cette version : charge à 0 (charge planifiée effacée), coûts hors équipe retirés, budget à 0 €.`,
    lastBudget ? `Le budget de ${fmtEur(lastBudget.budget)} (V${lastBudget.number}) passera à 0 € dans cette version.` : '',
    kept.length ? `${kept.join(' et ')} restent en place.` : '',
  ].filter(Boolean)
}

/** Pourquoi une prestation ne peut pas être supprimée : ce qui a été engagé dessus. */
function usageRules(u: PrestationUsage): string[] {
  const out = u.saved.map((s) =>
    [
      `V${s.number} :`,
      [s.budget ? `budget ${fmtEur(s.budget)}` : '', s.days ? `${fmtNum(s.days)} j` : '', s.costs ? `coûts ${fmtEur(s.costs)}` : '']
        .filter(Boolean)
        .join(', '),
    ].join(' '),
  )
  if (u.staffedDays) out.push(`${fmtNum(u.staffedDays)} j staffés`)
  if (u.actualDays) out.push(`${fmtNum(u.actualDays)} j réalisés`)
  if (u.actualCosts) out.push(`${fmtEur(u.actualCosts)} de coûts réalisés`)
  out.push('« Arrêter la prestation » passe sa charge, son budget et ses coûts à 0 dans la version modifiée ; elle reste dans le projet.')
  return out
}

const versionsRule ='Libellé et phase valent pour toutes les versions du plan ; charge, budget et coûts, pour cette version seulement.'

/**
 * Modale d'édition d'une prestation : libellé et phase (communs à toutes les versions),
 * charge par rôle, budget et coûts hors équipe (propres à la version). Tout est enregistré d'un coup.
 */
function PrestationModal({
  row,
  roles,
  phases,
  onCancel,
  onDelete,
  onStop,
  onSubmit,
}: {
  row: PrestationRow
  roles: { id: string; code: string }[]
  phases: { id: string; name: string }[]
  onCancel: () => void
  /** Supprime la prestation du projet (confirmé dans la modale) : seulement si rien n'a été engagé dessus. */
  onDelete: () => void
  /** Arrête la prestation dans la version modifiée (confirmé dans la modale). */
  onStop: () => void
  onSubmit: (edits: PrestationEdits) => void
}) {
  const { data: usage } = useQuery(() => getPrestationUsage(row.id), [row.id])
  // Étape de confirmation affichée dans le pied de la modale.
  const [confirming, setConfirming] = useState<'delete' | 'stop' | null>(null)
  const f = row.figures
  const num = (n: number) => (n ? fmtNum(n) : '')
  const toNum = (v: string) => (v.trim() ? parseNum(v) : 0)
  const [label, setLabel] = useState(row.label)
  const [phaseId, setPhaseId] = useState(row.phase_id)
  const [budget, setBudget] = useState(num(f.budget))
  const [loads, setLoads] = useState<Record<string, string>>(() =>
    Object.fromEntries(roles.map((r) => [r.id, num(f.byRole[r.id] ?? 0)])),
  )
  const [costs, setCosts] = useState<CostDraft[]>(() =>
    row.extraCosts.map((e) => ({ key: e.id, id: e.id, label: e.label, amount: num(e.amount) })),
  )
  const setCost = (key: string, patch: Partial<CostDraft>) => setCosts((cs) => cs.map((c) => (c.key === key ? { ...c, ...patch } : c)))

  const errors = {
    label: label.trim() ? null : 'Libellé obligatoire.',
    budget: validEur(budget),
    loads: Object.fromEntries(roles.map((r) => [r.id, validDays(loads[r.id] ?? '')])),
    costs: Object.fromEntries(costs.map((c) => [c.key, c.label.trim() ? validEur(c.amount) : 'Libellé obligatoire.'])),
  }
  const valid =
    !errors.label && !errors.budget && Object.values(errors.loads).every((e) => !e) && Object.values(errors.costs).every((e) => !e)

  // Seules les valeurs changées sont envoyées (une charge modifiée rend la répartition « à refaire »).
  const edits = (): PrestationEdits => {
    const out: PrestationEdits = {}
    if (label.trim() !== row.label) out.label = label
    if (phaseId !== row.phase_id) out.phase_id = phaseId
    if (Math.abs(toNum(budget) - f.budget) > 0.001) out.budget = toNum(budget)
    const changedLoads = roles.filter((r) => Math.abs(toNum(loads[r.id] ?? '') - (f.byRole[r.id] ?? 0)) > 0.001)
    if (changedLoads.length) out.loads = Object.fromEntries(changedLoads.map((r) => [r.id, toNum(loads[r.id] ?? '')]))
    const added = costs.filter((c) => !c.id).map((c) => ({ label: c.label, amount: toNum(c.amount) }))
    const updated = costs.flatMap((c) => {
      const before = row.extraCosts.find((e) => e.id === c.id)
      if (!before) return []
      const u: { id: string; label?: string; amount?: number } = { id: before.id }
      if (c.label.trim() !== before.label) u.label = c.label
      if (Math.abs(toNum(c.amount) - before.amount) > 0.001) u.amount = toNum(c.amount)
      return u.label !== undefined || u.amount !== undefined ? [u] : []
    })
    const removed = row.extraCosts.filter((e) => !costs.some((c) => c.id === e.id)).map((e) => e.id)
    if (added.length || updated.length || removed.length) out.costs = { added, updated, removed }
    return out
  }
  const changed = Object.keys(edits()).length > 0

  return (
    <Modal
      title="Modifier la prestation"
      onClose={onCancel}
      width={560}
      footer={
        confirming && usage ? (
          <div className="modal-confirm" role="alertdialog" aria-label={confirming === 'delete' ? 'Confirmer la suppression' : "Confirmer l'arrêt"}>
            <div className="modal-confirm-text">
              {(confirming === 'delete' ? deleteLines(row) : stopLines(row, usage)).map((l, i) => (
                <p key={i}>{l}</p>
              ))}
            </div>
            <div className="modal-confirm-actions">
              <button type="button" className="btn ghost" onClick={() => setConfirming(null)}>
                Annuler
              </button>
              <button type="button" className="btn danger" autoFocus onClick={confirming === 'delete' ? onDelete : onStop}>
                {confirming === 'delete' ? 'Supprimer définitivement' : 'Arrêter la prestation'}
              </button>
            </div>
          </div>
        ) : (
        <>
          <span className="modal-foot-start">
            {!usage ? null : canDeletePrestation(usage) ? (
              <button type="button" className="btn ghost danger" onClick={() => setConfirming('delete')}>
                Supprimer
              </button>
            ) : isEmpty(row) ? (
              <span className="muted small">Prestation arrêtée</span>
            ) : (
              <button type="button" className="btn ghost danger" onClick={() => setConfirming('stop')}>
                Arrêter la prestation
              </button>
            )}
            {usage && !canDeletePrestation(usage) && <Hint up title="Suppression impossible" rules={usageRules(usage)} />}
          </span>
          <button type="button" className="btn ghost" onClick={onCancel}>
            Annuler
          </button>
          <button type="submit" form="presta-form" className="btn primary" disabled={!valid || !changed}>
            Enregistrer
          </button>
        </>
        )
      }
    >
      <form
        id="presta-form"
        className="modal-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (valid && changed) onSubmit(edits())
        }}
      >
        <div className="modal-row">
          <div className="modal-field">
            <span className="modal-field-title">
              Libellé <Hint rules={[versionsRule]} />
            </span>
            <input
              className={`field boxed${errors.label ? ' invalid' : ''}`}
              aria-label="Libellé"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </div>
          <div className="modal-field">
            <span className="modal-field-title">
              Phase <Hint rules={[versionsRule]} />
            </span>
            <select className="field boxed" aria-label="Phase" value={phaseId} onChange={(e) => setPhaseId(e.target.value)}>
              {phases.map((ph) => (
                <option key={ph.id} value={ph.id}>
                  {ph.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        {phaseId !== row.phase_id && <p className="muted small">Changer de phase oblige à refaire la répartition dans le Calendrier.</p>}

        <fieldset className="modal-section">
          <legend>Charge (jours)</legend>
          <div className="modal-roles">
            {roles.map((r) => (
              <label key={r.id}>
                {r.code}
                <input
                  className={`field boxed num${errors.loads[r.id] ? ' invalid' : ''}`}
                  placeholder="0"
                  title={errors.loads[r.id] ?? undefined}
                  value={loads[r.id] ?? ''}
                  onChange={(e) => setLoads({ ...loads, [r.id]: e.target.value })}
                />
              </label>
            ))}
          </div>
        </fieldset>

        <label style={{ maxWidth: 200 }}>
          Budget (€)
          <input
            className={`field boxed num${errors.budget ? ' invalid' : ''}`}
            placeholder="0"
            title={errors.budget ?? undefined}
            value={budget}
            onChange={(e) => setBudget(e.target.value)}
          />
        </label>

        <fieldset className="modal-section">
          <legend>Coûts hors équipe</legend>
          {costs.length === 0 && <p className="muted small">Aucun coût hors équipe.</p>}
          {costs.map((c) => (
            <div key={c.key} className="modal-cost">
              <input
                className={`field boxed${c.label.trim() ? '' : ' invalid'}`}
                placeholder="Libellé (ex. licence)"
                aria-label="Libellé du coût"
                value={c.label}
                onChange={(e) => setCost(c.key, { label: e.target.value })}
              />
              <input
                className={`field boxed num${c.label.trim() && errors.costs[c.key] ? ' invalid' : ''}`}
                placeholder="Montant (€)"
                aria-label={`Montant ${c.label}`}
                value={c.amount}
                onChange={(e) => setCost(c.key, { amount: e.target.value })}
              />
              <IconButton label="Retirer ce coût" danger onClick={() => setCosts((cs) => cs.filter((x) => x.key !== c.key))}>
                ✕
              </IconButton>
            </div>
          ))}
          <button
            type="button"
            className="btn ghost small"
            style={{ justifySelf: 'start' }}
            onClick={() => setCosts((cs) => [...cs, { key: `new-${Date.now()}`, label: '', amount: '' }])}
          >
            + Coût hors équipe
          </button>
        </fieldset>
      </form>
    </Modal>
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

/** Confirmation de « Enregistrer la version », avec son libellé. */
function SaveVersionModal({
  number,
  initial,
  onCancel,
  onSubmit,
}: {
  number: number
  initial: string
  onCancel: () => void
  onSubmit: (label: string) => void
}) {
  const [label, setLabel] = useState(initial)
  return (
    <Modal
      title={`Enregistrer la V${number}`}
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onCancel}>
            Annuler
          </button>
          <button type="submit" form="save-version-form" className="btn primary">
            Enregistrer
          </button>
        </>
      }
    >
      <form
        id="save-version-form"
        className="modal-form"
        onSubmit={(e) => {
          e.preventDefault()
          onSubmit(label)
        }}
      >
        <label>
          Libellé
          <input
            className="field boxed"
            placeholder="Ex. Après COPIL du 25/06"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </label>
        <p className="muted small">
          Elle deviendra la version de référence ; elle restera modifiable tant qu'aucun staffing ni réalisé n'est saisi.
        </p>
      </form>
    </Modal>
  )
}
