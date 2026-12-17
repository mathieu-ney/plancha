# Performances des calendriers — spécifications des lots A à D

Complète [PERF.md](PERF.md) (objectifs, banc de mesure, chiffres de départ). Chaque lot se suffit à lui-même : on peut le reprendre dans une nouvelle session à partir de ce document.

## Règles communes à tous les lots

- **Un lot à la fois**, présenté à l'utilisateur avec les mesures avant / après, puis commité ; on ne commence pas le suivant sans son accord.
- **Aucun changement de comportement** visible hors vitesse : mêmes écrans, mêmes règles, mêmes messages. En cas de doute sur une règle, la [SPEC](SPEC.md) fait foi.
- **Mesurer dans les mêmes conditions** avant et après : `npm run perf` (appli compilée, <http://localhost:4174>), fenêtre 1500 × 900, onglet au premier plan, `await planchaPerf.run()` ; reporter le tableau dans la section Résultats de PERF.md (une nouvelle sous-section datée par lot). Mesurer **dans une origine isolée** (localhost:4174, ou `http://[::1]:5175` en dev) : ne jamais recharger les données de démo dans la base locale de l'utilisateur (localhost:5173 / 5175) sans son accord.
- **Vérifications** avant de présenter : `npm test`, `npx tsc -b`, `npm run lint` (3 avertissements existaient déjà avant le lot 0), `npm run build`, `npm run check:sql`, et un essai manuel des interactions touchées (saisie, collage, Ctrl + Z, sélection, congés « C »).
- Console : importer les modules via `import('/src/data/index.ts')` en dev ; importer directement `/src/db/client.ts` crée une seconde base qui reste bloquée (« ouvert ailleurs »).
- Répondre et documenter en français.

## Diagnostic (16/12/2026)

Mesuré sur le code au commit `4d99f9c`. Les causes, par ordre d'importance :

1. **Chaque calendrier est un seul gros composant** (`StaffingView` dans [StaffingScreen.tsx](../src/screens/StaffingScreen.tsx), `PlanCalendar` dans [PlanCalendar.tsx](../src/screens/PlanCalendar.tsx)). La sélection (`useGridSelection`, [gridSelection.ts](../src/ui/gridSelection.ts)), la case en saisie (`editing`) et le rectangle de cliquer-glisser (`marquee`, mis à jour à chaque `mousemove`) y sont des états : toute interaction redessine toutes les cases (≈ 0,1 à 0,3 ms par case).
2. **Travail par case trop lourd** :
   - `fmtNum` ([calendarUtils.ts](../src/ui/calendarUtils.ts)) crée un `Intl.NumberFormat` à chaque appel (23 µs contre 0,5 µs avec un formateur partagé). Même défaut : `fmtNum` / `fmtPct` de PlanScreen.tsx, `fmtDays` / `fmtEur` d'[actions.ts](../src/ui/actions.ts), `fmtQ` de staffing.ts et allocation.ts, `fmtQa` d'actuals.ts, paste.ts ligne ~153.
   - L'infobulle (`title`, plusieurs lignes) est construite pour chaque case à chaque rendu.
   - Classes du jour (`dayClass` → `isoDow`), `mondayOf` (`weekStateOf`) : dates reparsées pour chaque case.
3. **Rechargement global après chaque écriture** : `notifyChange()` ([events.ts](../src/data/events.ts)) relance tous les `useQuery` ([hooks.ts](../src/ui/hooks.ts)) : paramètres, prestations, fériés, staffing complet, liste des projets (App.tsx). Les objets sont neufs, donc tous les `useMemo` repartent. Le `Set` des fériés est même recréé à chaque rendu de l'écran parent (`holidaySet(...)` dans `StaffingScreen` et `PlanScreen`), ce qui invalide `projectDays`, `buckets` et relance les mesures de `useDayLines` ([calendar.tsx](../src/ui/calendar.tsx)).
4. **Écriture d'une case = rechargement de tout le modèle** : `setStaffedCell` ([staffing.ts](../src/data/staffing.ts)) appelle `StaffingModel.load` (≈ 15 requêtes, tout le projet) pour une case ; même principe côté plan (`applyPlannedCell`, allocation.ts) et réalisé (actuals.ts).
5. **Mesures de mise en page forcées** : `useFitWeeks` (calendarUtils.ts) s'exécute dans un `useLayoutEffect` sans dépendances, donc à chaque rendu (lecture de `offsetLeft` / `offsetWidth`).
6. **Échelles Sprint / Mois / Phases** : `sumOver` (StaffingScreen.tsx) filtre tous les jours du projet pour chaque case.
7. **Plan de charge** : calculs non mémorisés et quadratiques refaits à chaque rendu (`visibleResources`, `prestaGroups` qui parcourent `cal.loads` par ressource et par prestation, `weekTotals` pour la version et la version comparée, `pendingPairs`). `PlanScreen` recalcule aussi `buildPlanTable` (version + comparée) à chaque rendu, même en vue Calendrier.
8. PGlite tourne dans le fil de l'interface (non traité : PGlite disparaît à l'hébergement).

