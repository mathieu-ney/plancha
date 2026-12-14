/** Projets et paramétrage d'un projet (SPEC §3.2). Enregistrement automatique. */
import { addDays, addWeeks, diffDays, type IsoDate } from '../domain/dates'
import { generateSprints } from '../domain/planning'
import { select, selectOne, write, writeTx } from './sql'
import { editableVersionSql } from './versionLock'
import type {
  Cjm,
  KeyDate,
  Member,
  Phase,
  Project,
  ProjectRole,
  ProjectSettings,
  ProjectSummary,
  Role,
  Sprint,
  Strategy,
} from './types'

const PROJECT_COLS = `id, name, start_date::text as start_date, end_date::text as end_date,
  margin_threshold::float8 as margin_threshold, leave_rate::float8 as leave_rate,
  actual_checked_until::text as actual_checked_until`

// ───────────── Projets ─────────────

export function listProjects(): Promise<ProjectSummary[]> {
  return select<ProjectSummary>(
    `select ${PROJECT_COLS},
       (select count(*)::int from phase ph where ph.project_id = p.id) as phase_count,
       (select count(*)::int from member m where m.project_id = p.id) as member_count
     from project p order by start_date desc, name`,
  )
}

export function getProject(id: string): Promise<Project | undefined> {
  return selectOne<Project>(`select ${PROJECT_COLS} from project where id = $1`, [id])
}

/** Crée un projet avec une phase unique couvrant sa période et un plan V1 en brouillon. */
export function createProject(name: string, start_date: IsoDate, end_date: IsoDate): Promise<string> {
  return writeTx(async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `insert into project (name, start_date, end_date) values ($1, $2, $3) returning id`,
      [name.trim(), start_date, end_date],
    )
    const id = rows[0].id
    await tx.query(
      `insert into phase (project_id, sort_order, name, start_date, end_date) values ($1, 1, 'Phase 1', $2, $3)`,
      [id, start_date, end_date],
    )
    await tx.query(`insert into plan_version (project_id, number, status) values ($1, 1, 'draft')`, [id])
    return id
  })
}

export function updateProject(
  id: string,
  patch: Partial<Pick<Project, 'name' | 'start_date' | 'end_date' | 'margin_threshold' | 'leave_rate'>>,
): Promise<void> {
  return write(
    `update project set name = coalesce($2, name), start_date = coalesce($3, start_date),
       end_date = coalesce($4, end_date), margin_threshold = coalesce($5, margin_threshold),
       leave_rate = coalesce($6, leave_rate)
     where id = $1`,
    [id, patch.name?.trim() ?? null, patch.start_date ?? null, patch.end_date ?? null, patch.margin_threshold ?? null, patch.leave_rate ?? null],
  )
}

/** Réalisé vérifié jusqu'au (SPEC 1.7) : repère indicatif ; null l'efface. */
export function setActualCheckedUntil(id: string, date: IsoDate | null): Promise<void> {
  return write(`update project set actual_checked_until = $2 where id = $1`, [id, date])
}

export function deleteProject(id: string): Promise<void> {
  return writeTx(async (tx) => {
    // Les prestations référencent les phases sans cascade : on les retire d'abord.
    await tx.query(`delete from prestation where project_id = $1`, [id])
    await tx.query(`delete from project where id = $1`, [id])
  })
}

// ───────────── Lecture du paramétrage complet ─────────────

export async function getProjectSettings(projectId: string): Promise<ProjectSettings | undefined> {
  const project = await getProject(projectId)
  if (!project) return undefined

  const [phases, sprints, keyDates, roleRows, cjmRows, memberRows] = await Promise.all([
    select<Phase>(
      `select id, project_id, sort_order, name, start_date::text as start_date, end_date::text as end_date
       from phase where project_id = $1 order by sort_order, start_date`,
      [projectId],
    ),
    select<Sprint>(
      `select id, project_id, number, start_date::text as start_date, end_date::text as end_date
       from sprint where project_id = $1 order by number`,
      [projectId],
    ),
    select<KeyDate>(
      `select id, project_id, date::text as date, label from key_date where project_id = $1 order by date, label`,
      [projectId],
    ),
    select<Role & { strategy: Strategy }>(
      `select r.id, r.code, r.label, r.sort_order, r.active, pr.strategy
       from project_role pr join role r on r.id = pr.role_id
       where pr.project_id = $1 order by r.sort_order, r.code`,
      [projectId],
    ),
    select<Cjm & { role_id: string }>(
      `select id, role_id, amount::float8 as amount, effective_date::text as effective_date
       from cjm where project_id = $1 order by effective_date`,
      [projectId],
    ),
    select<{
      person_id: string
      first_name: string
      last_name: string
      active: boolean
      role_id: string
      other_projects: string[] | null
    }>(
      `select p.id as person_id, p.first_name, p.last_name, p.active, m.role_id,
         (select array_agg(o.name order by o.name) from member m2 join project o on o.id = m2.project_id
          where m2.person_id = p.id and m2.project_id <> m.project_id) as other_projects
       from member m join person p on p.id = m.person_id
       join role r on r.id = m.role_id
       where m.project_id = $1 order by r.sort_order, p.first_name, p.last_name`,
      [projectId],
    ),
  ])

  const roles: ProjectRole[] = roleRows.map(({ strategy, ...role }) => ({
    role,
    strategy,
    cjm: cjmRows.filter((c) => c.role_id === role.id).map(({ role_id: _r, ...c }) => c),
  }))
  const members: Member[] = memberRows.map((m) => ({
    person: { id: m.person_id, first_name: m.first_name, last_name: m.last_name, active: m.active },
    role_id: m.role_id,
    other_projects: m.other_projects ?? [],
  }))
  return { project, phases, sprints, keyDates, roles, members }
}

