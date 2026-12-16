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

-- ───────────── Second projet : plan de charge saisi, à répartir ─────────────
-- Appli Mobile Nova démarre en janvier : la V1 (brouillon) porte budgets et
-- lignes de charge, mais aucune répartition sur des ressources génériques
-- (« Répartition auto » dans la vue Calendrier). Pas de staffing.

insert into project (name, start_date, end_date)
values ('Appli Mobile Nova (démo)', '2027-01-04', '2027-06-25');

insert into phase (project_id, sort_order, name, start_date, end_date)
select pr.id, v.ord, v.name, v.s::date, v.e::date
from project pr, (values
  (1, 'Cadrage', '2027-01-04', '2027-01-29'),
  (2, 'Réalisation', '2027-02-01', '2027-05-14'),
  (3, 'Recette et publication', '2027-05-17', '2027-06-25')
) as v(ord, name, s, e)
where pr.name = 'Appli Mobile Nova (démo)';

insert into project_role (project_id, role_id, strategy)
select pr.id, r.id, v.strategy
from project pr, (values ('CP', 'weekly'), ('Dev', 'uniform'), ('UX/UI', 'asap'), ('QA', 'availability')) as v(code, strategy)
join role r on r.code = v.code
where pr.name = 'Appli Mobile Nova (démo)';

insert into cjm (project_id, role_id, amount, effective_date)
select pr.id, r.id, v.amount, '2026-12-01'
from project pr, (values ('CP', 600), ('Dev', 470), ('UX/UI', 520), ('QA', 440)) as v(code, amount)
join role r on r.code = v.code
where pr.name = 'Appli Mobile Nova (démo)';

insert into member (project_id, person_id, role_id)
select pr.id, p.id, r.id
from project pr, (values ('Claire', 'CP'), ('Thomas', 'Dev')) as v(first_name, code)
join person p on p.first_name = v.first_name
join role r on r.code = v.code
where pr.name = 'Appli Mobile Nova (démo)';

insert into plan_version (project_id, number, status, label)
select id, 1, 'draft', 'Proposition commerciale' from project where name = 'Appli Mobile Nova (démo)';

insert into prestation (project_id, phase_id, label, sort_order)
select pr.id, ph.id, v.label, v.ord
from project pr
join phase ph on ph.project_id = pr.id
join (values
  ('Cadrage', 'Cadrage et ateliers', 1),
  ('Réalisation', 'Maquettes et design system', 1),
  ('Réalisation', 'Développement de l''application', 2),
  ('Recette et publication', 'Recette et publication sur les stores', 1)
) as v(phase, label, ord) on v.phase = ph.name
where pr.name = 'Appli Mobile Nova (démo)';

insert into prestation_budget (version_id, prestation_id, amount)
select pv.id, p.id, v.amount
from plan_version pv
join project pr on pr.id = pv.project_id
join prestation p on p.project_id = pv.project_id
join (values
  ('Cadrage et ateliers', 22000),
  ('Maquettes et design system', 28000),
  ('Développement de l''application', 135000),
  ('Recette et publication sur les stores', 30000)
) as v(label, amount) on v.label = p.label
where pr.name = 'Appli Mobile Nova (démo)';

insert into load_line (version_id, prestation_id, role_id, days)
select pv.id, p.id, r.id, v.days
from plan_version pv
join project pr on pr.id = pv.project_id
join prestation p on p.project_id = pv.project_id
join (values
  ('Cadrage et ateliers', 'CP', 8), ('Cadrage et ateliers', 'UX/UI', 10), ('Cadrage et ateliers', 'Dev', 4),
  ('Maquettes et design system', 'UX/UI', 35), ('Maquettes et design system', 'Dev', 10),
  ('Développement de l''application', 'CP', 25), ('Développement de l''application', 'Dev', 180),
  ('Recette et publication sur les stores', 'CP', 8), ('Recette et publication sur les stores', 'Dev', 20),
  ('Recette et publication sur les stores', 'QA', 25)
) as v(label, code, days) on v.label = p.label
join role r on r.code = v.code
where pr.name = 'Appli Mobile Nova (démo)';

