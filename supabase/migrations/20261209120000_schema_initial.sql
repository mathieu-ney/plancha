-- Schéma initial de PlanCha : tout le modèle de docs/SPEC.md (§3).
-- SQL PostgreSQL standard (compatible Supabase). Les écrans y accèdent
-- uniquement via src/data.
--
-- Conventions :
--   * identifiants uuid (gen_random_uuid, natif depuis PostgreSQL 13) ;
--   * dates « jour » en type date ; charges en jours, au pas de 0,25 j ;
--   * montants en euros, numeric(12,2).

-- Charge en jours, multiple de 0,25.
create domain quarter_days as numeric(8, 2)
  check (value >= 0 and value * 4 = trunc(value * 4));

-- Charge d'un jour : 0,25 → 1 (0 = pas de ligne).
create domain day_load as numeric(3, 2)
  check (value > 0 and value <= 1 and value * 4 = trunc(value * 4));

create domain money_eur as numeric(12, 2);

-- ───────────────────────── 3.1 Référentiel global ─────────────────────────

create table role (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,            -- libellé court : DP, CP, Dev…
  label text not null,                  -- libellé long
  sort_order int not null default 0,
  active boolean not null default true
);

create table person (
  id uuid primary key default gen_random_uuid(),
  first_name text not null,
  last_name text not null default '',
  active boolean not null default true
);

create table time_off (
  person_id uuid not null references person(id) on delete cascade,
  date date not null,
  days day_load not null,
  primary key (person_id, date)
);

-- Les fériés français sont calculés par l'application ; on ne stocke que les
-- ajouts et retraits manuels.
create table holiday_override (
  date date primary key,
  kind text not null check (kind in ('added', 'removed')),
  label text not null default ''
);

-- ─────────────────────── 3.2 Paramétrage d'un projet ───────────────────────

create table project (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  start_date date not null,
  end_date date not null,
  margin_threshold numeric(5, 4) not null default 0.20,
  created_at timestamptz not null default now(),
  check (end_date >= start_date)
);

create table phase (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id) on delete cascade,
  sort_order int not null,
  name text not null,
  start_date date not null,
  end_date date not null,
  check (end_date >= start_date)
);
create index phase_project_idx on phase(project_id, sort_order);

create table sprint (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id) on delete cascade,
  number int not null check (number >= 1),  -- pas de Sprint 0
  start_date date not null,
  end_date date not null,
  check (end_date >= start_date),
  unique (project_id, number)
);

create table key_date (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id) on delete cascade,
  date date not null,
  label text not null
);
create index key_date_project_idx on key_date(project_id, date);

create table project_role (
  project_id uuid not null references project(id) on delete cascade,
  role_id uuid not null references role(id),
  strategy text not null default 'uniform'
    check (strategy in ('uniform', 'asap', 'availability', 'weekly')),
  primary key (project_id, role_id)
);

create table cjm (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  role_id uuid not null,
  amount money_eur not null check (amount >= 0),
  effective_date date not null,
  foreign key (project_id, role_id) references project_role(project_id, role_id) on delete cascade,
  unique (project_id, role_id, effective_date)
);

create table member (
  project_id uuid not null references project(id) on delete cascade,
  person_id uuid not null references person(id),
  role_id uuid not null,
  foreign key (project_id, role_id) references project_role(project_id, role_id),
  primary key (project_id, person_id)       -- un rôle par personne et par projet
);

-- ─────────────────────────────── 3.3 Budget ───────────────────────────────

create table prestation (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id) on delete cascade,
  phase_id uuid not null references phase(id),
  label text not null,
  sort_order int not null default 0
);
create index prestation_project_idx on prestation(project_id, phase_id, sort_order);

create table extra_cost (
  id uuid primary key default gen_random_uuid(),
  prestation_id uuid not null references prestation(id) on delete cascade,
  label text not null,
  category text not null default ''      -- licence, sous-traitance, frais…
);

