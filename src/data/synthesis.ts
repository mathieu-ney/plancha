/**
 * Synthèses (SPEC §4.3–4.5, vues Projet et Alertes) : rassemble les données
 * du projet et en tire les indicateurs, toujours sur la version de référence.
 */
import { todayIso, type IsoDate } from '../domain/dates'
import { holidaySet } from '../domain/holidays'
import { buildPlanTable, type Figures } from '../domain/planTable'
import { buildAlerts, buildProjectSynthesis, type Alert, type ProjectSynthesis } from '../domain/synthesis'
import { getVersionContent, listPrestations, listVersions, type PlanVersion } from './plan'
import { getProjectSettings } from './projects'
import { listHolidayOverrides } from './referential'
import { select } from './sql'
import { getStaffing } from './staffing'

export type VersionFigures = { version: PlanVersion; totals: Figures }

export type SynthesisData = {
  reference: PlanVersion | null
  project: ProjectSynthesis | null
  alerts: Alert[]
  versions: VersionFigures[]
  labels: {
    prestations: Record<string, string>
    phaseOfPrestation: Record<string, string>
    roles: Record<string, string>
    people: Record<string, string>
    generics: Record<string, string>
  }
  phases: { id: string; name: string; start_date: IsoDate; end_date: IsoDate }[]
}

export async function getSynthesis(projectId: string): Promise<SynthesisData> {
  const today = todayIso()
  const [maybeSettings, prestations, overrides, versions, staffing] = await Promise.all([
    getProjectSettings(projectId),
    listPrestations(projectId),
    listHolidayOverrides(),
    listVersions(projectId),
    getStaffing(projectId),
  ])
  if (!maybeSettings) throw new Error('Projet introuvable.')
  const settings = maybeSettings
  const { project } = settings
  const holidays = holidaySet(project.start_date, project.end_date, overrides)
  const planInput = {
    phases: settings.phases,
    prestations,
    roles: settings.roles.map((r) => ({ id: r.role.id, code: r.role.code, cjm: r.cjm })),
    holidays,
  }

  // Versions du plan : enregistrées et brouillon, valorisées comme dans le Plan de charge.
  const contents = await Promise.all(versions.map((v) => getVersionContent(v.id)))
  const figures: VersionFigures[] = versions.map((v, i) => ({ version: v, totals: buildPlanTable(planInput, contents[i]).totals }))

  const labels: SynthesisData['labels'] = {
    prestations: Object.fromEntries(prestations.map((p) => [p.id, p.label])),
    phaseOfPrestation: Object.fromEntries(prestations.map((p) => [p.id, settings.phases.find((ph) => ph.id === p.phase_id)?.name ?? ''])),
    roles: Object.fromEntries(settings.roles.map((r) => [r.role.id, r.role.code])),
    people: Object.fromEntries(settings.members.map((m) => [m.person.id, `${m.person.first_name} ${m.person.last_name}`])),
    generics: Object.fromEntries(staffing.resources.map((g) => [g.id, g.label])),
  }
  const reference = staffing.reference
  if (!reference) return { reference, project: null, alerts: [], versions: figures, labels, phases: settings.phases }

  const refIndex = versions.findIndex((v) => v.id === reference.id)
  const ref = contents[refIndex]
  const [actual, weeks, extraActual, elsewhere] = await Promise.all([
    select<{ prestation_id: string; person_id: string; date: IsoDate; days: number }>(
      `select prestation_id, person_id, date::text as date, days::float8 as days from actual_load where project_id = $1`,
      [projectId],
    ),
    select<{ person_id: string; week_start: IsoDate; validated: boolean }>(
      `select person_id, week_start::text as week_start, validated_at is not null as validated from actual_week where project_id = $1`,
      [projectId],
    ),
    select<{ extra_cost_id: string; date: IsoDate; amount: number }>(
      `select a.extra_cost_id, a.date::text as date, a.amount::float8 as amount
       from extra_cost_actual a join extra_cost e on e.id = a.extra_cost_id
       join prestation p on p.id = e.prestation_id where p.project_id = $1`,
      [projectId],
    ),
    select<{ person_id: string; date: IsoDate; project: string; days: number }>(
      `select s.person_id, s.date::text as date, p.name as project, sum(s.days)::float8 as days
       from staffed_load s join project p on p.id = s.project_id
       join member m on m.person_id = s.person_id and m.project_id = $1
       where s.project_id <> $1 and s.date >= $2
       group by s.person_id, s.date, p.name`,
      [projectId, today],
    ),
  ])

  const input = {
    today,
    threshold: project.margin_threshold,
    phases: settings.phases,
    prestations,
    roles: settings.roles.map((r) => ({ id: r.role.id, code: r.role.code, label: r.role.label, cjm: r.cjm })),
    holidays,
    ref,
    planMargin: { value: figures[refIndex].totals.margin, rate: figures[refIndex].totals.rate },
    resources: staffing.resources,
    planned: staffing.planned,
    staffed: staffing.staffed,
    actual,
    validated: new Set(weeks.filter((w) => w.validated).map((w) => `${w.person_id}|${w.week_start}`)),
    entered: new Set(weeks.filter((w) => !w.validated).map((w) => `${w.person_id}|${w.week_start}`)),
    memberRole: new Map(settings.members.map((m) => [m.person.id, m.role_id])),
    memberName: new Map(Object.entries(labels.people)),
    extraActual,
    timeOff: new Map(staffing.timeOff.map((t) => [`${t.person_id}|${t.date}`, t.days])),
    elsewhere,
  }
  return {
    reference,
    project: buildProjectSynthesis(input),
    alerts: buildAlerts(input, project.name),
    versions: figures,
    labels,
    phases: settings.phases,
  }
}