-- ───────────── Troisième projet (charge « ailleurs ») ─────────────
-- TMA Orion porte la charge « ailleurs » de personnes aussi staffées sur
-- Portail Horizon : Hugo le vendredi (0,5 j), Claire le lundi (0,25 j).
-- Plan V1 enregistré, entièrement couvert par ce staffing.

insert into project (name, start_date, end_date)
values ('TMA Orion (démo)', '2026-10-05', '2027-03-26');

insert into phase (project_id, sort_order, name, start_date, end_date)
select pr.id, 1, 'Maintenance', '2026-10-05', '2027-03-26'
from project pr where pr.name = 'TMA Orion (démo)';

insert into project_role (project_id, role_id, strategy)
select pr.id, r.id, 'uniform'
from project pr, role r
where pr.name = 'TMA Orion (démo)' and r.code in ('CP', 'Dev');

insert into cjm (project_id, role_id, amount, effective_date)
select pr.id, r.id, case r.code when 'CP' then 600 else 470 end, '2026-10-05'
from project pr, role r
where pr.name = 'TMA Orion (démo)' and r.code in ('CP', 'Dev');

insert into member (project_id, person_id, role_id)
select pr.id, p.id, r.id
from project pr, (values ('Claire', 'CP'), ('Hugo', 'Dev')) as v(first_name, code)
join person p on p.first_name = v.first_name
join role r on r.code = v.code
where pr.name = 'TMA Orion (démo)';

insert into plan_version (project_id, number, status, saved_at, label)
select id, 1, 'saved', '2026-09-28 09:00'::timestamptz, 'Contrat de TMA'
from project where name = 'TMA Orion (démo)';

insert into prestation (project_id, phase_id, label, sort_order)
select pr.id, ph.id, 'Maintenance applicative', 1
from project pr join phase ph on ph.project_id = pr.id
where pr.name = 'TMA Orion (démo)';

insert into prestation_budget (version_id, prestation_id, amount)
select v.id, p.id, 40000
from prestation p join plan_version v on v.project_id = p.project_id
where p.label = 'Maintenance applicative';

-- Une ressource générique par rôle, reprise par la personne staffée.
insert into generic_resource (project_id, role_id, rank, label)
select pr.id, r.id, 1, r.label || ' 1'
from project pr, role r
where pr.name = 'TMA Orion (démo)' and r.code in ('CP', 'Dev');

insert into staffed_load (project_id, prestation_id, person_id, generic_resource_id, date, days)
select p.project_id, p.id, pe.id, g.id, d::date, t.days
from prestation p
cross join (values ('Hugo', 'Dev', 5, 0.5), ('Claire', 'CP', 1, 0.25)) as t(first_name, code, dow, days)
join person pe on pe.first_name = t.first_name
join role r on r.code = t.code
join generic_resource g on g.project_id = p.project_id and g.role_id = r.id
cross join generate_series('2026-10-05'::date, '2027-03-26'::date, interval '1 day') d
where p.label = 'Maintenance applicative' and extract(isodow from d) = t.dow
  and d::date not in ('2026-12-25', '2027-01-01')
  and not exists (select 1 from time_off o where o.person_id = pe.id and o.date = d::date);

-- Le plan détaillé est celui du staffing : rien à pourvoir, rien « à refaire ».
insert into planned_load (version_id, prestation_id, generic_resource_id, date, days)
select v.id, s.prestation_id, s.generic_resource_id, s.date, s.days
from staffed_load s
join plan_version v on v.project_id = s.project_id
join project pr on pr.id = s.project_id
where pr.name = 'TMA Orion (démo)';

insert into load_line (version_id, prestation_id, role_id, days)
select pl.version_id, pl.prestation_id, g.role_id, sum(pl.days)
from planned_load pl
join generic_resource g on g.id = pl.generic_resource_id
join project pr on pr.id = g.project_id
where pr.name = 'TMA Orion (démo)'
group by pl.version_id, pl.prestation_id, g.role_id;

