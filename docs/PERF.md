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
| A — Gains rapides | Formateur de nombres partagé ; fériés et infos de chaque jour calculés une fois ; rectangle de sélection sans redessiner la grille ; totaux Sprint / Mois / Phases pré-calculés ; largeur recalculée au redimensionnement seulement | à faire |
| B — Rendu ligne par ligne | Lignes en composants mémorisés ; sélection et saisie dans un petit état commun écouté par ligne ; infobulles calculées au survol | à faire |
| C — Règles d'écriture en code pur | Imputation, congés, collages, affectation, réalisé, retouches du plan : sortis de `src/data` vers `src/domain`, testés ; la couche de données lit, applique, écrit la différence | à faire |
| D — Projet en mémoire, saisie immédiate | Projet chargé une fois ; chaque saisie appliquée tout de suite puis enregistrée en arrière-plan (retour arrière si erreur) ; fin du rechargement global après chaque écriture | à faire |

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
