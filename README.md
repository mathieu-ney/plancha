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
npm run perf        # appli compilée + banc de mesure des calendriers (docs/PERF.md)
```

## Organisation du code

- `src/domain/` : règles de calcul pures (dates, fériés, sprints, phases…), testées avec Vitest.
- `src/data/` : accès aux données (voir ci-dessous).
- `src/screens/` : un fichier par écran ; `src/ui/` : composants et utilitaires d'interface.

## Base de données

- `supabase/migrations/*.sql` : schéma, en SQL PostgreSQL standard. Appliquées automatiquement au démarrage par PGlite (dans l'ordre des noms de fichier, suivi dans le schéma technique `plancha_local`). Nommage : `AAAAMMJJHHMMSS_description.sql`. PGlite embarque une version de PostgreSQL plus récente que Supabase (17, cf. `supabase/config.jsonc`) : n'utiliser que du SQL compatible PostgreSQL 17.
- `supabase/seed.sql` : données fictives de démonstration, **jamais** en production.
- `src/db/` : client PGlite et exécution des migrations.
- `src/data/` : couche d'accès aux données, **seul point d'entrée des écrans**. Au passage à Supabase, les écrans ne changent pas : cette couche change et des fonctions serveur s'y ajoutent (voir plus bas).

## Déploiement sur Supabase (plus tard)

Les mêmes migrations seront appliquées avec la CLI Supabase (`supabase link`, `supabase db push`) ; `src/lib/supabase.ts` et `.env.example` sont prêts pour le client. À prévoir avant toute mise en ligne :

- authentification Supabase (inscriptions désactivées) ;
- Row Level Security activée sur toutes les tables ;
- accès aux données selon l'architecture retenue ci-dessous. Une simple réécriture de `src/data/` avec supabase-js ne suffit pas : depuis le navigateur, le client Supabase n'exécute ni SQL libre ni transaction de plusieurs requêtes, et chaque requête deviendrait un aller-retour réseau ;
- hébergement du front (site statique : `npm run build` → `dist`, sur un CDN : Cloudflare Pages, Netlify ou Vercel) ;
- base Supabase en région Paris (latence), après validation RGPD pour y héberger des noms de personnes ;
- retrait du verrou « un seul onglet », propre à PGlite.

### Architecture des données retenue (décidée le 16/12/2026)

**Projet chargé en mémoire, chaque saisie affichée tout de suite puis envoyée au serveur en un seul appel.**

- **Lecture** : un seul appel charge tout le projet (quelques milliers de lignes) ; tous les calculs se font dans le navigateur, comme en local.
- **Écriture** : chaque action (saisie d'une case, collage, affectation, congé…) est une commande. Elle s'applique aussitôt à l'état en mémoire, donc s'affiche sans attendre, puis part au serveur en un seul appel. Si le serveur la refuse, l'affichage revient en arrière avec un message.
- **Côté serveur** : une fonction Supabase (Edge Function, ou fonction PostgreSQL) exécute la commande dans une transaction, à côté de la base, et la revalide avec les mêmes règles que le navigateur (code TypeScript partagé de `src/domain`).
- **Plusieurs utilisateurs** : le temps réel Supabase met à jour l'état des autres écrans ouverts sur le même projet.
- **Écartées** : les lectures requête par requête depuis le navigateur (trop d'allers-retours) ; la copie locale de la base synchronisée en continu (local-first, par exemple Electric), plus rapide encore mais bien plus complexe, à reconsidérer seulement si le travail à plusieurs en temps réel devient central.

Déjà en place en local ([plan d'amélioration des performances](docs/PERF.md), lots C et D) : les règles d'écriture en code pur dans `src/domain`, et les calendriers sur un état du projet en mémoire avec saisie immédiate ([projectStore.ts](src/data/projectStore.ts)). À l'hébergement, il ne restera qu'à remplacer l'enregistrement dans PGlite (`persist`) par l'appel au serveur.

## Licence

Code publié sous [licence MIT](LICENSE), © 2026 Mathieu Ney.