insert into plan_allocation (version_id, phase_id, role_id, status, strategy)
select distinct l.version_id, p.phase_id, l.role_id, 'manual', null::text
from load_line l
join prestation p on p.id = l.prestation_id
join project pr on pr.id = p.project_id
where pr.name = 'TMA Orion (démo)';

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

-- ───────────── Quatrième projet : démo volumineuse (banc de mesure) ─────────────
-- Programme Atlas : 16 mois, 22 personnes, 15 prestations, de la taille d'un vrai
-- programme. Sert au banc de mesure des calendriers (docs/PERF.md) et à juger la
-- vitesse à taille réelle. Personnes dédiées : aucune charge « ailleurs » ajoutée
-- aux autres projets de démo. La V1 est répartie par le moteur ; staffing, réalisé
-- et brouillon V2 sont ajoutés en TypeScript (src/data/index.ts, resetWithDemoData).

insert into person (first_name, last_name, active) values
  ('Amandine', 'Royer', true),
  ('Bastien', 'Leroy', true),
  ('Camille', 'Faure', true),
  ('Damien', 'Gauthier', true),
  ('Élodie', 'Masson', true),
  ('Fabien', 'Renaud', true),
  ('Gaëlle', 'Picard', true),
  ('Hélène', 'Brunet', true),
  ('Isabelle', 'Collin', true),
  ('Jérôme', 'Vidal', true),
  ('Karim', 'Haddad', true),
  ('Laura', 'Morel', true),
  ('Mathilde', 'Rolland', true),
  ('Nicolas', 'Barbier', true),
  ('Olivier', 'Arnaud', true),
  ('Pauline', 'Rey', true),
  ('Quentin', 'Garnier', true),
  ('Romain', 'Blanc', true),
  ('Sophie', 'Guérin', true),
  ('Théo', 'Lemaire', true),
  ('Valentin', 'Dupuis', true),
  ('Zoé', 'Marchand', true);

insert into time_off (person_id, date, days)
select p.id, d::date, 1
from (values
  ('Karim', '2026-08-03', '2026-08-21'),
  ('Laura', '2026-07-20', '2026-08-07'),
  ('Hélène', '2026-08-10', '2026-08-28'),
  ('Sophie', '2026-10-26', '2026-10-30'),
  ('Bastien', '2026-12-21', '2027-01-01'),
  ('Nicolas', '2026-12-28', '2027-01-08'),
  ('Élodie', '2027-02-15', '2027-02-19'),
  ('Théo', '2027-04-19', '2027-04-30')
) as t(first_name, d_from, d_to)
join person p on p.first_name = t.first_name
cross join generate_series(t.d_from::date, t.d_to::date, interval '1 day') d
where extract(isodow from d) < 6;

insert into project (name, start_date, end_date, margin_threshold)
values ('Programme Atlas (démo volumineuse)', '2026-03-02', '2027-06-25', 0.18);

insert into phase (project_id, sort_order, name, start_date, end_date)
select pr.id, v.ord, v.name, v.s::date, v.e::date
from project pr, (values
  (1, 'Cadrage', '2026-03-02', '2026-04-03'),
  (2, 'Conception', '2026-04-06', '2026-06-26'),
  (3, 'Réalisation', '2026-06-29', '2027-03-26'),
  (4, 'Recette et déploiement', '2027-03-29', '2027-05-28'),
  (5, 'Garantie', '2027-05-31', '2027-06-25')
) as v(ord, name, s, e)
where pr.name = 'Programme Atlas (démo volumineuse)';

-- 13 sprints de 3 semaines sur la réalisation.
insert into sprint (project_id, number, start_date, end_date)
select pr.id, n, '2026-06-29'::date + (n - 1) * 21, '2026-06-29'::date + (n - 1) * 21 + 18
from project pr, generate_series(1, 13) n
where pr.name = 'Programme Atlas (démo volumineuse)';

