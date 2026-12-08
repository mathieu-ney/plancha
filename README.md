# PlanCha

**PlanCha** (dépôt `plan-charge-web`) : application de gestion de plan de charge et de calcul de rentabilité, paramétrable pour être réutilisée sur plusieurs projets.

**Stack :** React + TypeScript (Vite) · Supabase (PostgreSQL)

## Démarrage

```bash
npm install
cp .env.example .env.local   # puis renseigner l'URL et la clé anon Supabase
npm run dev
```

## Base de données

Le dossier `supabase/` contient la configuration et les migrations SQL (Supabase CLI) :

```bash
npx supabase start        # stack locale (Docker requis)
npx supabase db push      # appliquer les migrations sur le projet distant
```
