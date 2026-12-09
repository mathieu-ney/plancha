-- Réalisé : une semaine d'une personne peut être saisie sans être encore validée.
-- Ligne actual_week présente : le réalisé de la semaine est saisi (actual_load fait foi,
-- même à 0) ; validated_at renseigné : la semaine est validée (décision 5) ; validated_at
-- vide : saisie en cours ou semaine rouverte. Pas de ligne : la semaine affiche la
-- suggestion issue du staffing.
alter table actual_week alter column validated_at drop not null;
alter table actual_week alter column validated_at drop default;
