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

-- Second projet : plan V1 en brouillon, une seule prestation sans charge.
insert into plan_version (project_id, number, status)
select id, 1, 'draft' from project where name = 'Appli Mobile Nova (démo)';

insert into prestation (project_id, phase_id, label, sort_order)
select pr.id, ph.id, 'Développement MVP', 1
from project pr join phase ph on ph.project_id = pr.id
where pr.name = 'Appli Mobile Nova (démo)';

insert into prestation_budget (version_id, prestation_id, amount)
select v.id, p.id, 60000
from prestation p join plan_version v on v.project_id = p.project_id
where p.label = 'Développement MVP';

-- Charge « ailleurs » de personnes aussi staffées sur Portail Horizon :
-- Hugo le vendredi (0,5 j), Claire le lundi (0,25 j).
insert into staffed_load (project_id, prestation_id, person_id, date, days)
select p.project_id, p.id, pe.id, d::date, t.days
from prestation p
cross join (values ('Hugo', 5, 0.5), ('Claire', 1, 0.25)) as t(first_name, dow, days)
join person pe on pe.first_name = t.first_name
cross join generate_series('2026-10-05'::date, '2027-03-26'::date, interval '1 day') d
where p.label = 'Développement MVP' and extract(isodow from d) = t.dow
  and d::date not in ('2026-12-25', '2027-01-01')
  and not exists (select 1 from time_off t where t.person_id = pe.id and t.date = d::date);

-- ───────────── Plan de charge (Portail Horizon) ─────────────
-- V1 « plan initial », puis V2 « avenant », enregistrées. Pas de brouillon :
-- « Nouvelle version » crée la V3.

insert into plan_version (project_id, number, status, saved_at, label)
select pr.id, v.n, 'saved', v.saved_at::timestamptz, v.label
from project pr, (values
  (1, '2026-05-20 10:00', 'Plan initial (proposition commerciale)'),
  (2, '2026-11-20 17:30', 'Avenant après COPIL du 19/11')
) as v(n, saved_at, label)
where pr.name = 'Portail Horizon (démo)';

insert into prestation (project_id, phase_id, label, sort_order)
select pr.id, ph.id, v.label, v.ord
from project pr
join phase ph on ph.project_id = pr.id
join (values
  ('Pré-lancement', 'Cadrage et kick-off', 1),
  ('Conception', 'Ateliers fonctionnels', 1),
  ('Conception', 'Maquettes UX/UI', 2),
  ('Conception', 'Architecture technique', 3),
  ('Réalisation', 'Lot 1 – Socle et authentification', 1),
  ('Réalisation', 'Lot 2 – Espace client', 2),
  ('Réalisation', 'Lot 3 – Back-office', 3),
  ('Réalisation', 'Lot 4 – Notifications', 4),
  ('Réalisation', 'Pilotage de la réalisation', 5),
  ('Recette et déploiement', 'Recette et mise en production', 1),
  ('Garantie', 'Garantie', 1)
) as v(phase, label, ord) on v.phase = ph.name
where pr.name = 'Portail Horizon (démo)';

create temporary table seed_v as
select v1.id as v1, v2.id as v2
from project pr
join plan_version v1 on v1.project_id = pr.id and v1.number = 1
join plan_version v2 on v2.project_id = pr.id and v2.number = 2
where pr.name = 'Portail Horizon (démo)';

-- Budgets V1 (le Lot 4 n'existe qu'à partir de la V2).
insert into prestation_budget (version_id, prestation_id, amount)
select s.v1, p.id, v.amount
from seed_v s, prestation p
join (values
  ('Cadrage et kick-off', 18000),
  ('Ateliers fonctionnels', 42000),
  ('Maquettes UX/UI', 36000),
  ('Architecture technique', 24000),
  ('Lot 1 – Socle et authentification', 135000),
  ('Lot 2 – Espace client', 185000),
  ('Lot 3 – Back-office', 95000),
  ('Pilotage de la réalisation', 48000),
  ('Recette et mise en production', 52000),
  ('Garantie', 14000)
) as v(label, amount) on v.label = p.label;