---

## Lot A — Gains rapides (fait le 16/12/2026, résultats dans PERF.md)

**But** : diviser par 2 à 3 le coût de chaque rendu sans toucher à la structure. Risque faible.

**Travaux**

1. **Formateurs partagés** : un module (ex. `src/domain/format.ts`) exporte des `Intl.NumberFormat` créés une fois (2 décimales, 1 décimale, euros) et les fonctions `fmtNum`, `fmtDays`, `fmtEur`, `fmtPct`, `fmtQ`. Remplacer toutes les créations à la volée listées au diagnostic 2. Même affichage au caractère près.
2. **Fériés stables** : `useMemo` sur `holidaySet(...)` dans `StaffingScreen` et `PlanScreen` (dépendances : dates du projet, `overrides`).
3. **Infos des jours de la fenêtre calculées une fois** : un `useMemo` par calendrier sur `days` qui donne, pour chaque date, sa classe (`dayClass`), son lundi, `isPast`, férié, `fmtShort`. Les cases lisent ce tableau au lieu de recalculer. Idem pour le lundi dans `weekStateOf`.
4. **Rectangle de sélection hors du rendu de la grille** : `marquee` sort de l'état de `useGridSelection`. Le rectangle (`SelectionBar` / grid.tsx l. ~30) devient un petit composant qui s'abonne à un mini-store, ou est positionné directement en DOM via une ref. Un `mousemove` ne doit plus redessiner la grille. Garder la sélection « libre » (`startFree`) identique.
5. **Agrégats Sprint / Mois / Phases pré-calculés** : remplacer `sumOver` par des totaux calculés une fois par `model` et par `buckets` (Map `clé de ligne|période → total`), y compris dans `groupCells` et `StaffingDetail` s'il utilise le même principe.
6. **`useFitWeeks`** : recalculer seulement au montage, au changement de `days.length` / d'échelle / de lignes affichées, et sur `ResizeObserver` ; plus à chaque rendu.
7. **Plan de charge** : mémoriser `visibleResources` (Set des ressources chargées, calculé une fois depuis `cal.loads`), `prestaGroups` (index `prestation → ressources` par fenêtre), `weekTotals` (dépend de `days`, `grouping`, `cal`), `pendingPairs`. Dans `PlanScreen`, mémoriser `buildPlanTable` et `planned`.

**Critères d'acceptation** : mêmes affichages (vérifier visuellement les deux calendriers, par rôle et par prestation, aux quatre échelles) ; tests verts ; gain mesuré sur toutes les lignes du tableau de PERF.md, en particulier cliquer-glisser (cible intermédiaire : < 50 ms par pas par rôle).

---

## Lot B — Rendu ligne par ligne (fait le 16/12/2026, résultats dans PERF.md)

**But** : qu'un clic, une flèche ou un cliquer-glisser ne redessine que les lignes concernées. Cible : interactions < 50 ms quelle que soit la taille, cliquer-glisser < 16 ms par pas.