-- ─────────────── 3.4 Plan de charge versionné et staffing ───────────────

create table plan_version (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id) on delete cascade,
  number int not null check (number >= 1),
  status text not null default 'draft' check (status in ('draft', 'saved')),
  saved_at timestamptz,
  label text not null default '',
  created_at timestamptz not null default now(),
  unique (project_id, number)
);
-- Une seule version en brouillon à la fois.
create unique index plan_version_one_draft on plan_version(project_id) where status = 'draft';

create table load_line (
  version_id uuid not null references plan_version(id) on delete cascade,
  prestation_id uuid not null references prestation(id) on delete cascade,
  role_id uuid not null references role(id),
  days quarter_days not null,
  primary key (version_id, prestation_id, role_id)
);

create table prestation_budget (
  version_id uuid not null references plan_version(id) on delete cascade,
  prestation_id uuid not null references prestation(id) on delete cascade,
  amount money_eur not null default 0,
  primary key (version_id, prestation_id)
);

create table extra_cost_budget (
  version_id uuid not null references plan_version(id) on delete cascade,
  extra_cost_id uuid not null references extra_cost(id) on delete cascade,
  amount money_eur not null default 0,
  primary key (version_id, extra_cost_id)
);

create table generic_resource (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id) on delete cascade,
  role_id uuid not null references role(id),
  rank int not null check (rank >= 1),
  label text not null,                    -- « Développeur 1 »
  absence_days quarter_days not null default 0,
  unique (project_id, role_id, rank)
);

-- État de la répartition d'un couple phase × rôle dans une version.
create table plan_allocation (
  version_id uuid not null references plan_version(id) on delete cascade,
  phase_id uuid not null references phase(id) on delete cascade,
  role_id uuid not null references role(id),
  status text not null check (status in ('auto', 'manual', 'stale')),
  -- auto : issue de la répartition ; manual : retouchée à la main ;
  -- stale : à refaire (dates de phase modifiées).
  strategy text,
  updated_at timestamptz not null default now(),
  primary key (version_id, phase_id, role_id)
);

create table planned_load (
  version_id uuid not null references plan_version(id) on delete cascade,
  prestation_id uuid not null references prestation(id) on delete cascade,
  generic_resource_id uuid not null references generic_resource(id) on delete cascade,
  date date not null,
  days day_load not null,
  primary key (version_id, prestation_id, generic_resource_id, date)
);
create index planned_load_date_idx on planned_load(version_id, date);

create table staffed_load (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id) on delete cascade,
  prestation_id uuid not null references prestation(id) on delete cascade,
  person_id uuid not null references person(id),
  generic_resource_id uuid references generic_resource(id) on delete set null,
  date date not null,
  days day_load not null
);
create unique index staffed_load_unique
  on staffed_load(prestation_id, person_id, coalesce(generic_resource_id, '00000000-0000-0000-0000-000000000000'::uuid), date);
create index staffed_load_person_date_idx on staffed_load(person_id, date);

-- ─────────────────────────────── 3.5 Réalisé ───────────────────────────────

create table actual_load (
  project_id uuid not null references project(id) on delete cascade,
  prestation_id uuid not null references prestation(id) on delete cascade,
  person_id uuid not null references person(id),
  date date not null,
  days day_load not null,
  primary key (prestation_id, person_id, date)
);

-- Validation hebdomadaire du réalisé, par personne (décision 5).
create table actual_week (
  project_id uuid not null references project(id) on delete cascade,
  person_id uuid not null references person(id),
  week_start date not null check (extract(isodow from week_start) = 1),
  validated_at timestamptz not null default now(),
  primary key (project_id, person_id, week_start)
);

create table extra_cost_actual (
  id uuid primary key default gen_random_uuid(),
  extra_cost_id uuid not null references extra_cost(id) on delete cascade,
  date date not null,
  amount money_eur not null,
  label text not null default ''
);