insert into load_line (version_id, prestation_id, role_id, days)
select s.v1, p.id, r.id, v.days
from seed_v s, prestation p
join (values
  ('Cadrage et kick-off', 'DP', 3), ('Cadrage et kick-off', 'CP', 10), ('Cadrage et kick-off', 'CF', 8),
  ('Ateliers fonctionnels', 'DP', 3), ('Ateliers fonctionnels', 'CP', 12), ('Ateliers fonctionnels', 'CF', 30),
  ('Ateliers fonctionnels', 'UX/UI', 10),
  ('Maquettes UX/UI', 'UX/UI', 40), ('Maquettes UX/UI', 'CF', 6), ('Maquettes UX/UI', 'CP', 4),
  ('Architecture technique', 'LT', 25), ('Architecture technique', 'Dev', 10),
  ('Lot 1 – Socle et authentification', 'Dev', 140), ('Lot 1 – Socle et authentification', 'LT', 30),
  ('Lot 1 – Socle et authentification', 'CF', 15),
  ('Lot 2 – Espace client', 'Dev', 190), ('Lot 2 – Espace client', 'LT', 35), ('Lot 2 – Espace client', 'CF', 25),
  ('Lot 2 – Espace client', 'UX/UI', 10),
  ('Lot 3 – Back-office', 'Dev', 110), ('Lot 3 – Back-office', 'LT', 20), ('Lot 3 – Back-office', 'CF', 15),
  ('Pilotage de la réalisation', 'DP', 20), ('Pilotage de la réalisation', 'CP', 55),
  ('Recette et mise en production', 'CF', 25), ('Recette et mise en production', 'Dev', 30),
  ('Recette et mise en production', 'LT', 10), ('Recette et mise en production', 'CP', 12),
  ('Garantie', 'Dev', 15), ('Garantie', 'LT', 3), ('Garantie', 'CP', 3)
) as v(label, code, days) on v.label = p.label
join role r on r.code = v.code;

insert into extra_cost (prestation_id, label, category)
select p.id, v.label, v.category
from prestation p
join (values
  ('Maquettes UX/UI', 'Tests utilisateurs', 'Sous-traitance'),
  ('Lot 2 – Espace client', 'Licence cartographie', 'Licence'),
  ('Recette et mise en production', 'Audit de sécurité', 'Sous-traitance')
) as v(prestation, label, category) on v.prestation = p.label;

insert into extra_cost_budget (version_id, extra_cost_id, amount)
select s.v1, e.id, v.amount
from seed_v s, extra_cost e
join (values ('Tests utilisateurs', 4500), ('Licence cartographie', 6000), ('Audit de sécurité', 8000))
  as v(label, amount) on v.label = e.label;

-- V2 = copie de la V1…
insert into prestation_budget (version_id, prestation_id, amount)
select s.v2, b.prestation_id, b.amount from seed_v s join prestation_budget b on b.version_id = s.v1;
insert into load_line (version_id, prestation_id, role_id, days)
select s.v2, l.prestation_id, l.role_id, l.days from seed_v s join load_line l on l.version_id = s.v1;
insert into extra_cost_budget (version_id, extra_cost_id, amount)
select s.v2, b.extra_cost_id, b.amount from seed_v s join extra_cost_budget b on b.version_id = s.v1;

-- … puis l'avenant : Lot 2 élargi, nouveau Lot 4, licence renégociée.
update prestation_budget b set amount = 210000
from seed_v s, prestation p
where b.version_id = s.v2 and b.prestation_id = p.id and p.label = 'Lot 2 – Espace client';

update load_line l set days = 230
from seed_v s, prestation p, role r
where l.version_id = s.v2 and l.prestation_id = p.id and p.label = 'Lot 2 – Espace client'
  and l.role_id = r.id and r.code = 'Dev';

insert into prestation_budget (version_id, prestation_id, amount)
select s.v2, p.id, 30000 from seed_v s, prestation p where p.label = 'Lot 4 – Notifications';

insert into load_line (version_id, prestation_id, role_id, days)
select s.v2, p.id, r.id, v.days
from seed_v s, prestation p, (values ('Dev', 35), ('LT', 5), ('CF', 4)) as v(code, days)
join role r on r.code = v.code
where p.label = 'Lot 4 – Notifications';

update extra_cost_budget b set amount = 4800
from seed_v s, extra_cost e
where b.version_id = s.v2 and b.extra_cost_id = e.id and e.label = 'Licence cartographie';

drop table seed_v;
