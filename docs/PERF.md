# Performances des calendriers — plan et banc de mesure

Objectif : une utilisation très rapide des calendriers du **Plan de charge** et du **Staffing**, dès maintenant (base locale PGlite) et après l'hébergement (architecture retenue dans le [README](../README.md#architecture-des-données-retenue-décidée-le-16122026)).

## Objectifs chiffrés

| Interaction | Cible |
|---|---|
| Toute interaction (semaine suivante, clic, flèche, changement d'échelle) | < 50 ms |
| Cliquer-glisser, par pas | < 16 ms (une image) |
| Saisie + Entrée | valeur affichée tout de suite (< 50 ms), quel que soit le temps d'enregistrement |

## Plan d'action (avant l'hébergement)

Un lot à la fois, présenté avec les mesures avant / après. Aucun changement de comportement, hors vitesse. **Spécifications détaillées de chaque lot, diagnostic et règles communes : [PERF-LOTS.md](PERF-LOTS.md).**

| Lot | Contenu | État |
|---|---|---|
| 0 — Banc de mesure | Projet de démo volumineux, scénarios rejouables, mesure sur l'appli compilée, chiffres de départ (ce document) | fait |
| A — Gains rapides | Formateur de nombres partagé ; fériés et infos de chaque jour calculés une fois ; rectangle de sélection sans redessiner la grille ; totaux Sprint / Mois / Phases pré-calculés ; largeur recalculée au redimensionnement seulement | fait |
| B — Rendu ligne par ligne | Lignes en composants mémorisés ; sélection et saisie dans un petit état commun écouté par ligne ; infobulles calculées au survol | fait |
| C — Règles d'écriture en code pur | Imputation, congés, collages, affectation, réalisé, retouches du plan : sortis de `src/data` vers `src/domain`, testés ; la couche de données lit, applique, écrit la différence | fait |
| D — Projet en mémoire, saisie immédiate | Projet chargé une fois ; chaque saisie appliquée tout de suite puis enregistrée en arrière-plan (retour arrière si erreur) ; fin du rechargement global après chaque écriture | fait |

Écarté : PGlite dans un Web Worker (PGlite disparaît à l'hébergement).

## Banc de mesure

### Projet de démo volumineux

**Programme Atlas (démo volumineuse)**, chargé avec les données de démo (`supabase/seed.sql` + `resetWithDemoData`) : 16 mois, 22 personnes dédiées (aucune charge « ailleurs » ajoutée aux autres projets de démo), 15 prestations, 27 ressources génériques. Environ 5 300 lignes de plan, 4 700 de staffing (≈ 440 j encore à pourvoir), 2 600 de réalisé ; V1 enregistrée (référence du staffing) et brouillon V2 modifiable. Le rechargement des données de démo passe ainsi d'environ 1 s à 7 s.

### Lancer les mesures

- **Appli compilée (chiffres de référence)** : `npm run perf` (build en mode « perf » dans `dist-perf/`, servi sur <http://localhost:4174>). Cette adresse a sa propre base locale : y charger les données de démo (↺) une première fois.
- **Mode développement** : `npm run dev`. Plus lent (React de développement, double rendu de StrictMode) : utile pour comparer avant / après dans les mêmes conditions, pas comme valeur absolue.

Puis, dans la console du navigateur :

```js
await planchaPerf.run()            // 5 mesures par scénario ; { repeat: 10 } pour plus
planchaPerf.hud()                  // badge : durée des vraies interactions (clic, frappe)
```

Fenêtre de **1500 × 900** pour comparer les campagnes (le nombre de semaines affichées dépend de la largeur), onglet visible au premier plan. Le banc (`src/dev/perf.ts`) n'est chargé qu'en développement et dans le build « perf », jamais dans le build de production.

### Scénarios

Sur les quatre calendriers du projet volumineux (Staffing et Plan de charge, par rôle et par prestation), échelle Jour, fenêtre sur la semaine en cours :

| Scénario | Ce qui est mesuré |
|---|---|
| Ouvrir le calendrier | De la navigation jusqu'à l'écran chargé et stable |
| Semaine suivante / précédente | Flèches du clavier |
| Clic sur une case | Sélection (appui) puis ouverture de la saisie (clic) |
| Flèche dans la grille | Déplacement de la case active |
| Cliquer-glisser (par pas) | Une case de plus dans la sélection + mouvement de la souris |
| Échelle Jour ↔ Mois | Staffing par rôle seulement |
| Saisie + Entrée | Jusqu'à la valeur affichée, puis jusqu'à l'écran stable (écriture et rechargement compris) |
| Rechargement après une écriture | Ce que déclenche toute écriture (notification « données modifiées »), sans rien modifier |

**Interactions** : temps de traitement, de l'événement jusqu'à l'écran prêt à être affiché (gestionnaires, rendu React, effets, mise en page) ; la peinture n'est pas comptée. **Saisie, ouverture, rechargement** : temps réel écoulé. Médiane et maximum ; la première mesure d'une série, qui chauffe le code, n'est pas gardée.

Les saisies modifient une case chargée du projet volumineux (passage à 0,25 j puis retour à sa valeur) : la répartition entre prestations peut légèrement bouger d'une campagne à l'autre ; le rechargement des données de démo la remet à zéro.

## Résultats

### Point de départ — 16/12/2026 (avant le lot A)

Appli compilée (`npm run perf`), 1500 × 900, médiane (max) en ms. Mesuré avec la fenêtre de l'application en arrière-plan : les écarts d'une campagne à l'autre atteignent ±30 % sur les plus longues mesures.

| Scénario | Staffing · par rôle (1 020 cases) | Staffing · par prestation (5 310 cases) | Plan · par rôle (810 cases) | Plan · par prestation (1 050 cases) |
|---|---|---|---|---|
| Ouvrir le calendrier | 411 (568) | 1 382 (1 439) | 642 (642) | 762 (802) |
| Semaine suivante / précédente | 156 (158) | 710 (741) | 213 (252) | 310 (316) |
| Clic sur une case | 189 (214) | 850 (944) | 283 (316) | 428 (686) |
| Flèche dans la grille | 94 (161) | 471 (646) | 99 (113) | 177 (188) |
| Cliquer-glisser (par pas) | 99 (119) | 502 (738) | 118 (181) | 191 (242) |
| Échelle Jour → Mois | 93 (154) | — | — | — |
| Échelle Mois → Jour | 161 (187) | — | — | — |
| Saisie + Entrée : valeur affichée | 614 (871) | 1 788 (2 536) | 431 (473) | 714 (1 067) |
| Saisie + Entrée : écran stable | 614 (871) | 1 789 (2 537) | 431 (473) | 714 (1 071) |
| Rechargement après une écriture | 243 (252) | 441 (566) | 224 (324) | 263 (380) |

Lecture : toutes les interactions sont de 3 à 30 fois au-dessus de la cible ; « par prestation » coûte en proportion du nombre de cases, ce qui confirme que tout le calendrier est redessiné à chaque interaction. La valeur saisie n'apparaît qu'une fois l'écriture et le rechargement terminés.

### Lot A — 16/12/2026

Appli compilée en mode « perf », 1500 × 900, médiane en ms, **avant → après**. Pour comparer dans les mêmes conditions, les deux versions (commit `623153d` et lot A) ont été compilées puis mesurées l'une après l'autre, le même jour, sur la même origine (même base, <http://localhost:4174>), le volet du navigateur visible. Les chiffres « avant » diffèrent un peu du point de départ ci-dessus (autre moment, autres conditions de la machine) : seule la comparaison avant / après de ce tableau fait foi.

| Scénario | Staffing · par rôle | Staffing · par prestation | Plan · par rôle | Plan · par prestation |
|---|---|---|---|---|
| Ouvrir le calendrier | 711 → 756 | 1 672 → 914 | 886 → 399 | 1 102 → 480 |
| Semaine suivante / précédente | 202 → 94 | 987 → 269 | 266 → 48 | 378 → 78 |
| Clic sur une case | 256 → 60 | 1 052 → 175 | 331 → 22 | 698 → 38 |
| Flèche dans la grille | 131 → 18 | 700 → 106 | 164 → 10 | 201 → 14 |
| Cliquer-glisser (par pas) | 135 → 27 | 568 → 66 | 170 → 12 | 261 → 16 |
| Échelle Jour → Mois | 131 → 61 | — | — | — |
| Échelle Mois → Jour | 246 → 143 | — | — | — |
| Saisie + Entrée : valeur affichée | 693 → 682 | 2 255 → 914 | 566 → 280 | 755 → 263 |
| Saisie + Entrée : écran stable | 697 → 686 | 2 265 → 921 | 569 → 289 | 758 → 275 |
| Rechargement après une écriture | 269 → 246 | 471 → 291 | 259 → 250 | 379 → 198 |

Maxima après le lot (même ordre de colonnes) : cliquer-glisser 38 / 195 / 20 / 32 ; clic 67 / 287 / 28 / 46 ; semaine suivante 111 / 397 / 56 / 94.

Lecture :

- **Interactions divisées par 3 à 15** ; le cliquer-glisser par rôle passe sous la cible intermédiaire de 50 ms (27 ms au Staffing, 12 ms au Plan de charge), et toutes les interactions du Plan de charge sont sous 50 ms sauf la semaine suivante par prestation (78 ms).
- Gains principaux : le formateur de nombres partagé (chaque case formatait avec un `Intl.NumberFormat` neuf) et le rectangle de sélection sorti du rendu (un mouvement de souris ne redessine plus la grille). Le Plan de charge gagne aussi à ne plus refaire ses calculs quadratiques (ressources chargées, totaux par semaine) ni les tableaux de version à chaque rendu.
- Restent au-dessus des cibles : le Staffing par prestation (semaine suivante 269 ms, clic 175 ms, flèche 106 ms, cliquer-glisser 66 ms par pas) et la semaine suivante du Staffing par rôle (94 ms) : tout le calendrier est encore redessiné à chaque interaction (lot B). La saisie et le rechargement dépendent surtout de l'écriture et du rechargement global (lots C et D) ; l'ouverture du Staffing par rôle ne bouge pas (écart dans le bruit de mesure).
- Affichage identique : le HTML des calendriers (cases, classes, infobulles, en-têtes et barre d'outils) a été comparé ligne à ligne entre les deux versions, sur la même base : Staffing par rôle et par prestation aux quatre échelles, Plan de charge par rôle et par prestation ; aucune différence.

### Lot B — 16/12/2026

Mêmes conditions que pour le lot A : appli compilée en mode « perf », 1500 × 900, médiane en ms, **avant → après**. Les deux versions (commit `4950bac`, lot A, et lot B) ont été mesurées l'une après l'autre sur la même origine, le volet du navigateur visible ; le lot B a été mesuré deux fois (avant et après la mesure du lot A), le tableau donne la seconde mesure.

| Scénario | Staffing · par rôle | Staffing · par prestation | Plan · par rôle | Plan · par prestation |
|---|---|---|---|---|
| Ouvrir le calendrier | 921 → 611 | 804 → 1 494 | 361 → 360 | 661 → 389 |
| Semaine suivante / précédente | 89 → 66 | 246 → 268 | 41 → 31 | 64 → 42 |
| Clic sur une case | 67 → 9 | 106 → 29 | 24 → 6 | 64 → 9 |
| Flèche dans la grille | 19 → 4 | 43 → 1 | 7 → 1 | 24 → 3 |
| Cliquer-glisser (par pas) | 26 → 5 | 65 → 16 | 11 → 4 | 26 → 5 |
| Échelle Jour → Mois | 62 → 70 | — | — | — |
| Échelle Mois → Jour | 123 → 110 | — | — | — |
| Saisie + Entrée : valeur affichée | 444 → 923 | 817 → 835 | 270 → 246 | 500 → 227 |
| Saisie + Entrée : écran stable | 452 → 936 | 824 → 842 | 271 → 252 | 510 → 240 |
| Rechargement après une écriture | 223 → 444 | 247 → 256 | 209 → 209 | 437 → 186 |

Maxima après le lot (même ordre de colonnes) : cliquer-glisser 19 / 89 / 15 / 23 ; clic 11 / 29 / 8 / 70 ; flèche 4 / 1 / 2 / 4.

Lecture :

- **Clic, flèche et cliquer-glisser : cibles atteintes partout**, et « par prestation » rejoint « par rôle » : clic de 6 à 29 ms (cible 50), flèche de 1 à 4 ms, cliquer-glisser de 4 à 16 ms par pas en médiane (cible 16). Ces trois chiffres sont stables d'une mesure à l'autre (première mesure du lot B : clic 8 / 22 / 8 / 7, cliquer-glisser 4 / 14 / 3 / 5).
- Gains : seule la ligne dont la sélection ou la saisie change est redessinée (sélection dans un petit état commun, lignes mémorisées) ; les infobulles ne sont plus calculées pour 5 000 cases à chaque rendu, mais pour la seule case survolée.
- **Reste au-dessus de la cible : la semaine suivante du Staffing** (66 ms par rôle, 268 ms par prestation). Changer de semaine change toutes les cases : chaque ligne doit être redessinée, la mémorisation n'y peut rien. Seule la virtualisation des lignes (option du lot B, non faite) réduirait ce temps.
- Ouverture, saisie et rechargement : écarts dans le bruit de mesure, qui est fort sur ces scénarios (la première mesure du lot B donnait, au Staffing par rôle, ouverture 373 ms, saisie 519 ms, rechargement 302 ms ; par prestation, ouverture 1 061 ms). Ils dépendent de l'écriture et du rechargement global (lots C et D).
- Affichage identique : HTML des calendriers comparé ligne à ligne entre lot A et lot B (Staffing par rôle et par prestation aux quatre échelles, Plan de charge par rôle et par prestation), infobulles des cases comparées après survol de chaque case (7 803 infobulles) ; aucune différence.

### Lot C — 17/12/2026

Règles d'écriture sorties de `src/data` vers trois modules en code pur, testés : [staffingModel.ts](../src/domain/staffingModel.ts) (saisie, période, affectation, collage, congés, « Déplacer… », annulations), [planEdit.ts](../src/domain/planEdit.ts) (saisie du plan, nouvelle ressource générique, collage, congés, annulation) et [actualEdit.ts](../src/domain/actualEdit.ts) (saisie et collage du réalisé, retour au staffing, annulation). Chaque commande prend l'état utile et renvoie les changements, le message, les manquants et l'instantané pour Ctrl + Z ; la couche de données charge cet état, applique la commande et écrit les changements dans la même transaction. Signatures des écrans inchangées ; répartition automatique (`spread*`) inchangée.

Mesure dans les mêmes conditions que les lots A et B (appli compilée en mode « perf », 1500 × 900, médiane en ms, **avant → après**) : commit `3d8831d` puis lot C, l'un après l'autre sur la même origine.

| Scénario | Staffing · par rôle | Staffing · par prestation | Plan · par rôle | Plan · par prestation |
|---|---|---|---|---|
| Ouvrir le calendrier | 432 → 363 | 616 → 656 | 336 → 246 | 306 → 312 |
| Semaine suivante / précédente | 41 → 55 | 155 → 162 | 49 → 32 | 39 → 42 |
| Clic sur une case | 10 → 10 | 32 → 41 | 11 → 6 | 10 → 8 |
| Flèche dans la grille | 1 → 1 | 1 → 1 | 1 → 1 | 3 → 3 |
| Cliquer-glisser (par pas) | 3 → 3 | 13 → 11 | 4 → 4 | 3 → 4 |
| Échelle Jour → Mois | 43 → 35 | — | — | — |
| Échelle Mois → Jour | 60 → 53 | — | — | — |
| Saisie + Entrée : valeur affichée | 513 → 440 | 579 → 576 | 228 → 211 | 213 → 226 |
| Saisie + Entrée : écran stable | 515 → 441 | 586 → 577 | 229 → 211 | 213 → 226 |
| Rechargement après une écriture | 311 → 247 | 272 → 239 | 194 → 212 | 183 → 206 |

Lecture :

- **Aucune perte au banc.** Le lot ne change que l'écriture : la saisie reste au même niveau (−73 ms, −3 ms, −17 ms, +13 ms selon la colonne). Les autres écarts, dans les deux sens, sont du bruit de mesure : ces scénarios ne passent pas par le code modifié.
- Le gain viendra au lot D : les commandes pures pourront s'appliquer tout de suite dans le navigateur, avant l'enregistrement.
- **Comportement identique**, vérifié de trois façons :
  - Le même scénario de 104 commandes, joué sur l'ancienne version puis sur le lot C dans une base de démo fraîche, donne les mêmes résultats. Il couvre chaque commande : saisie, période, affectation, collage (aperçu, filtre, Suppr), congés, « Déplacer… » sur des congés posés après coup, réalisé sur semaines proposées et saisies, retour au staffing, retouches et congés du plan, nouvelle ressource générique, annulations, refus (férié, semaine terminée, pas de 0,25 j, version enregistrée). Messages, manquants et écarts sont identiques, ainsi que les tables finales, comparées ligne à ligne (charge staffée, congés, réalisé, semaines saisies, charge planifiée, absences, états de répartition, ressources génériques). Seules différences : l'ordre des lignes dans les instantanés de Ctrl + Z, et le choix entre deux parts égales retirées par un congé. Ce choix départage par identifiant, tiré au hasard à chaque rechargement de la démo : deux passages du lot C diffèrent de la même façon entre eux.
  - Essai à la main des saisies, congés et Ctrl + Z au Staffing et au Plan de charge.
  - 32 nouveaux tests sur les commandes (135 tests au total).

### Lot D — 17/12/2026

Projet en mémoire : [projectStore.ts](../src/data/projectStore.ts) charge une fois paramètres, prestations, fériés, versions, staffing et, par version affichée, son contenu et son plan détaillé ; le Staffing et le Plan de charge les lisent par `useProjectData`. Chaque saisie (case, collage, congé, affectation, réalisé, Ctrl + Z) applique la commande du lot C à cet état, s'affiche aussitôt, puis s'enregistre en arrière-plan dans une file qui garde l'ordre ([writeQueue.ts](../src/data/writeQueue.ts)), par une seule fonction `persist` (le futur appel au serveur). En cas d'échec : message d'erreur et retour à l'état enregistré. Plus de rechargement global après une saisie ; répartition, versions, démo et autres écrans écrivent toujours en base puis rechargent. Au Staffing, une saisie ne redessine plus que les lignes qui changent, et le calcul lié au plan de référence n'est plus refait.

Mesure : lot C (`def03f0`) puis lot D, l'un après l'autre sur la même origine, fenêtre visible (1500 × 900, médiane en ms, **avant → après**). La machine était nettement plus lente qu'aux lots précédents (lot C à 928 ms au lieu de 440 pour la saisie au Staffing par rôle) : comparer les colonnes entre elles, pas avec les tableaux plus haut.

| Scénario | Staffing · par rôle | Staffing · par prestation | Plan · par rôle | Plan · par prestation |
|---|---|---|---|---|
| Ouvrir le calendrier | 898 → 266 | 2166 → 864 | 930 → 190 | 824 → 248 |
| Semaine suivante / précédente | 68 → 55 | 539 → 187 | 79 → 41 | 265 → 53 |
| Clic sur une case | 9 → 28 | 52 → 22 | 16 → 6 | 22 → 8 |
| Flèche dans la grille | 2 → 2 | 2 → 1 | 2 → 1 | 6 → 3 |
| Cliquer-glisser (par pas) | 7 → 7 | 44 → 11 | 13 → 4 | 12 → 6 |
| Échelle Jour → Mois | 62 → 77 | — | — | — |
| Échelle Mois → Jour | 107 → 101 | — | — | — |
| **Saisie + Entrée : valeur affichée** | **928 → 103** | **2086 → 105** | **699 → 39** | **519 → 34** |
| Saisie + Entrée : écran stable | 946 → 176 | 2106 → 270 | 709 → 71 | 532 → 69 |
| Rechargement après une écriture | 654 → 454 | 637 → 489 | 411 → 338 | 352 → 406 |

Lecture :

- **Saisie 5 à 20 fois plus rapide.** Le Plan de charge passe sous la cible de 50 ms. Le Staffing est à ~100 ms sur cette machine ralentie (54 ms lors d'un premier essai dans de bonnes conditions, avant les deux dernières optimisations) : cible pas encore prouvée au Staffing.
- « Rechargement après une écriture » mesure désormais un rechargement que la saisie ne déclenche plus (structure : répartition, version…).
- « Clic sur une case » au Staffing par rôle (9 → 28) : à revérifier dans de meilleures conditions, la case et la saisie ouverte ne passent pas par le code modifié.
- **Comportement identique**, vérifié :
  - Les scénarios du lot C (51 et 53 commandes), joués sur le lot C puis le lot D dans une base de démo fraîche, donnent les mêmes messages, manquants et tables finales ; seules différences, le départage aléatoire entre deux parts égales déjà relevé au lot C.
  - Échec forcé (`planchaPerf.failNextWrite()`) : la case affiche la saisie, puis le message d'erreur, puis revient à la valeur enregistrée.
  - Essai des saisies, congés « C », collage, Suppr, Retour arrière et Ctrl + Z au Staffing et au Plan de charge, puis rechargement de la page : grilles identiques case par case. Ce contrôle a révélé que PGlite ne recopie une écriture dans le stockage du navigateur qu'à la requête suivante ; l'enregistrement force maintenant cette copie.
  - 4 nouveaux tests sur la file d'enregistrement (139 tests au total).

### Lot D, suite : saisie au Staffing — 17/12/2026

Le Staffing restait au-dessus de la cible. Une instrumentation de la saisie a montré où partait le temps, et quatre corrections ont suivi :

- **Une seule ligne redessinée au lieu de toutes.** À l'échelle Jour, la vue des lignes recevait un tableau vide neuf à chaque calcul (`periods: []`) : toutes les lignes de personnes (171 en vue par prestation) se croyaient changées et se redessinaient. Tableau vide partagé ; une saisie ne redessine plus que la ligne touchée.
- **Modèle du calendrier mis à jour au lieu d'être recalculé** ([staffingViewModel.ts](../src/screens/staffingViewModel.ts)) : le projet en mémoire indique les lignes de staffing retirées et ajoutées ; le modèle (charge affichée, couverture, reste à pourvoir) ne refait que les journées et les ressources génériques touchées. Les empreintes des lignes non touchées sont reprises. Repli sur le calcul complet dès qu'autre chose change (réalisé, semaines saisies, rechargement).
- **Commande plus légère** ([staffingModel.ts](../src/domain/staffingModel.ts)) : le reste à pourvoir d'un jour ne parcourt plus toutes les lignes de staffing (index par date), et les index du staffing et du plan sont repris d'une commande à l'autre sur le même état (copie, jamais modifiés en place).
- **Moins de rendus** : les saisies ne passent plus par le compteur `saving` de l'écran (deux rendus complets de plus à chacune) ; « Enregistrement… » suit la file. Le regroupement par prestation n'est plus calculé en vue par rôle.

Correction au passage : avec `relaxedDurability` ([client.ts](../src/db/client.ts)), `db.syncToFs()` lance la recopie dans IndexedDB sans l'attendre ; un rechargement juste après la fin de la file pouvait perdre la dernière saisie (constaté en essai). La recopie est maintenant attendue, hors de la file (les saisies suivantes ne l'attendent pas), regroupée quand plusieurs saisies arrivent pendant qu'elle tourne, et « Enregistrement… » dure jusqu'à sa fin.

Mesure (même méthode, deux passages dans la même séance, machine lente et très variable ce jour-là : le Plan de charge, non modifié, y varie de 32 à 57 ms), médiane en ms, **lot D commité → suite** :

| Saisie + Entrée : valeur affichée | Staffing · par rôle | Staffing · par prestation | Plan · par rôle | Plan · par prestation |
|---|---|---|---|---|
| 1er passage | 101 → 28 | 172 → 55 | 57 → 40 | 54 → 49 |
| 2e passage | 143 → 77 | 173 → 68 | 47 → 37 | 54 → 55 |
| Écran stable (2e passage) | 259 → 204 | 345 → 205 | 85 → 60 | 104 → 106 |

Lecture :

- **Saisie au Staffing 2,5 à 4 fois plus rapide**, désormais au niveau du Plan de charge (qui était sous les 50 ms dans de bonnes conditions). Sur cette machine ralentie, le Staffing est autour de la cible : sous 50 ms par rôle au 1er passage, au-dessus au 2e.
- Ce qui reste, en vue par prestation : la commande et le gestionnaire de saisie (≈ 20–30 ms), puis le rendu (≈ 20–50 ms). Aller plus loin demanderait d'éviter les copies d'index à chaque commande, ou de virtualiser la grille.
- **Comportement identique**, vérifié :
  - Les scénarios du lot C (51 et 53 commandes), rejoués sur une démo fraîche : résultats et tables finales strictement identiques à ceux du lot D commité.
  - À l'écran, après une suite de saisies, congés, collages, Suppr et Ctrl + Z (par rôle et par prestation), la grille mise à jour pas à pas est identique case par case, infobulles comprises, à la grille recalculée au rechargement (46 et 211 lignes).
  - Échec forcé : retour à la valeur enregistrée, message d'erreur. Cinq saisies suivies d'un rechargement immédiat : toutes conservées.
  - Tests : le modèle mis à jour comparé au calcul complet sur 300 saisies aléatoires, les index partagés de la commande, la recopie suivie hors de la file (143 tests au total ; les tests échouent bien si l'on casse volontairement la mise à jour ou le partage).