// ───────────── Phases ─────────────

/** Marque « à refaire » la répartition des rôles d'une phase dans les versions modifiables. */
const MARK_PHASE_STALE = `update plan_allocation set status = 'stale', updated_at = now()
  where phase_id = $1 and version_id in (select v.id from plan_version v where ${editableVersionSql('v')})`

export function addPhase(projectId: string, name: string, start_date: IsoDate, end_date: IsoDate): Promise<void> {
  return write(
    `insert into phase (project_id, sort_order, name, start_date, end_date)
     values ($1, coalesce((select max(sort_order) from phase where project_id = $1), 0) + 1, $2, $3, $4)`,
    [projectId, name.trim(), start_date, end_date],
  )
}

export function updatePhase(
  id: string,
  patch: Partial<Pick<Phase, 'name' | 'start_date' | 'end_date'>>,
): Promise<void> {
  return writeTx(async (tx) => {
    await tx.query(
      `update phase set name = coalesce($2, name), start_date = coalesce($3, start_date),
         end_date = coalesce($4, end_date) where id = $1`,
      [id, patch.name?.trim() ?? null, patch.start_date ?? null, patch.end_date ?? null],
    )
    if (patch.start_date || patch.end_date) await tx.query(MARK_PHASE_STALE, [id])
  })
}

export function movePhase(projectId: string, id: string, direction: -1 | 1): Promise<void> {
  return writeTx(async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `select id from phase where project_id = $1 order by sort_order, start_date`,
      [projectId],
    )
    const i = rows.findIndex((r) => r.id === id)
    const j = i + direction
    if (i < 0 || j < 0 || j >= rows.length) return
    ;[rows[i], rows[j]] = [rows[j], rows[i]]
    for (let k = 0; k < rows.length; k++) {
      await tx.query(`update phase set sort_order = $2 where id = $1`, [rows[k].id, k + 1])
    }
  })
}

/** Refusée si des prestations sont rattachées à la phase. */
export function deletePhase(id: string): Promise<void> {
  return write(`delete from phase where id = $1`, [id])
}

// ───────────── Sprints ─────────────

/** Remplace tous les sprints par une génération depuis le Sprint 1. */
export function regenerateSprints(projectId: string, sprint1Start: IsoDate, weeks: number, until: IsoDate): Promise<void> {
  const sprints = generateSprints(sprint1Start, weeks, until)
  return writeTx(async (tx) => {
    await tx.query(`delete from sprint where project_id = $1`, [projectId])
    for (const s of sprints) {
      await tx.query(`insert into sprint (project_id, number, start_date, end_date) values ($1, $2, $3, $4)`, [
        projectId,
        s.number,
        s.start_date,
        s.end_date,
      ])
    }
  })
}

export function updateSprint(id: string, patch: Partial<Pick<Sprint, 'start_date' | 'end_date'>>): Promise<void> {
  return write(
    `update sprint set start_date = coalesce($2, start_date), end_date = coalesce($3, end_date) where id = $1`,
    [id, patch.start_date ?? null, patch.end_date ?? null],
  )
}

/** Ajoute un sprint à la suite du dernier, de même durée. */
export function appendSprint(projectId: string): Promise<void> {
  return writeTx(async (tx) => {
    const { rows } = await tx.query<{ number: number; start_date: string; end_date: string }>(
      `select number, start_date::text as start_date, end_date::text as end_date
       from sprint where project_id = $1 order by number desc limit 1`,
      [projectId],
    )
    const last = rows[0]
    if (!last) return
    const length = diffDays(last.start_date, last.end_date)
    const start = addWeeks(last.start_date, Math.max(1, Math.ceil((length + 1) / 7)))
    await tx.query(`insert into sprint (project_id, number, start_date, end_date) values ($1, $2, $3, $4)`, [
      projectId,
      last.number + 1,
      start,
      addDays(start, length),
    ])
  })
}

