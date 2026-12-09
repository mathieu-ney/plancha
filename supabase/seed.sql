-- Jeu de données de démonstration (fictif) — usage LOCAL uniquement.
-- Chargé par le bouton « Réinitialiser avec les données de démo » (mode dev),
-- et par `supabase db reset` sur une stack Supabase locale.
-- Ne jamais l'appliquer en production (`supabase db push` ne le charge pas).
--
-- Aucun nom, client, montant ou identifiant réel (SPEC §6). Les données sont
-- complétées au fil des fonctionnalités : plan de charge, staffing, réalisé.

-- ───────────── Référentiel ─────────────

insert into role (code, label, sort_order) values
  ('DP', 'Directeur de projet', 1),
  ('CP', 'Chef de projet', 2),
  ('PPO', 'Proxy Product Owner', 3),
  ('CF', 'Consultant fonctionnel', 4),
  ('LT', 'Tech Lead', 5),
  ('Dev', 'Développeur', 6),
  ('UX/UI', 'Designer UX/UI', 7),
  ('QA', 'Testeur QA', 8);

insert into person (first_name, last_name, active) values
  ('Nadia', 'Benali', true),
  ('Claire', 'Dubois', true),
  ('Inès', 'Moreau', true),
  ('Julien', 'Roux', true),
  ('Hugo', 'Lefèvre', true),
  ('Léa', 'Fontaine', true),
  ('Marc', 'Girard', true),
  ('Paul', 'Mercier', true),
  ('Sarah', 'Lambert', true),
  ('Thomas', 'Caron', true),
  ('Yanis', 'Perrin', false);

-- Congés (jours ouvrés uniquement).
insert into time_off (person_id, date, days)
select p.id, d::date, t.days
from (values
  ('Hugo', '2026-08-10', '2026-08-14', 1.0),
  ('Claire', '2026-12-21', '2026-12-24', 1.0),
  ('Léa', '2026-10-16', '2026-10-16', 0.5),
  ('Julien', '2026-11-02', '2026-11-06', 1.0),
  ('Marc', '2027-02-22', '2027-02-26', 1.0),
  ('Sarah', '2026-07-20', '2026-07-31', 1.0)
) as t(first_name, d_from, d_to, days)
join person p on p.first_name = t.first_name
cross join generate_series(t.d_from::date, t.d_to::date, interval '1 day') d
where extract(isodow from d) < 6;

-- ───────────── Projet principal ─────────────

insert into project (name, start_date, end_date, margin_threshold)
values ('Portail Horizon (démo)', '2026-06-01', '2027-04-30', 0.20);

insert into phase (project_id, sort_order, name, start_date, end_date)
select pr.id, v.ord, v.name, v.s::date, v.e::date
from project pr, (values
  (1, 'Pré-lancement', '2026-06-01', '2026-06-26'),
  (2, 'Conception', '2026-06-29', '2026-08-28'),
  (3, 'Réalisation', '2026-08-31', '2027-02-12'),
  (4, 'Recette et déploiement', '2027-02-15', '2027-03-26'),
  (5, 'Garantie', '2027-03-29', '2027-04-30')
) as v(ord, name, s, e)
where pr.name = 'Portail Horizon (démo)';

-- 8 sprints de 3 semaines sur la réalisation (pas de Sprint 0).
insert into sprint (project_id, number, start_date, end_date)
select pr.id, n, '2026-08-31'::date + (n - 1) * 21, '2026-08-31'::date + (n - 1) * 21 + 18
from project pr, generate_series(1, 8) n
where pr.name = 'Portail Horizon (démo)';

insert into key_date (project_id, date, label)
select pr.id, v.d::date, v.label
from project pr, (values
  ('2026-06-03', 'Kick-off'),
  ('2026-06-25', 'COPIL de cadrage'),
  ('2026-08-28', 'Validation des maquettes'),
  ('2026-11-19', 'COPIL de mi-parcours'),
  ('2027-03-22', 'MEP'),
  ('2027-04-30', 'Fin de garantie')
) as v(d, label)
where pr.name = 'Portail Horizon (démo)';

insert into project_role (project_id, role_id, strategy)
select pr.id, r.id, v.strategy
from project pr, (values
  ('DP', 'uniform'),
  ('CP', 'availability'),
  ('CF', 'weekly'),
  ('LT', 'weekly'),
  ('Dev', 'uniform'),
  ('UX/UI', 'asap')
) as v(code, strategy)
join role r on r.code = v.code
where pr.name = 'Portail Horizon (démo)';

insert into cjm (project_id, role_id, amount, effective_date)
select pr.id, r.id, v.amount, v.d::date
from project pr, (values
  ('DP', 780, '2026-06-01'),
  ('CP', 620, '2026-06-01'),
  ('CF', 560, '2026-06-01'),
  ('LT', 650, '2026-06-01'),
  ('Dev', 480, '2026-06-01'),
  ('Dev', 500, '2027-01-01'),
  ('UX/UI', 530, '2026-06-01')
) as v(code, amount, d)
join role r on r.code = v.code
where pr.name = 'Portail Horizon (démo)';

insert into member (project_id, person_id, role_id)
select pr.id, p.id, r.id
from project pr, (values
  ('Nadia', 'DP'),
  ('Claire', 'CP'),
  ('Inès', 'CF'),
  ('Julien', 'LT'),
  ('Hugo', 'Dev'),
  ('Léa', 'Dev'),
  ('Marc', 'Dev'),
  ('Paul', 'Dev'),
  ('Sarah', 'UX/UI')
) as v(first_name, code)
join person p on p.first_name = v.first_name
join role r on r.code = v.code
where pr.name = 'Portail Horizon (démo)';

-- ───────────── Second projet (charge « ailleurs ») ─────────────

insert into project (name, start_date, end_date)
values ('Appli Mobile Nova (démo)', '2026-10-05', '2027-03-26');

insert into phase (project_id, sort_order, name, start_date, end_date)
select pr.id, 1, 'Réalisation', '2026-10-05', '2027-03-26'
from project pr where pr.name = 'Appli Mobile Nova (démo)';

insert into project_role (project_id, role_id, strategy)
select pr.id, r.id, 'uniform'
from project pr, role r
where pr.name = 'Appli Mobile Nova (démo)' and r.code in ('CP', 'Dev');

insert into cjm (project_id, role_id, amount, effective_date)
select pr.id, r.id, case r.code when 'CP' then 600 else 470 end, '2026-10-05'
from project pr, role r
where pr.name = 'Appli Mobile Nova (démo)' and r.code in ('CP', 'Dev');

insert into member (project_id, person_id, role_id)
select pr.id, p.id, r.id
from project pr, (values ('Claire', 'CP'), ('Hugo', 'Dev'), ('Thomas', 'Dev')) as v(first_name, code)
join person p on p.first_name = v.first_name
join role r on r.code = v.code
where pr.name = 'Appli Mobile Nova (démo)';

-- Une version de plan en brouillon par projet (le plan sera saisi au lot 2).
insert into plan_version (project_id, number, status)
select id, 1, 'draft' from project;