insert into key_date (project_id, date, label)
select pr.id, v.d::date, v.label
from project pr, (values
  ('2026-03-04', 'Kick-off'),
  ('2026-06-24', 'COPIL de conception'),
  ('2026-12-03', 'COPIL de mi-parcours'),
  ('2027-05-20', 'MEP')
) as v(d, label)
where pr.name = 'Programme Atlas (démo volumineuse)';

insert into project_role (project_id, role_id, strategy)
select pr.id, r.id, v.strategy
from project pr, (values
  ('DP', 'uniform'),
  ('CP', 'availability'),
  ('PPO', 'uniform'),
  ('CF', 'weekly'),
  ('LT', 'weekly'),
  ('Dev', 'uniform'),
  ('UX/UI', 'asap'),
  ('QA', 'availability')
) as v(code, strategy)
join role r on r.code = v.code
where pr.name = 'Programme Atlas (démo volumineuse)';

insert into cjm (project_id, role_id, amount, effective_date)
select pr.id, r.id, v.amount, '2026-03-02'
from project pr, (values
  ('DP', 800), ('CP', 640), ('PPO', 600), ('CF', 570), ('LT', 660), ('Dev', 490), ('UX/UI', 540), ('QA', 450)
) as v(code, amount)
join role r on r.code = v.code
where pr.name = 'Programme Atlas (démo volumineuse)';

insert into member (project_id, person_id, role_id)
select pr.id, p.id, r.id
from project pr, (values
  ('Amandine', 'DP'),
  ('Bastien', 'CP'), ('Camille', 'CP'),
  ('Damien', 'PPO'),
  ('Élodie', 'CF'), ('Fabien', 'CF'), ('Gaëlle', 'CF'),
  ('Hélène', 'LT'), ('Jérôme', 'LT'),
  ('Karim', 'Dev'), ('Laura', 'Dev'), ('Nicolas', 'Dev'), ('Olivier', 'Dev'), ('Pauline', 'Dev'),
  ('Quentin', 'Dev'), ('Romain', 'Dev'), ('Théo', 'Dev'), ('Valentin', 'Dev'),
  ('Isabelle', 'UX/UI'), ('Mathilde', 'UX/UI'),
  ('Sophie', 'QA'), ('Zoé', 'QA')
) as v(first_name, code)
join person p on p.first_name = v.first_name
join role r on r.code = v.code
where pr.name = 'Programme Atlas (démo volumineuse)';

insert into plan_version (project_id, number, status, saved_at, label)
select id, 1, 'saved', '2026-02-20 10:00'::timestamptz, 'Plan initial du programme'
from project where name = 'Programme Atlas (démo volumineuse)';

insert into prestation (project_id, phase_id, label, sort_order)
select pr.id, ph.id, v.label, v.ord
from project pr
join phase ph on ph.project_id = pr.id
join (values
  ('Cadrage', 'Cadrage du programme', 1),
  ('Conception', 'Ateliers métier', 1),
  ('Conception', 'Parcours et maquettes', 2),
  ('Conception', 'Architecture et socle technique', 3),
  ('Réalisation', 'Lot A – Référentiel produits', 1),
  ('Réalisation', 'Lot B – Commandes', 2),
  ('Réalisation', 'Lot C – Facturation', 3),
  ('Réalisation', 'Lot D – Portail partenaires', 4),
  ('Réalisation', 'Lot E – Reporting', 5),
  ('Réalisation', 'Lot F – Interfaces SI', 6),
  ('Réalisation', 'Pilotage du programme', 7),
  ('Réalisation', 'Qualité et tests continus', 8),
  ('Recette et déploiement', 'Recette fonctionnelle', 1),
  ('Recette et déploiement', 'Mise en production', 2),
  ('Garantie', 'Garantie du programme', 1)
) as v(phase, label, ord) on v.phase = ph.name
where pr.name = 'Programme Atlas (démo volumineuse)';

