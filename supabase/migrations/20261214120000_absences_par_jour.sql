-- Absences des ressources génériques jour par jour, versionnées avec le plan
-- (SPEC 1.5, §3.4 et §4.2), et taux de congés.

-- Taux de congés du projet (part des jours ouvrés où une ressource générique est absente).
alter table project add column leave_rate numeric(5, 4) not null default 0.15
  check (leave_rate >= 0 and leave_rate <= 1);

-- Taux retenu à la dernière répartition d'un couple phase × rôle (vide : celui du projet).
alter table plan_allocation add column leave_rate numeric(5, 4)
  check (leave_rate >= 0 and leave_rate <= 1);

create table planned_absence (
  version_id uuid not null references plan_version(id) on delete cascade,
  generic_resource_id uuid not null references generic_resource(id) on delete cascade,
  date date not null check (extract(isodow from date) <= 5),
  days day_load not null check (days > 0),
  -- false : calculée par la répartition ; true : saisie « C » dans le calendrier du plan.
  manual boolean not null default false,
  primary key (version_id, generic_resource_id, date)
);

-- Reprise des « jours d'absence » d'avant : répartis comme l'application le faisait
-- (jours entiers régulièrement espacés sur les jours ouvrés du projet, reliquat sur un
-- jour de plus), dans chaque version du projet, comme absences calculées.
insert into planned_absence (version_id, generic_resource_id, date, days, manual)
select s.version_id, s.resource_id, wd.d,
       case when s.i < s.full_days then 1 else s.rest / 4.0 end, false
from (
  select v.id as version_id, g.id as resource_id, g.project_id, slot.i,
         p.n, least(floor(round(g.absence_days * 4) / 4), p.n)::int as full_days,
         (round(g.absence_days * 4) - least(floor(round(g.absence_days * 4) / 4), p.n) * 4)::int as rest,
         (least(floor(round(g.absence_days * 4) / 4), p.n)
           + case when round(g.absence_days * 4) - least(floor(round(g.absence_days * 4) / 4), p.n) * 4 > 0 then 1 else 0 end)::int as slots
  from generic_resource g
  join plan_version v on v.project_id = g.project_id
  join lateral (
    select count(*)::int as n from project pr, generate_series(pr.start_date, pr.end_date, interval '1 day') d
    where pr.id = g.project_id and extract(isodow from d) <= 5
      and not exists (select 1 from holiday_override h where h.date = d::date and h.kind = 'added')
  ) p on true
  cross join lateral generate_series(0, 400) as slot(i)
  where g.absence_days > 0
) s
join lateral (
  select d::date as d, row_number() over (order by d) - 1 as idx
  from project pr, generate_series(pr.start_date, pr.end_date, interval '1 day') d
  where pr.id = s.project_id and extract(isodow from d) <= 5
    and not exists (select 1 from holiday_override h where h.date = d::date and h.kind = 'added')
) wd on wd.idx = floor((s.i + 0.5) * s.n / s.slots)
where s.i < s.slots and s.i < s.n
on conflict do nothing;

alter table generic_resource drop column absence_days;
