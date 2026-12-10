-- Mode de répartition choisi par ligne de charge (prestation × rôle), versionné
-- avec le plan (SPEC §4.2). Vide : le mode du rôle dans le projet (project_role).
alter table load_line add column strategy text
  check (strategy in ('uniform', 'asap', 'availability', 'weekly'));
