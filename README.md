# PlanCha

**PlanCha** (dépôt `plan-charge-web`) : application de gestion de plan de charge et de calcul de rentabilité, paramétrable pour être réutilisée sur plusieurs projets.

**Stack :** React + TypeScript (Vite) · PostgreSQL — [PGlite](https://pglite.dev) en local, Supabase au déploiement (plus tard).

## Démarrage (100 % local)

Aucun Docker, aucun droit administrateur : la base PostgreSQL tourne dans le navigateur (PGlite) et ses données sont conservées dans IndexedDB.

```bash
npm install
npm run dev
```

En mode dev, le bouton **« ↺ Données de démo »** (en haut à droite) efface la base locale, rejoue les migrations et charge `supabase/seed.sql`.

```bash
npm test            # tests unitaires des règles de calcul (src/domain)
npm run check:sql   # rejoue migrations + seed sur une base PGlite en mémoire
```

## Organisation du code

- `src/domain/` : règles de calcul pures (dates, fériés, sprints, phases…), testées avec Vitest.
- `src/data/` : accès aux données (voir ci-dessous).
- `src/screens/` : un fichier par écran ; `src/ui/` : composants et utilitaires d'interface.

## Base de données

- `supabase/migrations/*.sql` : schéma, en SQL PostgreSQL standard. Appliquées automatiquement au démarrage par PGlite (dans l'ordre des noms de fichier, suivi dans le schéma technique `plancha_local`). Nommage : `AAAAMMJJHHMMSS_description.sql`. PGlite embarque une version de PostgreSQL plus récente que Supabase (17, cf. `supabase/config.jsonc`) : n'utiliser que du SQL compatible PostgreSQL 17.
- `supabase/seed.sql` : données fictives de démonstration, **jamais** en production.
- `src/db/` : client PGlite et exécution des migrations.
- `src/data/` : couche d'accès aux données, **seul point d'entrée des écrans**. Au passage à Supabase, seule cette couche change.

## Déploiement sur Supabase (plus tard)

Les mêmes migrations seront appliquées avec la CLI Supabase (`supabase link`, `supabase db push`) ; `src/lib/supabase.ts` et `.env.example` sont prêts pour le client. À prévoir avant toute mise en ligne :

- authentification Supabase (inscriptions désactivées) ;
- Row Level Security activée sur toutes les tables ;
- réécriture de `src/data/` avec supabase-js ;
- hébergement du front (site statique : `npm run build` → `dist`).
