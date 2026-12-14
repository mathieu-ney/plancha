# Spécification fonctionnelle — PlanCha (plan-charge-web)

> Version 1.7 · 14/12/2026 · En relecture.
>
> 1.7 : **plus de validation du réalisé**. Toute semaine terminée compte comme réalisé : la saisie si elle existe, sinon le staffing (3.5, 4.5). À la place, une date indicative **« Réalisé vérifié jusqu'au … »** par projet, posée par le chef de projet, qui partage le passé en deux zones, vérifié puis non vérifié ; elle n'a aucun effet sur les indicateurs, les alertes ni la saisie (3.2, 5). L'alerte « Réalisé non validé » disparaît (4.4).
>
> 1.6 : **l'écran Réalisé est fusionné dans le Staffing** (5). Un seul calendrier : les semaines **passées** sont en mode réalisé (pré-rempli depuis le staffing, saisie et validation par semaine), la **semaine en cours** et les suivantes restent en mode staffing (3.5). Un collage, une semaine type ou un effacement ne chevauche jamais cette frontière (4.6). Le réalisé peut être saisi sur un congé (4.4). Les coûts hors équipe réels se saisissent depuis un bouton de l'écran Staffing (3.5). Menu : Plan de charge · Staffing · Synthèses.
>
> 1.5 : les **absences des ressources génériques** sont des jours, versionnés avec le plan (3.4). La répartition les calcule d'après un **taux de congés** (défaut 15 %, réglé dans Paramètres et modifiable à la répartition), en jours entiers régulièrement espacés, chaque ressource calculée seule ; on saisit aussi **« C »** dans le calendrier du plan (4.2). Le transfert d'une ressource générique à une personne ne transfère pas ses absences ; un jour sur un congé de la personne reste à pourvoir, signalé par un message temporaire (4.4). On saisit aussi « C » dans le Staffing : le congé va au référentiel et la charge du projet en trop ce jour-là redevient à pourvoir aussitôt (4.4).
>
> 1.4 : les deux calendriers (Staffing, Plan de charge) se regroupent **par rôle** ou **par prestation** (5). Retour arrière et Suppr effacent la sélection (4.6). Dans le Tableau du plan, la charge par rôle se saisit en **jours ou en ETP** (5).
>
> 1.3 : la **stratégie de répartition se choisit par ligne de charge** (prestation × rôle), versionnée avec le plan ; celle du rôle dans le projet devient la valeur par défaut. La répartition d'un couple phase × rôle place chaque prestation avec sa stratégie, en partageant les ressources génériques (3.2, 3.4, 4.2).
>
> 1.2 : la version de référence du plan de charge reste **modifiable tant que le projet n'a ni staffing ni réalisé** ; elle est figée dès le premier jour staffé ou réalisé (3.4, décision 4).
>
> 1.1 : seul le plan de charge est versionné ; le staffing est un état unique enregistré automatiquement (3.4, 4.3, décision 4). L'écran **Staffing**, présenté en calendrier, remplace l'onglet Calendrier (vue 5) ; menu : Plan de charge · Staffing · Réalisé · Synthèses, plus ⚙ Paramètres. Le « vendu HT » est remplacé par le **budget** de la prestation (3.3, 4.5). Règles d'imputation des retouches par prestation (4.2). Le réalisé est saisi et validé par le chef de projet (décision 6 bis). **L'écran Budget est fusionné dans le Plan de charge** : prestations et budgets se saisissent dans la vue Tableau du plan, et le **budget est versionné avec le plan** (cas de l'avenant, 3.3 et 3.4) ; les coûts hors équipe réels se saisissent dans le Réalisé (3.5), la consommation se lit dans Synthèses (vue Projet), les CJM se gèrent dans Paramètres (3.2).
>
> Périmètre : modèle de données et règles de calcul. Les écrans ne sont pas spécifiés ici : ils seront itérés sur une première version codée.

## 1. Objectif

Remplacer le Google Sheet « Suivi Temps BDN » (et les outils Runn / Novus qui l'alimentaient) par **un outil unique** pour, sur chaque projet :

- définir le budget (prestations) et le plan de charge par rôle ;
- planifier le staffing nominatif ;
- saisir le réalisé ;
- suivre les écarts (jours) et la marge (€, sur CJM).

**Hors périmètre** : imports Runn / Novus, reprise des données du Sheet, points d'effort et vélocité, valorisation au TJM de vente, gestion multi-utilisateurs (un seul utilisateur au départ).

**Prévu plus tard** : espace cross-projets (staffing de toutes les personnes sur tous les projets).

## 2. Principes

- **Un espace par projet.** Les données propres à un projet (paramétrage, budget, plan de charge, staffing, réalisé) ne sont visibles que dans son espace.
- **Référentiel partagé.** Les rôles, les personnes, leurs congés et les jours fériés sont communs à tous les projets ; chaque projet choisit ses membres. Ce partage permet de détecter une surcharge d'une personne tous projets confondus et prépare la future vue cross-projets. Dans un espace projet, la seule information visible sur les autres projets est la **charge totale** d'une ressource nominative ailleurs, par jour, sans détail des projets concernés.
- **Ressources.** Une **ressource générique** (ex. « Dev 1 ») porte le plan de charge par rôle avant le staffing ; une **ressource nominative** est une personne du référentiel affectée au projet.
- **Unité de temps** : le jour, par pas de **0,25 j** (0 / 0,25 / 0,5 / 0,75 / 1).
- **Le jour est la source de vérité.** Toute charge (plan, staffing, réalisé) est stockée par jour. La saisie par période (« du … au …, X j/jour ») n'est qu'un raccourci qui écrit des jours.
- **Un ordre de travail guidé mais flexible.** L'UX rend naturel l'enchaînement paramètres → plan de charge (budget et charge) → staffing → réalisé (par exemple : menu dans cet ordre, indication de l'étape suivante), sans l'imposer : on peut revenir à tout moment sur un écran précédent. Le niveau de guidage exact sera ajusté à l'usage.

## 3. Modèle de données

### 3.1 Référentiel global

| Entité | Champs principaux | Remarques |
|---|---|---|
| **Personne** | prénom, nom, actif | Annuaire partagé entre projets. |
| **Congé** | personne, date, jours (0,25 → 1) | Partagé entre projets. |
| **Jour férié** | date, libellé, type (calculé / ajouté / retiré) | Fériés français calculés automatiquement pour toutes les années ; ajouts et retraits manuels possibles. |
| **Rôle** | libellé court, libellé long, ordre, actif | Référentiel unique pour toute l'application. Ex. DP (Directeur de projet), CP, CF, LT, Dev, UX/UI. Nombre libre. |

### 3.2 Paramétrage d'un projet

| Entité | Champs principaux | Remarques |
|---|---|---|
| **Projet** | nom, date de début, date de fin, seuil de marge (défaut 20 %), taux de congés (défaut 15 %), réalisé vérifié jusqu'au (facultatif) | Bornes des calendriers et des calculs. *(1.7)* **Réalisé vérifié jusqu'au** : date indicative, posée par le chef de projet, jusqu'où il a revu le réalisé ; aucun effet sur les calculs, les alertes ni la saisie. Une marge sous le seuil s'affiche en orange. *(1.5)* Le **taux de congés** est la part des jours ouvrés où une ressource générique est absente ; un seul taux pour tous les rôles, proposé par défaut à chaque répartition (4.2). |
| **Phase** | projet, ordre, nom, date de début, date de fin | Ex. pré-lancement, conception, réalisation, recette, garantie. Nombre libre. |
| **Sprint** | projet, numéro, date de début, date de fin | Générés depuis la date de début du **Sprint 1** et une durée (en semaines), puis modifiables un par un. **Pas de Sprint 0** : avant le Sprint 1, seules les phases s'appliquent. |
| **Date clé** | projet, date, libellé | Jalons (kick-off, MEP…) affichés dans les calendriers. |
| **Rôle du projet** | projet, rôle, stratégie de répartition | Les rôles du référentiel utilisés par le projet. Stratégie : Disponibilité quotidienne / Finir au plus vite / Emploi du temps stable / Jours fixes pour le projet (cf. 4.2) ; c'est la stratégie **par défaut** des lignes de charge du rôle, chacune pouvant avoir la sienne (3.4). |
| **CJM** | rôle du projet, montant (€), date d'effet | Coût journalier moyen du rôle sur ce projet, historisé. Le CJM applicable à un jour est celui dont la date d'effet est la plus récente ≤ ce jour. |
| **Membre** | projet, personne, rôle | Une personne a **un rôle par projet**. |

### 3.3 Budget

| Entité | Champs principaux | Remarques |
|---|---|---|
| **Prestation** | projet, phase, libellé | **Une prestation appartient à une seule phase.** Non versionnée : elle appartient au projet et figure dans toutes les versions du plan, à 0 là où une version n'a rien pour elle ; son budget, sa charge et ses coûts sont portés par chaque version (cf. 3.4). **Suppression** possible seulement si rien n'a été engagé dessus : ni budget, ni charge, ni coût dans une version enregistrée, ni staffing, ni réalisé (le contenu de la version modifiée est effacé avec elle). Sinon on l'**arrête** : budget, charge (et charge planifiée) et coûts hors équipe passent à 0 dans la version modifiée ; staffing et réalisé restent. |
| **Coût hors équipe** | prestation, libellé, catégorie | Ex. licence, sous-traitance, frais. Le montant budgété est porté par la version (cf. 3.4) ; les montants réels sont saisis depuis l'écran Staffing (cf. 3.5). |

Le budget se saisit dans l'écran **Plan de charge** (vue Tableau, « + Prestation » par phase) ; il n'y a pas d'écran Budget distinct.

### 3.4 Plan de charge versionné et staffing

**Prévu = plan de charge + staffing.** Seul le **plan de charge**, budgets compris, est versionné (V1, V2…). Le **staffing** est un état unique, non versionné.

| Entité | Champs principaux | Remarques |
|---|---|---|
| **Version du plan** | projet, numéro, statut (brouillon / enregistrée), date, libellé ou commentaire | Une seule version en brouillon à la fois. Une version **enregistrée** est figée, sauf la version de référence tant que le projet n'a ni staffing ni réalisé (voir les règles ci-dessous) ; une nouvelle version part d'une copie de la dernière version enregistrée. |
| **Ligne de charge** | version, prestation, rôle, jours, stratégie de répartition (facultative) | « 25 j de Dev sur la prestation X ». C'est le plan de charge au niveau agrégé. Sans stratégie propre, la ligne suit celle du rôle dans le projet (3.2). Changer la stratégie d'une ligne rend la répartition de son couple phase × rôle « à refaire ». |
| **Budget de prestation** | version, prestation, budget (€) | Le budget du projet dans une version = somme des budgets de ses prestations. Un avenant se traduit par une nouvelle version dont les budgets changent ; l'écart à la version précédente est affiché. |
| **Budget coût hors équipe** | version, coût hors équipe, montant budgété (€) | |
| **Ressource générique** | projet, rôle, rang, libellé | Ex. « Développeur 1 », « Développeur 2 ». Créées par la répartition automatique ; communes aux versions (même rôle et même rang = même ressource). |
| **Charge planifiée (jour)** | version, prestation, rôle, ressource générique, date, jours | Plan de charge détaillé, porté par les ressources génériques. |
| **Absence planifiée (jour)** *(1.5)* | version, ressource générique, date, jours (0,25 → 1), origine (calculée / saisie à la main) | Jours où une ressource générique ne porte pas de charge. Calculées par la répartition (4.2) ou saisies « C » dans le calendrier du plan. Versionnées comme la charge planifiée : copiées dans une nouvelle version, figées avec une version enregistrée. Jamais sur un férié ni un week-end. |
| **Taux de congés du couple** *(1.5)* | version, phase, rôle, taux | Taux retenu à la dernière répartition du couple phase × rôle ; à défaut, celui du projet (3.2). |
| **Charge staffée (jour)** | projet, prestation, rôle, ressource nominative, ressource générique couverte (facultative), date, jours | Staffing : une personne du référentiel. **Non versionnée, enregistrée automatiquement** à chaque modification ; pas d'état brouillon. |

Règles :

- **Enregistrement du plan** : manuel (« Enregistrer la version »), avec un libellé facultatif (ex. « Après COPIL du 25/06 »). Tant qu'elle n'est pas enregistrée, la version est un brouillon.
- **Version de référence** : la dernière version **enregistrée**. Le staffing est toujours comparé à elle ; un brouillon n'a aucun effet sur le staffing, les écarts ni les alertes tant qu'il n'est pas enregistré.
- **Modification de la version de référence** : tant que le projet n'a **ni staffing ni réalisé** (aucun jour staffé, aucun jour ou semaine de réalisé saisi, aucun coût hors équipe réel), la version de référence reste modifiable directement, sans brouillon, à condition qu'aucun brouillon ne soit en cours. Ses modifications s'appliquent aussitôt aux synthèses et aux alertes. Dès le premier jour staffé ou réalisé, elle est **figée** : on passe par « Nouvelle version ». Si staffing et réalisé sont entièrement effacés, elle redevient modifiable. Les versions plus anciennes sont toujours figées.
- Enregistrer une nouvelle version **ne modifie pas** le staffing : seule la référence change, et les écarts sont recalculés.
- **Pas d'historique du staffing** (ni photo à l'enregistrement d'une version). Un journal des modifications pourra être ajouté plus tard si le besoin apparaît.
- **Reste à pourvoir** d'une ressource générique, par jour : sa charge planifiée dans la version de référence − les charges staffées qui la couvrent. Une ressource générique n'est affichée que tant qu'il lui reste une charge à pourvoir (remplacement partiel dans le temps ou en volume = seul le reliquat reste affiché).
- Les dates d'arrivée et de sortie d'une ressource générique (date et phase) sont **calculées** : premier et dernier jour où elle porte une charge planifiée.
- *(1.5)* Une ressource générique qui ne porte plus aucune charge planifiée disparaît, avec ses absences.

### 3.5 Réalisé

| Entité | Champs principaux | Remarques |
|---|---|---|
| **Charge réalisée (jour)** | projet, prestation, ressource nominative, date, jours | Non versionnée. Le rôle est celui du membre sur le projet. |
| **Coût hors équipe réel** | coût hors équipe, date, montant (€) | Saisi par le chef de projet en regard du montant budgété de la version de référence. *(1.6)* Depuis le bouton **Coûts hors équipe** de l'en-tête de l'écran Staffing (fenêtre : par coût, budgété, réel, reste ; ajout, modification, suppression d'un montant). |

- La saisie est **pré-remplie depuis le staffing** et reste ajustable ; seule la valeur enregistrée compte comme réalisé.
- *(1.6)* **Frontière staffing / réalisé** : le réalisé se saisit dans l'écran Staffing, sur les **semaines terminées** (avant la semaine en cours). La **semaine en cours** et les suivantes sont en mode staffing. Le staffing des semaines passées n'est plus modifiable : il reste conservé (référence de « Réalisé vs Prévu », 4.3) et sert de proposition au réalisé. Le lundi, la semaine qui vient de se terminer bascule en mode réalisé.
- *(1.7)* **États d'une semaine** (par personne) : *proposée* (rien de saisi : le staffing compte comme réalisé et s'affiche comme proposition) ou *saisie* (au moins une valeur modifiée : seule la saisie compte, zéros compris). **Plus de validation** ni de verrou : tout le réalisé reste modifiable ; une semaine saisie peut revenir à la proposition du staffing. Le réalisé validé avant la 1.7 est conservé comme saisi.
- *(1.7)* **Réalisé vérifié jusqu'au** (3.2) : repère indicatif du projet. Il ne change ni le consommé, ni les alertes, ni ce qui est modifiable.
- Prévu et Réalisé peuvent **déborder des dates de la phase** de leur prestation (prestation non terminée au passage à la phase suivante).

## 4. Règles de calcul

### 4.1 Jours ouvrés

Un jour ouvré est un jour du lundi au vendredi qui n'est pas férié. Pour une ressource nominative, un jour de congé réduit sa disponibilité du nombre de jours de congé.

### 4.2 Répartition automatique du plan de charge

Déclenchée depuis l'écran **Plan de charge**, sur une version modifiable (3.4), pour un couple **phase × rôle**. Les prestations de la phase qui portent le rôle sont placées **une par une**, dans l'ordre du Tableau, chacune selon **sa stratégie de répartition** : celle de sa ligne de charge, à défaut celle du rôle dans le projet (3.2). La stratégie se choisit dans le Tableau (détail de la prestation) ou dans le menu Répartir de la vue Calendrier.

#### Étapes communes

1. **Charge à répartir** : pour chaque prestation, D = sa ligne de charge pour le rôle.
2. **Jours disponibles** : les jours ouvrés de la phase, moins les absences de la ressource générique et la charge déjà placée sur elle par les prestations précédentes de la phase (**ressources partagées**).
3. **Absences** *(1.5)* : posées **avant** la charge, qui les contourne (voir « Absences des ressources génériques » ci-dessous).
4. **Nombre de ressources génériques** : le plus petit k permettant de placer D dans la phase avec la stratégie choisie, sans dépasser **1 j/jour** par ressource. Une prestation utilise d'abord les ressources qui ont encore de la place, puis ajoute des ressources de rang supérieur (une ressource déjà pleine est sautée). Les ressources génériques d'un rôle sont communes à toutes les phases : « Développeur 1 » en conception et en réalisation est la même ressource générique.
5. **Placement** selon la stratégie (ci-dessous). Pas de 0,25 j. **Tous les jours prévus sont placés** : le total réparti est égal à D.
6. **Par prestation** *(1.3)* : chaque prestation étant placée séparément, sa charge planifiée est exactement sa ligne de charge ; il n'y a plus de ventilation au prorata entre prestations.

#### Stratégies

| Stratégie | Intention | Règle de placement |
|---|---|---|
| **Disponibilité quotidienne** | Un peu chaque jour, sur toute la phase. | Chaque ressource reçoit D / k (arrondi à l'inférieur au 0,25 j, reliquat à la ressource de plus petit rang), réparti sur **tous ses jours disponibles**, arrondi à l'inférieur au 0,25 j ; le reliquat est placé par 0,25 j sur les **premiers jours** de la phase. |
| **Finir au plus vite** | Terminer la charge le plus tôt possible. | **Nombre de ressources** : le plus petit k dont la capacité cumulée sur la phase (1 j/jour, absences et charge déjà placée déduites) couvre D. **Placement** : les k ressources travaillent **en même temps** à pleine capacité dès le premier jour de la phase, jour après jour, jusqu'à épuisement de D (ex. 180 j sur 73 jours → 3 ressources à 60 j, et non 73 + 73 + 34). Le dernier jour peut porter une fraction (ex. 0,5 j). |
| **Emploi du temps stable** | Être présent **chaque semaine** de la phase. | Chaque ressource reçoit D / k. Quota hebdomadaire = part / nombre de semaines de la phase (ayant au moins un jour disponible), arrondi à l'inférieur au 0,25 j ; le reliquat est ajouté par 0,25 j aux premières semaines. Dans chaque semaine, le quota est **groupé** sur les premiers jours disponibles (ex. 0,5 j le lundi ; 1,5 j = 1 j lundi + 0,5 j mardi) ; les autres jours restent vides. |
| **Jours fixes pour le projet** | Toujours les mêmes jours de la semaine, facile à staffer. | Rythmes possibles : **1 j** (lun), **2 j** (lun, mar), **3 j** (lun → mer), **4 j** (lun → jeu), **5 j** (lun → ven) ; jours **entiers** uniquement (pas de demi-journée de rythme). Le rythme est **calculé** : le plus petit nombre de jours ≥ part / nombre de semaines. Il est appliqué chaque semaine dès le début de la phase jusqu'à épuisement de la part ; seul le dernier jour peut être partiel (reliquat au 0,25 j). Un jour du rythme férié ou absent **n'est pas déplacé** sur un autre jour de la semaine : la charge **glisse sur les semaines suivantes**, aux mêmes jours. Si la phase ne suffit pas, le rythme supérieur est pris ; au-delà de 5 j, une ressource de plus. |

#### Absences des ressources génériques *(1.5)*

- **Taux** : le taux de congés du projet (3.2, défaut 15 %) est proposé dans les fenêtres de répartition, **rôle par rôle**, et peut y être modifié ; le taux retenu est conservé pour le couple phase × rôle dans la version (3.4). Dans « Répartir » d'une prestation, changer le taux d'un rôle répartit à nouveau **tout le couple phase × rôle** (toutes ses prestations), après avertissement, puisque les absences concernent la ressource toutes prestations confondues.
- **Nombre de jours** : pour chaque ressource générique chargée dans la phase, absences = taux × jours ouvrés **de la phase** (hors fériés), **arrondi au jour entier le plus proche**. Ex. 15 % de 23 jours = 3,45 → 3 j ; 15 % de 5 jours = 0,75 → 1 j. Une ressource qui finit tôt (Finir au plus vite) a quand même ses absences réparties sur toute la phase.
- **Placement** : jours **entiers**, **régulièrement espacés** sur les jours ouvrés de la phase. Chaque ressource est calculée **seule**, sans décalage par rapport aux autres : les absences de plusieurs ressources tombent donc les mêmes jours, et le plan se réajuste à la main si besoin.
- **Congés saisis à la main** : on saisit **« C »** (1 j) ou **« 0,5C »** dans une cellule du calendrier du plan, aussi sur une sélection de plusieurs cellules ; **Suppr** retire l'absence ; Ctrl + Z annule. Refusé sur un férié ou un week-end. Sur un jour chargé, la charge du jour est **retirée** et un message indique quoi replacer (« 1 j de Lot 2 retiré : à replacer ») ; l'écart avec la ligne de charge reste signalé comme pour une retouche à la main.
- **Relancer la répartition** : toutes les absences des ressources du couple dans la phase sont recalculées, **congés saisis à la main compris : ils sont effacés**. La confirmation l'annonce avec leur nombre (« 3 j de congé saisis à la main seront effacés »).
- **Dates de phase modifiées** : les absences sont recalculées au prochain Répartir, comme la charge ; d'ici là, un congé saisi à la main reste à sa date et, s'il sort de la phase, reste visible mais ne compte plus.
- **ETP** : 1 ETP reste 5 j par semaine sur les jours ouvrés (5) ; les absences n'en sont pas déduites. Une charge de 1 ETP ne tient donc plus sur une seule ressource : la répartition en ajoute une pour le reliquat.

Le bouton **Réinitialiser** de l'écran Plan de charge efface la charge planifiée du couple phase × rôle de la version en brouillon, pour permettre une saisie manuelle. **Répartir** et **Réinitialiser** n'existent pas dans l'écran Staffing.

#### Retouches à la main et imputation par prestation

Les charges planifiées peuvent être retouchées jour par jour dans le calendrier du Plan de charge (version en brouillon). Chaque jour de charge planifiée étant rattaché à une prestation, une retouche est imputée ainsi :

- **Filtre « Prestation : Toutes »** (par défaut) — chaque quart de jour **ajouté** va à la prestation de la phase qui a le plus grand **manque** pour ce rôle (ligne de charge − jours planifiés) ; chaque quart de jour **retiré** est pris sur celle qui a le plus grand **excédent**, à défaut sur la plus grosse part du jour. À égalité : la première prestation de la phase.
- **Filtre sur une prestation** — les cellules n'affichent que la part de cette prestation, et toute retouche lui est imputée.
- L'info-bulle d'une cellule montre sa ventilation par prestation et la dernière imputation (ex. « +0,25 → Lot 2 »).
- Les **lignes de charge ne sont pas modifiées** par une retouche. Quand les jours planifiés d'un couple prestation × rôle diffèrent de sa ligne de charge, le Tableau le signale sur la cellule (ligne de charge et planifié au jour), et la phase × rôle porte l'état « retouché à la main ».

#### Cas de test

| # | Stratégie | Données | Résultat attendu |
|---|---|---|---|
| T1 | Disponibilité quotidienne | 25 j de Dev, phase de 20 jours ouvrés, sans absence | 2 ressources. Dev 1 : 12,5 j ; Dev 2 : 12,5 j. Chacune 0,5 j/jour sur 20 jours, plus 0,25 j sur ses 10 premiers jours. Total = 25 j. |
| T2 | Disponibilité quotidienne | 10 j de CP, phase de 23 jours ouvrés | 1 ressource. 0,25 j/jour = 5,75 j ; reliquat 4,25 j = 17 × 0,25 j ajoutés sur les 17 premiers jours (0,5 j/jour). Total = 10 j. |
| T3 | Disponibilité quotidienne | 18 j de LT, phase de 20 jours ouvrés, LT 1 avec 4 j d'absence sur la phase | 16 jours disponibles < 18 j → 2 ressources : 9 j chacune. |
| T4 | Toutes | Phase sans aucun jour ouvré | Répartition impossible : message d'erreur, rien n'est écrit. |
| T5 | Au plus vite | 25 j de Dev, phase de 20 jours ouvrés | 2 ressources en parallèle : 1 j/jour chacune les 12 premiers jours, puis Dev 1 seul le 13e jour (Dev 1 : 13 j, Dev 2 : 12 j). |
| T5b | Au plus vite | 180 j de Dev, phase de 73 jours ouvrés | 3 ressources en parallèle, 60 j chacune, fin au 60e jour. |
| T6 | Au plus vite | 7,5 j de LT, phase de 20 jours ouvrés | LT 1 : 1 j/jour les 7 premiers jours, 0,5 j le 8e jour. |
| T7 | Emploi du temps stable | 10 j de CP, phase de 20 semaines | 1 ressource. 0,5 j le premier jour disponible de chaque semaine (en général le lundi). |
| T8 | Emploi du temps stable | 23 j de CP, phase de 10 semaines | Quota 2,25 j/semaine, reliquat 0,5 j → semaines 1 et 2 : 2,5 j ; semaines 3 à 10 : 2,25 j. Semaine à 2,25 j = 1 j lun + 1 j mar + 0,25 j mer. |
| T9 | Jours fixes | 30 j de Dev, phase de 10 semaines | Besoin 3 j/semaine → rythme 3 j : lun → mer pendant 10 semaines. |
| T10 | Jours fixes | 26 j de Dev, phase de 10 semaines | Besoin 2,6 j/semaine → rythme 3 j : 8 semaines à 3 j (24 j), semaine 9 à 2 j, semaine 10 vide. |
| T11 | Jours fixes | 60 j de Dev, phase de 10 semaines | Besoin 6 j/semaine > 5 j → 2 ressources de 30 j chacune, rythme 3 j. |
| T12 | Jours fixes | 26 j de Dev, phase de 10 semaines, lundi de Pâques férié en semaine 4 | Rythme 3 j. Semaine 4 : mar, mer seulement (pas de rattrapage le jeudi) ; la charge glisse : 8 semaines à 3 j + semaine 4 à 2 j, fin en semaine 9. |
| T12b | Jours fixes | 30 j de Dev, phase de 10 semaines, lundi de Pâques férié | Rythme 3 j insuffisant (29 j de place) → rythme 4 j (lun → jeu), 1 ressource. |
| T12c | Jours fixes | 25 j de Dev, phase de 10 semaines | Besoin 2,5 j/semaine → rythme 3 j (pas de 2,5 j) : 8 semaines à 3 j, semaine 9 : 1 j le lundi. |
| T13 *(1.5)* | Toutes | Taux 15 %, phase de 20 jours ouvrés | 3 j d'absence par ressource chargée, un jour sur 6 à 7 environ ; Dev 1 et Dev 2 absents les mêmes jours. |
| T14 *(1.5)* | Toutes | Taux 15 %, phase de 20 jours ouvrés, Dev 1 avec 2 « C » saisis | La confirmation annonce « 2 j de congé saisis à la main seront effacés » ; après la répartition, Dev 1 a 3 absences calculées et plus aucun C. |
| T15 *(1.5)* | Toutes | Taux 0 % | Aucune absence calculée ; la répartition est celle des versions antérieures à 1.5. |

### 4.3 Comparaisons

| Comparaison | Référence | Niveau |
|---|---|---|
| Staffing vs plan de charge | plan de charge de la **version de référence** (dernière enregistrée) ; seules les charges staffées (personnes nommées) comptent comme staffées | rôle × prestation × phase et jour |
| Réalisé vs Prévu | staffing, complété du reste à pourvoir des ressources génériques | rôle × prestation × phase et jour |
| Prévu vs Budget | lignes de charge valorisées et budgets des prestations | prestation, phase, projet |

### 4.4 Alertes

| Niveau | Condition |
|---|---|
| **Élevée** | Total staffé ≠ total du plan de charge pour un couple rôle × prestation × phase. |
| **Élevée** | **Charge sur un congé** : une charge déjà staffée tombe sur un congé (saisi dans le Référentiel, ou « C » dans le Staffing d'un autre projet) ou sur un férié saisi après coup ; action Déplacer… (plus tard ou sur une autre personne). Un « C » saisi dans le Staffing du projet ne la déclenche pas : la charge en trop est retirée aussitôt. |
| **Élevée** | **Poste à pourvoir bientôt** : une ressource générique commence dans moins de 3 semaines sans personne nommée. |
| **Basse** | **Hors phase** : charge staffée avant le début ou après la fin de la phase de sa ligne (rôle × prestation). La position des jours à l'intérieur de la phase est libre : on ne compare pas le staffing à la répartition jour par jour du plan, qui n'est qu'une proposition. |
| **Basse** | Charge au-delà de 1 j/jour pour une personne (tous projets confondus). |

**Congés et jours fériés : blocage, pas d'alerte.** Le staffing refuse toute charge sur un jour férié, et toute charge au-delà de (1 − congé du jour) pour une personne nominative ; la répartition automatique les évite déjà. Un congé saisi sur un jour déjà staffé est toujours accepté ; ce qui arrive à la charge dépend de l'endroit de la saisie :
- *(1.5)* **Congé saisi « C » dans le Staffing** : « C » (1 j), « 0,5C » ou « 0C » (retire) dans une cellule d'une personne, aussi sur une sélection, pose le congé dans le **référentiel** (il vaut pour tous ses projets) ; Ctrl + Z annule ; Suppr n'efface que la charge, jamais le congé. Refusé sur un férié, un week-end ou une semaine terminée. La charge staffée **du projet** qui dépasse 1 − congé est **retirée aussitôt** et redevient à pourvoir, sans proposition de déplacement (message temporaire « 0,5 j de Lot 2 retiré : il reste à pourvoir ») ; celle des **autres projets** n'est pas touchée et relève de leur alerte « Charge sur un congé » (ci-dessous).
- **Congé saisi dans le Référentiel, ou férié ajouté** : la charge reste, et l'application propose aussitôt de la **déplacer**, soit **plus tard** (mêmes personne, rôle et prestation, sur ses prochains jours disponibles dans la phase), soit **sur une autre personne** du même rôle disponible ces jours-là. Tant que ce n'est pas fait (par exemple si le congé est saisi par quelqu'un d'autre dans le référentiel commun), une alerte **élevée** « Charge sur un congé » reste affichée avec la même action **Déplacer…**.

*(1.6)* **Le réalisé n'est pas bloqué par un congé** : on peut avoir travaillé un jour posé. La saisie est acceptée (total du jour ≤ 1 j) et la cellule garde le marquage du congé. Les jours fériés restent fermés à la saisie, comme dans le Réalisé jusqu'ici.

**Transfert d'une ressource générique à une personne** *(1.5)* : seuls les **jours de charge** sont transférés, jamais les absences de la ressource générique ; ses jours d'absence restent **vides** dans le staffing (ils ne sont pas remplis automatiquement, que la personne ait ou non des congés saisis ces jours-là). Un jour de charge tombant sur un **congé** de la personne **n'est pas transféré** : il reste à pourvoir sur la ressource générique, dont la charge planifiée ne change pas. Un **message temporaire** (bannière) liste ces jours à la fin du transfert ; rien n'est enregistré et aucune alerte ne reste dans Synthèses. La surcharge d'une personne occupée sur un autre projet est traitée comme aujourd'hui (alerte basse), transfert ou non.

### 4.5 Valorisation et marge

Pour une prestation :

- **Budget** = budget de la prestation dans la version considérée (la version de référence pour le staffing et le réalisé).
- **Coût équipe** = Σ (jours × CJM du rôle à la date du jour).
- **Coût hors équipe** = montants budgétés (Prévu) ou montants réels (Réalisé).
- **Marge** = budget − coût équipe − coût hors équipe ; **taux de marge** = marge / budget.

- **Consommé** = coût équipe réalisé + coût hors équipe réel. *(1.7)* Le réalisé couvre toutes les semaines terminées : la saisie si la semaine est saisie, sinon le staffing.
- **Attendu à date** = coût des charges planifiées au jour de la version de référence jusqu'à aujourd'hui (jours × CJM) + coûts hors équipe budgétés au prorata du temps écoulé de la prestation (premier au dernier jour planifié).
- **Coût final prévu** = consommé + Prévu des jours à venir valorisé + coûts hors équipe budgétés non encore engagés.

La marge est calculée en trois lectures : **Plan de charge** (lignes de charge de la version de référence), **Prévu** (charges staffées + reste à pourvoir) et **Réalisé** (charges réalisées). La lecture Réalisé (**marge réelle** = budget − coût équipe réalisé − coût hors équipe réel) n'est affichée que pour une prestation **terminée** (plus aucun reste à faire) ; pour une phase, quand toutes ses prestations sont terminées ; pour le projet, elle est calculée sur les prestations terminées uniquement. *(Lecture Réalisé non affichée dans les vues pour l'instant, jugée inutile au 08/12.)* Elle se consolide par phase et pour le projet.

### 4.6 Sélection, somme et semaine type dans les calendriers

S'applique aux deux calendriers : **Staffing** et **Plan de charge** (vue Calendrier, version en brouillon).

#### Sélection et somme

- **Sélectionner** : cliquer-glisser (rectangle personnes × colonnes), Maj + clic ou Maj + flèches pour étendre, Ctrl + clic pour ajouter ou retirer une cellule isolée, clic sur un en-tête de ligne ou de colonne pour la ligne ou la colonne entière, Échap pour vider.
- **Barre de sélection** fixe en bas du calendrier : **somme en jours**, nombre de cellules, moyenne par cellule (ex. « Somme 12,5 j · 18 cellules · moyenne 0,69 j »). Pas de coût.
- Disponible à **toutes les échelles** (Jour, Sprint, Mois, Phases) : une cellule agrégée compte pour sa valeur.
- Une ligne de total (rôle, prestation) n'est pas recomptée quand ses lignes de détail sont aussi sélectionnées.
- Les cellules non modifiables (jours fériés) peuvent être sélectionnées : elles entrent dans la somme, jamais dans une modification.

#### Copier-coller et semaine type

- Disponible **à l'échelle Jour uniquement** (aux autres échelles une cellule est un agrégat).
- **Ctrl + C** copie la sélection ; **Ctrl + V** la colle à partir de la cellule active. Si la destination sélectionnée est plus grande que le bloc copié, le bloc est **répété** pour la remplir.
- Quand la sélection couvre des semaines entières, la barre de sélection propose **Répéter… jusqu'au [date]**, avec un aperçu avant validation (nombre de semaines, cellules modifiées, écart de total par ligne, jours non placés).
- **Alignement sur les jours de la semaine** : un lundi se colle sur un lundi.
- **Écrasement** : le bloc remplace les valeurs de la destination, zéros compris.
- **Jours bloqués** : un jour férié ou un congé (dans la limite de 1 − congé du jour) ne reçoit pas la valeur prévue ; elle n'est **pas reportée**. Les jours non placés sont listés dans l'aperçu puis dans un message (« 3 j non placés : 14/07 férié, congé de Hugo du 10 au 14/08 »), et l'écart éventuel avec le plan remonte dans les Alertes.
- *(1.6)* **Frontière staffing / réalisé** (Staffing) : un collage, une semaine type, un Retour arrière ou un Suppr s'applique d'un **seul côté** de la frontière (3.5). Si la destination la chevauche, l'action est refusée avec un message (« La sélection chevauche le réalisé et le staffing : agissez sur l'un ou l'autre »). La source d'un Ctrl + C peut être n'importe où (copier une semaine réalisée vers le futur est permis). **Répéter… jusqu'au** n'existe que côté staffing. Côté réalisé, un collage passe la semaine de chaque personne concernée à l'état *saisie*.
- Pas de borne de phase : coller au-delà de la phase d'une ligne est permis et produit, le cas échéant, une alerte « Hors phase ».
- **Retour arrière** retire 0,25 j à chaque cellule sélectionnée (1 → 0,75 → 0,5 → 0,25 → 0) ; **Suppr** la remet à 0. Mêmes règles qu'un collage (imputation par prestation).
- **Ctrl + Z** annule le dernier collage ou effacement en une seule fois.
- Dans le **Plan de charge**, un collage est une retouche à la main : chaque jour modifié est imputé selon les règles ci-dessus (4.2, retouches et imputation par prestation).

## 5. Vues

Les vues sont organisées **par rôle** : la ligne du rôle porte le plan de charge de référence, suivie des personnes staffées puis des ressources génériques restant à pourvoir. Pas de vue nominative séparée.

| Vue | Contenu |
|---|---|
| **Staffing** | Présenté en **calendrier** (il n'y a pas d'onglet Calendrier distinct). Sélecteur d'échelle **Jour · Sprint · Mois · Phases** : mêmes lignes à toutes les échelles, seules les colonnes changent ; cliquer une colonne ouvre l'échelle Jour sur cette période. En **Jour** : une colonne par jour, charge (0,25 → 1), jours fériés et congés identifiables d'un coup d'œil, en-têtes mois, semaine, sprint, phase, dates clés ; pour une personne, la charge prévue sur ses autres projets est signalée. Lignes **groupées par rôle** (la prestation d'une case apparaît au survol) ou **par phase puis par prestation** : un groupe par phase (repliable, total de la phase), puis un sous-groupe par prestation de la référence, avec une ligne par personne (ou reste à pourvoir) précédée du code de son rôle ; la case ne montre alors que la charge de cette prestation, et une saisie lui est imputée ; à l'échelle Jour, une ligne « à pourvoir » n'apparaît que si elle a un reste sur la prestation dans les semaines affichées. Le choix est commun aux deux calendriers et conservé. Saisie et modification directes du staffing (enregistrement automatique) ; saisie par période. La ligne Prévu du rôle est en **lecture seule** (elle se modifie dans l'écran Plan de charge). En **Sprint** (plus une colonne « avant / hors sprints »), **Mois** et **Phases** : lecture seule, totaux de jours par période avec écart au plan. L'en-tête affiche la version de référence du plan et l'état d'enregistrement du staffing. Sélection avec somme, copier-coller et semaine type : voir 4.6. *(1.6)* **Réalisé intégré** : à gauche de la semaine en cours (trait « aujourd'hui »), les semaines terminées sont en mode réalisé (3.5). Une cellule non saisie montre la proposition du staffing en grisé ; une cellule saisie, la valeur saisie, avec une marque quand elle diffère du staffé (« Staffé : x j » au survol). Un **clic droit** sur une cellule passée d'une personne propose **Revenir au staffing** quand sa semaine est saisie. *(1.7)* Plus de validation. La date « réalisé vérifié jusqu'au » partage les semaines terminées en **deux zones** : avant = **vérifié**, après (jusqu'à la semaine en cours) = **non vérifié**. Une ligne **Réalisé** en haut du calendrier les montre comme deux bandes continues : « ✓ Vérifié » (vert discret) puis « Non vérifié » (orange discret) ; dans la grille, la zone non vérifiée est légèrement teintée. Un clic sur une semaine de la ligne Réalisé déplace la frontière au vendredi de cette semaine (en avant ou en arrière) ; l'en-tête résume (« Réalisé vérifié jusqu'au 27/11 · 2 semaines non vérifiées », ou « Réalisé non vérifié ») et permet de choisir ou d'effacer la date. Réalisé hors staffing : regroupé par prestation, « + Personne » sous la prestation ; regroupé par rôle, une saisie sur une cellule sans staffing de la semaine demande la prestation. Les lignes « à pourvoir » sont en lecture seule dans le passé. Aux échelles **Sprint, Mois, Phases** : réalisé (saisi ou proposé) sur les semaines passées + staffing sur les suivantes, avec écart au plan. Bouton **Coûts hors équipe** dans l'en-tête (3.5). |
| **Plan de charge** | Sur la version en brouillon, ou sur la version de référence tant que le projet n'a ni staffing ni réalisé (3.4) ; « Enregistrer la version ». Un bandeau indique si la version est modifiable ou figée. Vue **Tableau** : prestations par phase (« + Prestation »), budget, lignes de charge par rôle saisies **en jours ou en ETP** (1 ETP = 5 j/semaine sur les jours ouvrés hors fériés de la phase de la prestation ; stockage en jours au 0,25 j près ; ligne de phase en ETP de la phase, Total projet = somme des ETP des phases ; choix conservé), coûts hors équipe budgétés, coût et marge, écarts à la version de référence. Vue **Calendrier** : ressources génériques groupées par rôle ou par phase puis prestation (même sélecteur que le Staffing ; par prestation, seules les ressources chargées sur la prestation dans les semaines affichées apparaissent, et une retouche est imputée à la prestation du groupe) ; « + Ressource » en bas de chaque groupe ajoute une ressource existante du rôle ou une **nouvelle** ressource générique (rang suivant), créée à la première charge saisie : sans charge, elle disparaît ; répartition automatique et Réinitialiser, retouches à la main. *(1.5)* Absences : cellule hachurée, saisie « C » / « 0,5C » (4.2) ; le total d'absences d'une ressource apparaît au survol de son libellé (plus de champ de saisie à côté du libellé) ; les fenêtres de répartition affichent le taux de congés de chaque rôle, modifiable. Dans la vue Calendrier : sélection avec somme, copier-coller et semaine type (4.6). |
| **Projet** (menu Synthèses) | Toujours sur la **version de référence** (un brouillon n'y entre pas). Trois indicateurs, chacun avec un verdict coloré : **Où en est-on ?** (consommé − attendu à date, en avance / conforme / en retard à ±5 %, principal écart ; *(1.7)* mention « réalisé vérifié jusqu'au JJ/MM · N semaines non vérifiées », pour information), **Où va-t-on ?** (marge prévue, seuil 20 %, écart à la marge du plan de charge), **Ce qui reste à régler** (alertes élevées, reste à pourvoir et prochaine arrivée à pourvoir, liens vers les Alertes et le Staffing). Chaque indicateur porte un petit graphique (barre de consommation, jauge de marge 0–40 % avec seuil, anneau de couverture du staffing). Une carte **Versions du plan de charge** compare les versions enregistrées (et le brouillon, signalé comme tel) : budget, coût du plan valorisé, marge et jours. Budget, consommé et jours se lisent dans la ligne Total du tableau. Tableau par phase et prestation : Plan / Prévu (écart au plan) / Réalisé / Reste à faire en jours ; budget, barre de consommation (consommé, coût final prévu, trait de l'**attendu à date** ; la barre entière représente le budget, un dépassement prévu remplit la barre en hachuré rouge ; un consommé en avance de plus de 5 % sur l'attendu est signalé), coût final prévu et marge prévue (= Restant) en €. Pas de marge réelle affichée. Une prestation se déplie **par rôle** (pas de détail par personne), avec dates d'arrivée et de sortie et le reste à pourvoir des ressources génériques. Pas de filtre : la vue porte sur tout le projet (le détail par rôle s'obtient en dépliant une prestation). Pas d'export dans cette version. |
| **Alertes** (menu Synthèses) | Sélecteur **Projet · Alertes** dans l'écran Synthèses, avec le nombre d'alertes élevées et basses. Staffing comparé à la **version de référence**, recalculé à chaque modification du staffing. Une liste unique, sans filtre : **Élevées** — *Total différent du plan* (rôle, phase · prestation, mini-barre plan vs staffé, écart en jours, explication) *Charge sur un congé* (personne, congé, jours à déplacer, action Déplacer…) et *Poste à pourvoir bientôt* (ressource générique, date d'arrivée, jours staffés) —, puis **Basses** regroupées par type : *Hors phase* (mini-frise phase et dépassement, jours staffés avant ou après, dates), *Surcharge* (plus d'1 j par jour ; personne, charge par jour, période, répartition entre projets). Chaque ligne mène au Staffing filtré sur le couple ou la personne concernée. |
| **Paramètres** (⚙) | Une seule page, sans menu latéral, en cartes : Projet (dont le taux de congés, 1.5), Phases (frise avec sprints et dates clés, contrôle de contiguïté, réordonnancement), Sprints (génération depuis le Sprint 1 et une durée, puis modification un par un), Dates clés, Rôles et CJM (stratégie de répartition, CJM historisé par date d'effet), Membres (un rôle par personne, signalement des autres projets). **Enregistrement automatique, non versionné.** Modifier les dates d'une phase marque la répartition de ses rôles « à refaire » dans le Plan de charge (brouillon) ; le staffing n'est jamais modifié. Les rôles, personnes, congés et jours fériés se gèrent dans le référentiel commun. |

**Menu d'un projet** *(1.6)* : Plan de charge · Staffing · Synthèses (le réalisé se saisit dans le Staffing), plus **⚙ Paramètres** (phases, sprints, rôles et stratégies, CJM, membres).

## 6. Données de démonstration

**Pas de reprise des données du Sheet BDN.** Un **jeu de données fictives**, inspiré de la structure du Sheet, sert aux **tests en local** : il est chargé automatiquement dans la base Supabase locale (seed) à chaque réinitialisation, et n'est jamais chargé dans la base de production. Il contient :

- un projet fictif d'environ 11 mois, découpé en 5 phases (pré-lancement, conception, réalisation en sprints de 3 semaines, recette et déploiement, garantie) avec quelques dates clés (kick-off, MEP…) ;
- les rôles DP, CP, CF, LT, Dev, UX/UI, avec des CJM fictifs ;
- une dizaine de prestations, avec des budgets réalistes (quelques milliers à quelques centaines de milliers d'euros), et quelques coûts hors équipe ;
- un plan de charge V1 puis V2 (enregistrées), un staffing sur 8 à 10 personnes fictives, quelques congés et du réalisé sur la première partie du projet (*1.7* : vérifié jusqu'au 27/11). *(1.5)* Les versions du plan sont réparties avec le taux de congés par défaut (15 %).

Aucun nom, client, montant ou identifiant réel n'est repris.

## 7. Décisions complémentaires (validées le 08/12/2026)

### Répartition et plan de charge

1. **Ressources communes aux phases** (4.2, étape 4) : Dev 1 est la même ressource générique dans toutes les phases.
2. **Période des absences** (4.2, étape 3) : *remplacée en 1.5* — taux de congés appliqué phase par phase, sur toute la phase (4.2, « Absences des ressources génériques »).
3. **Relancer la répartition** : relancer la répartition d'un couple phase × rôle **écrase** les charges des ressources génériques de ce couple (y compris les retouches manuelles), après confirmation. Le staffing n'est jamais modifié. *(1.5)* Les congés saisis « C » à la main sont effacés aussi ; la confirmation en donne le nombre.

### Versions

4. **Création d'une version** (révisée en 1.1) : une nouvelle version du plan est créée explicitement (« Nouvelle version ») en brouillon, à partir d'une copie de la dernière version enregistrée, puis enregistrée manuellement. Le staffing n'est pas versionné et ne crée jamais de version. *(1.2)* Avant tout staffing ou réalisé, la version de référence se modifie directement (3.4) : un outil utilisé par un chef de projet, sans accès concurrents, n'a pas besoin de figer un plan que personne n'exécute encore.

### Réalisé

5. **Pré-remplissage** : la suggestion issue du staffing est affichée et reste ajustable. *(1.7)* Elle compte comme réalisé tant que la semaine n'est pas saisie ; plus de validation.
6. **Prestation du réalisé** : la prestation est reprise du staffing ; on ne la choisit que pour un réalisé hors staffing.
6 bis. **Qui saisit** (ajouté en 1.1) : le réalisé est saisi par le **chef de projet**, pour toute l'équipe. *(1.7)* Il indique jusqu'où il l'a revu par la date « réalisé vérifié jusqu'au », sans validation ni verrou.
6 ter. **Écran du réalisé** (ajouté en 1.6) : plus d'écran Réalisé ; le réalisé se saisit dans le calendrier du Staffing, sur les semaines terminées. La semaine en cours reste en staffing.

### Vues et calculs

7. **Restant** (vue Projet) : Restant = Budget − Prévu (comme le Sheet). Ajout d'un **Reste à faire** = Prévu des jours futurs (à partir d'aujourd'hui).
8. **Coûts hors équipe dans les vues par période** : non ventilés par sprint / mois ; visibles uniquement dans la vue Projet et la marge.
9. **Cohérence des phases** : les phases sont contiguës, sans chevauchement, et couvrent toute la période du projet (contrôle à la saisie).