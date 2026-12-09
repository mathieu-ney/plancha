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
  { value: 'uniform', label: 'Uniforme', hint: 'Lisser la charge sur toute la phase.' },
  { value: 'asap', label: 'Finir au plus vite', hint: 'Une ressource à la fois, à plein temps.' },
  { value: 'availability', label: 'Privilégier la disponibilité', hint: 'Présent chaque semaine de la phase.' },
  { value: 'weekly', label: 'Emploi du temps hebdo stable', hint: 'Rythme régulier : 5 / 4 / 3 / 2,5 / 2 / 1 j.' },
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