**Travaux**

1. **Lignes en composants mémorisés** (`React.memo`) dans les deux calendriers : ligne de personne, ligne de ressource générique « à pourvoir », ligne de groupe (rôle, phase, prestation), ligne Réalisé ; dans PlanCalendar, ligne de ressource. Leurs props doivent être stables : données du modèle (objets mémorisés), infos des jours (lot A), callbacks stables (`useCallback` ou un objet d'actions unique mémorisé), et seulement l'état propre à la ligne (est-elle en saisie, sa part de sélection).
2. **Sélection dans un store externe** : `useGridSelection` garde son API publique (`isSelected`, `edges`, `isActive`, `cellDown`, `cellEnter`, `selectRow`, `selectCol`, `selectCols`, `selectRange`, `selectWholeRows`, `navKey`, `clear`, `cells`, `startFree`, `wrapRef`) mais l'état vit dans un petit store (classe + `useSyncExternalStore`). Chaque ligne s'abonne avec un sélecteur qui ne renvoie que ses classes de sélection (chaîne par case, ou empreinte de ligne) : elle ne se redessine que si sa sélection change. `useGridClipboard`, `SelectionBar` (somme, nombre de cases) et Ctrl + Z doivent continuer à fonctionner à l'identique.
3. **Case en saisie** : l'identifiant de la case en saisie vit dans le même store (ou un état passé à la seule ligne concernée) ; ouvrir / fermer la saisie ne redessine que cette ligne.
4. **Infobulles au survol** : ne plus calculer `title` dans le rendu. Un seul gestionnaire `mouseover` délégué sur `.cal-wrap` calcule le texte de la case survolée (mêmes lignes qu'aujourd'hui) et le pose sur la case (attribut `title`) ou dans une infobulle maison.
5. Vérifier avec le banc que « par prestation » (5 310 cases) a les mêmes temps d'interaction que « par rôle ».

**Option, seulement si les cibles ne sont pas atteintes** : React Compiler (babel-plugin-react-compiler), puis virtualisation verticale des lignes en vue « par prestation ». Ne pas les faire par défaut.

**Critères d'acceptation** : toutes les interactions de la SPEC §4.6 (cliquer-glisser, Maj + clic, Ctrl + clic, Maj + flèches, Ctrl + A, clic sur en-têtes de ligne / colonne / période, Échap, copier-coller, Suppr, Retour arrière, semaine type, « C ») et la saisie au clavier (flèches qui enregistrent et passent à la case voisine) se comportent comme avant ; cibles atteintes sur le banc.

---

## Lot C — Règles d'écriture en code pur (fait le 17/12/2026, résultats dans PERF.md)

**But** : sortir la logique métier des écritures de la couche SQL, pour pouvoir l'exécuter dans le navigateur (saisie immédiate, lot D) et plus tard sur le serveur (hébergement). Aucun effet visible.

**Travaux**

1. Extraire la classe `StaffingModel` de [staffing.ts](../src/data/staffing.ts) vers `src/domain/` (ex. `staffingModel.ts`) : elle se construit à partir de données en mémoire (le type renvoyé par `loadData` + membres, prestations, phases, fériés), ne connaît ni SQL ni `Transaction`, et produit des changements (lignes à supprimer / insérer, par `personne|date`) au lieu de `flush(tx)`. Même chose pour la logique en mémoire du plan (`applyPlannedCell`, collage, absences dans [allocation.ts](../src/data/allocation.ts)) et du réalisé ([actuals.ts](../src/data/actuals.ts) : saisie d'un jour, collage, retour au staffing, matérialisation d'une semaine).
2. Chaque action utilisateur devient une **commande pure** : `(état du projet, commande) → { changements, message, manquants, instantané pour Ctrl + Z }`. Liste à couvrir : `setStaffedCell`, `staffPeriod`, `assignGeneric`, `pasteStaffedCells`, `setStaffedLeave`, `moveLeaveLoad`, restaurations ; `setActualDay`, `pasteActualCells`, `resetWeekToStaffing`, `restoreActualCells` ; `setPlannedCell`, `addGenericResourceWithCell`, `pastePlannedCells`, `setPlannedAbsences`, `restorePlannedCells`. La répartition automatique (`spread*`) est déjà dans src/domain/allocation.ts : la laisser telle quelle.
3. La couche `src/data` ne fait plus que : charger l'état → appliquer la commande pure → écrire les changements dans une transaction. Les signatures exposées aux écrans ne changent pas.
4. Tests Vitest sur les commandes pures, en reprenant les cas des tests existants ([staffing.test.ts](../src/domain/staffing.test.ts), allocation.test.ts, actuals.test.ts, paste.test.ts) et les règles de la SPEC (imputation : d'abord le reste à pourvoir du jour, puis la prestation qui manque le plus ; congés ; frontière réalisé / staffing ; plafond de 1 j par jour ; pas de 0,25 j).

**Critères d'acceptation** : comportement identique (essai manuel de chaque commande sur la démo) ; tests verts, nouveaux tests sur chaque commande ; aucune perte de performance au banc.

---

## Lot D — Projet en mémoire et saisie immédiate (fait le 17/12/2026, résultats dans PERF.md)

**But** : la valeur saisie s'affiche tout de suite et l'écran ne se fige plus après une écriture. C'est la moitié navigateur de l'architecture d'hébergement retenue (README).

**Travaux**

1. **État du projet en mémoire** : un store par projet ouvert (`src/data/projectStore.ts` ou équivalent, derrière la couche `src/data`), chargé en une fois : paramètres, prestations, fériés, données du staffing (y compris réalisé, semaines, congés, charge ailleurs), versions et plan détaillé de la version affichée et de la version comparée. Les calendriers et leurs écrans lisent ce store via des sélecteurs (`useSyncExternalStore`), et non plus via une chaîne de `useQuery`.
2. **Écritures optimistes** : une action applique la commande pure du lot C au store (affichage immédiat, avec le message d'imputation), puis enregistre les changements dans PGlite en arrière-plan. En cas d'erreur : retour à l'état d'avant, message d'erreur (`showToast`). Les écritures d'un même projet sont mises en file pour garder l'ordre. L'état « Enregistrement… » du Staffing reflète la file.
3. **Fin du rechargement global** : les écritures faites par le store ne déclenchent plus `notifyChange()` pour les écrans qui lisent le store. Garder `notifyChange` (ou des sujets ciblés : `settings`, `versions`, `referential`) pour les changements de structure et pour les autres écrans (Synthèses, Paramètres, Référentiel), qui se rechargent à l'ouverture ou sur leur sujet.
4. **Ctrl + Z** : les instantanés restent fournis par les commandes ; l'annulation passe aussi par le store (immédiate).
5. **Répartition automatique, nouvelle version, enregistrement de version, données de démo** : restent des opérations « attendues » (écriture puis rechargement du store), sans optimisme.
6. Préparer l'hébergement : l'enregistrement en arrière-plan passe par une seule fonction `persist(projectId, commande, changements)` ; à l'hébergement, elle deviendra l'appel au serveur (Edge Function ou fonction PostgreSQL qui rejoue la commande avec le même code de `src/domain`).

**Critères d'acceptation** : « Saisie + Entrée : valeur affichée » < 50 ms au banc sur les quatre calendriers ; plus de rechargement après une écriture de case ; données identiques après rechargement de la page (ce qui est affiché est bien ce qui est enregistré) ; erreurs d'écriture correctement annulées (tester en forçant une erreur, ex. saisie sur une semaine passée validée).

---

## À l'hébergement (pas avant)

Voir le README, « Déploiement sur Supabase » : un appel charge le projet ; chaque commande part au serveur en un seul appel et y est rejouée en transaction avec le code partagé de `src/domain` ; temps réel Supabase pour les autres écrans ; région Paris, validation RGPD ; retrait du verrou « un seul onglet ».