insert into prestation_budget (version_id, prestation_id, amount)
select pv.id, p.id, v.amount
from plan_version pv
join project pr on pr.id = pv.project_id and pr.name = 'Programme Atlas (démo volumineuse)'
join prestation p on p.project_id = pr.id
join (values
  ('Cadrage du programme', 25000),
  ('Ateliers métier', 110000),
  ('Parcours et maquettes', 65000),
  ('Architecture et socle technique', 75000),
  ('Lot A – Référentiel produits', 160000),
  ('Lot B – Commandes', 200000),
  ('Lot C – Facturation', 170000),
  ('Lot D – Portail partenaires', 185000),
  ('Lot E – Reporting', 130000),
  ('Lot F – Interfaces SI', 175000),
  ('Pilotage du programme', 260000),
  ('Qualité et tests continus', 140000),
  ('Recette fonctionnelle', 160000),
  ('Mise en production', 25000),
  ('Garantie du programme', 20000)
) as v(label, amount) on v.label = p.label;

insert into load_line (version_id, prestation_id, role_id, days)
select pv.id, p.id, r.id, v.days
from plan_version pv
join project pr on pr.id = pv.project_id and pr.name = 'Programme Atlas (démo volumineuse)'
join prestation p on p.project_id = pr.id
join (values
  ('Cadrage du programme', 'DP', 6), ('Cadrage du programme', 'CP', 20), ('Cadrage du programme', 'PPO', 10),
  ('Cadrage du programme', 'CF', 20),
  ('Ateliers métier', 'DP', 6), ('Ateliers métier', 'CP', 30), ('Ateliers métier', 'PPO', 40), ('Ateliers métier', 'CF', 120),
  ('Parcours et maquettes', 'UX/UI', 100), ('Parcours et maquettes', 'CF', 20), ('Parcours et maquettes', 'PPO', 10),
  ('Architecture et socle technique', 'LT', 70), ('Architecture et socle technique', 'Dev', 60),
  ('Lot A – Référentiel produits', 'Dev', 240), ('Lot A – Référentiel produits', 'LT', 30), ('Lot A – Référentiel produits', 'CF', 40),
  ('Lot B – Commandes', 'Dev', 300), ('Lot B – Commandes', 'LT', 40), ('Lot B – Commandes', 'CF', 45), ('Lot B – Commandes', 'UX/UI', 30),
  ('Lot C – Facturation', 'Dev', 260), ('Lot C – Facturation', 'LT', 35), ('Lot C – Facturation', 'CF', 40),
  ('Lot D – Portail partenaires', 'Dev', 280), ('Lot D – Portail partenaires', 'LT', 35), ('Lot D – Portail partenaires', 'CF', 35),
  ('Lot D – Portail partenaires', 'UX/UI', 40),
  ('Lot E – Reporting', 'Dev', 200), ('Lot E – Reporting', 'LT', 25), ('Lot E – Reporting', 'CF', 30),
  ('Lot F – Interfaces SI', 'Dev', 260), ('Lot F – Interfaces SI', 'LT', 45), ('Lot F – Interfaces SI', 'CF', 30),
  ('Pilotage du programme', 'DP', 40), ('Pilotage du programme', 'CP', 300), ('Pilotage du programme', 'PPO', 150),
  ('Qualité et tests continus', 'QA', 300), ('Qualité et tests continus', 'LT', 20),
  ('Recette fonctionnelle', 'QA', 70), ('Recette fonctionnelle', 'CF', 60), ('Recette fonctionnelle', 'Dev', 120),
  ('Recette fonctionnelle', 'LT', 20), ('Recette fonctionnelle', 'CP', 25),
  ('Mise en production', 'LT', 15), ('Mise en production', 'Dev', 20), ('Mise en production', 'CP', 8),
  ('Garantie du programme', 'Dev', 30), ('Garantie du programme', 'LT', 5), ('Garantie du programme', 'CP', 4)
) as v(label, code, days) on v.label = p.label
join role r on r.code = v.code;