/** Supprime un sprint et renumérote les suivants. */
export function deleteSprint(projectId: string, id: string): Promise<void> {
  return writeTx(async (tx) => {
    await tx.query(`delete from sprint where id = $1`, [id])
    const { rows } = await tx.query<{ id: string }>(
      `select id from sprint where project_id = $1 order by number`,
      [projectId],
    )
    // Renumérotation en deux temps pour ne pas heurter la contrainte d'unicité.
    for (let k = 0; k < rows.length; k++) {
      await tx.query(`update sprint set number = $2 where id = $1`, [rows[k].id, 1000 + k + 1])
    }
    await tx.query(`update sprint set number = number - 1000 where project_id = $1`, [projectId])
  })
}

// ───────────── Dates clés ─────────────

export function addKeyDate(projectId: string, date: IsoDate, label: string): Promise<void> {
  return write(`insert into key_date (project_id, date, label) values ($1, $2, $3)`, [projectId, date, label.trim()])
}

export function updateKeyDate(id: string, patch: Partial<Pick<KeyDate, 'date' | 'label'>>): Promise<void> {
  return write(`update key_date set date = coalesce($2, date), label = coalesce($3, label) where id = $1`, [
    id,
    patch.date ?? null,
    patch.label?.trim() ?? null,
  ])
}

export function deleteKeyDate(id: string): Promise<void> {
  return write(`delete from key_date where id = $1`, [id])
}

// ───────────── Rôles du projet et CJM ─────────────

export function addProjectRole(projectId: string, roleId: string, strategy: Strategy = 'uniform'): Promise<void> {
  return write(`insert into project_role (project_id, role_id, strategy) values ($1, $2, $3)`, [
    projectId,
    roleId,
    strategy,
  ])
}

export function setRoleStrategy(projectId: string, roleId: string, strategy: Strategy): Promise<void> {
  return write(`update project_role set strategy = $3 where project_id = $1 and role_id = $2`, [
    projectId,
    roleId,
    strategy,
  ])
}

/** Refusé si des membres ont ce rôle sur le projet. */
export function removeProjectRole(projectId: string, roleId: string): Promise<void> {
  return writeTx(async (tx) => {
    const { rows } = await tx.query(
      `select 1 from load_line l join plan_version v on v.id = l.version_id
       where v.project_id = $1 and l.role_id = $2 limit 1`,
      [projectId, roleId],
    )
    if (rows.length) throw new Error('Rôle utilisé dans le plan de charge : retrait impossible.')
    await tx.query(`delete from project_role where project_id = $1 and role_id = $2`, [projectId, roleId])
  })
}

export function addCjm(projectId: string, roleId: string, amount: number, effective_date: IsoDate): Promise<void> {
  return write(
    `insert into cjm (project_id, role_id, amount, effective_date) values ($1, $2, $3, $4)
     on conflict (project_id, role_id, effective_date) do update set amount = excluded.amount`,
    [projectId, roleId, amount, effective_date],
  )
}

export function updateCjm(id: string, patch: Partial<Pick<Cjm, 'amount' | 'effective_date'>>): Promise<void> {
  return write(
    `update cjm set amount = coalesce($2, amount), effective_date = coalesce($3, effective_date) where id = $1`,
    [id, patch.amount ?? null, patch.effective_date ?? null],
  )
}

export function deleteCjm(id: string): Promise<void> {
  return write(`delete from cjm where id = $1`, [id])
}

// ───────────── Membres ─────────────

export function addMember(projectId: string, personId: string, roleId: string): Promise<void> {
  return write(`insert into member (project_id, person_id, role_id) values ($1, $2, $3)`, [
    projectId,
    personId,
    roleId,
  ])
}

export function setMemberRole(projectId: string, personId: string, roleId: string): Promise<void> {
  return write(`update member set role_id = $3 where project_id = $1 and person_id = $2`, [
    projectId,
    personId,
    roleId,
  ])
}

export function removeMember(projectId: string, personId: string): Promise<void> {
  return write(`delete from member where project_id = $1 and person_id = $2`, [projectId, personId])
}

/** Rôles du référentiel pas encore utilisés par le projet. */
export function listRolesNotInProject(projectId: string): Promise<Role[]> {
  return select<Role>(
    `select id, code, label, sort_order, active from role r
     where active and not exists (select 1 from project_role pr where pr.project_id = $1 and pr.role_id = r.id)
     order by sort_order, code`,
    [projectId],
  )
}
