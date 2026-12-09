import { Card } from '../ui/components'

const LOTS: Record<string, string> = {
  'Plan de charge': 'lots 2 et 3 : prestations, budgets, lignes de charge, versions, répartition automatique',
  Staffing: 'lot 4 : calendrier Jour · Sprint · Mois · Phases',
  Réalisé: 'lot 5 : saisie et validation hebdomadaires',
  Synthèses: 'lot 6 : vue Projet et Alertes',
}

/** Écran pas encore construit. */
export function PlaceholderScreen({ title, projectId }: { title: string; projectId: string }) {
  return (
    <>
      <div className="page-head">
        <h1>{title}</h1>
      </div>
      <Card title="À venir">
        <p>Cet écran arrive au {LOTS[title]}.</p>
        <p className="muted">
          En attendant, le paramétrage du projet se fait dans{' '}
          <a href={`#/p/${projectId}/parametres`}>⚙ Paramètres</a>.
        </p>
      </Card>
    </>
  )
}
