import type { IsoDate } from '../domain/dates'

/** Objets métier exposés aux écrans (jamais des lignes SQL brutes). */

export type Role = { id: string; code: string; label: string; sort_order: number; active: boolean }

export type Person = { id: string; first_name: string; last_name: string; active: boolean }

export type TimeOff = { person_id: string; date: IsoDate; days: number }

export type HolidayOverride = { date: IsoDate; kind: 'added' | 'removed'; label: string }

export type Project = {
  id: string
  name: string
  start_date: IsoDate
  end_date: IsoDate
  margin_threshold: number
  /** Taux de congés des ressources génériques (SPEC 1.5), proposé à chaque répartition. */
  leave_rate: number
  /** Réalisé vérifié jusqu'au (SPEC 1.7) : repère indicatif, sans effet sur les calculs. */
  actual_checked_until: IsoDate | null
}

export type Phase = {
  id: string
  project_id: string
  sort_order: number
  name: string
  start_date: IsoDate
  end_date: IsoDate
}

export type Sprint = { id: string; project_id: string; number: number; start_date: IsoDate; end_date: IsoDate }

export type KeyDate = { id: string; project_id: string; date: IsoDate; label: string }

export type Strategy = 'uniform' | 'asap' | 'availability' | 'weekly'

export const STRATEGIES: { value: Strategy; label: string; hint: string }[] = [
  { value: 'uniform', label: 'Disponibilité quotidienne', hint: 'Un peu chaque jour, sur toute la phase.' },
  { value: 'asap', label: 'Finir au plus vite', hint: 'Juste assez de ressources, toutes à plein temps en même temps dès le début.' },
  { value: 'availability', label: 'Emploi du temps stable', hint: 'Présent chaque semaine de la phase, jours groupés en début de semaine.' },
  { value: 'weekly', label: 'Jours fixes pour le projet', hint: '1 à 5 jours entiers par semaine, toujours les mêmes (lundi, puis mardi…).' },
]

export type Cjm = { id: string; amount: number; effective_date: IsoDate }

export type ProjectRole = { role: Role; strategy: Strategy; cjm: Cjm[] }

export type Member = {
  person: Person
  role_id: string
  /** Autres projets de la personne (nom seul, pour le signalement). */
  other_projects: string[]
}

export type ProjectSettings = {
  project: Project
  phases: Phase[]
  sprints: Sprint[]
  keyDates: KeyDate[]
  roles: ProjectRole[]
  members: Member[]
}

export type ProjectSummary = Project & { phase_count: number; member_count: number }
