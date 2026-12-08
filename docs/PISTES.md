# Pistes de simplification — plan-charge-web

Idées étudiées mais non retenues pour l'instant. Elles ne font pas partie de la spécification ([SPEC.md](SPEC.md)).

## Intégrer le Réalisé au Staffing

*Étudiée le 08/12/2026 — mise de côté : pas de solution satisfaisante pour la granularité par prestation.*

### Idée

Le staffing et le réalisé portent sur les mêmes lignes (personne × prestation × jour) ; seule la période change : le passé est du réalisé, l'avenir du staffing. Un seul écran éviterait deux grilles quasi identiques.

- **Une seule grille Staffing, coupée par une ligne « aujourd'hui »** :
  - à droite, le staffing, modifiable, enregistré automatiquement ;
  - à gauche, le réalisé : pré-rempli depuis le staffing (en pointillés tant que la semaine n'est pas validée), puis saisi par le chef de projet.
- **Validation par semaine dans l'en-tête de colonne** : état (« À valider », « ✓ Validée par … ») et action « Valider la semaine » / « Rouvrir ».
- **Staffing passé figé** : une fois le jour passé, seul le réalisé se modifie.
- **Écarts visibles** : une cellule validée différente du staffé est marquée, le staffé en infobulle.
- **Menu** : Plan de charge · Staffing · Synthèses, plus ⚙ Paramètres.

### Points bloquants ou à trancher

1. **Granularité par prestation (bloquant).** Le réalisé se saisit par personne × prestation, alors que la grille Staffing montre une ligne par personne. Options envisagées, non satisfaisantes à ce stade :
   - déplier une personne par prestation, au moins sur les semaines passées ;
   - reprendre l'imputation du staffing et ne choisir la prestation que pour du hors staffing.
2. **Confort de saisie hebdomadaire.** L'écran Réalisé est pensé pour « je valide la semaine N pour toute l'équipe » ; dans un calendrier au jour, il faudrait un raccourci (clic sur l'en-tête de semaine → panneau de validation).
3. **Coûts hors équipe réels.** Ils n'ont pas leur place dans une grille de personnes : colonne « Réel » dans le Tableau du Plan de charge, ou dans Synthèses.
4. **Risque de confusion prévu / réalisé** dans les mêmes cellules : il faudrait une séparation nette (fond différent pour le passé, ligne « aujourd'hui », légende).

### Pour reprendre la piste

Trouver d'abord une réponse au point 1. Ensuite : maquetter dans le Staffing (échelle Jour), avec une semaine à valider, une personne dépliée par prestation et le panneau de validation ouvert ; retirer l'écran Réalisé ; mettre la spec à jour (menu, 3.5, vues).
