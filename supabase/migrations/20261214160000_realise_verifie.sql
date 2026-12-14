-- Réalisé sans validation (SPEC 1.7) : une date indicative « réalisé vérifié
-- jusqu'au » par projet remplace la validation par semaine. Toute semaine
-- terminée compte comme réalisé ; actual_week ne marque plus qu'une semaine
-- saisie (validated_at n'est plus lu ni écrit).

alter table project add column actual_checked_until date;

-- Reprise : vendredi de la dernière semaine validée de chaque projet.
update project p set actual_checked_until = v.last_week + 4
from (
  select project_id, max(week_start) as last_week from actual_week
  where validated_at is not null group by project_id
) v
where v.project_id = p.id;
