import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: ({ title }) => title === null ? 'Supprimer cette phase ?' : `Supprimer la phase « ${title} » ?`,
    jobTitle: ({ title }) => title === null ? 'Supprimer ce projet de travail ?' : `Supprimer le projet de travail « ${title} » ?`,
    taskTitle: ({ title }) => title === null ? 'Supprimer cette tâche ?' : `Supprimer « ${title} » ?`,
    confirmPhase: 'Supprimer la phase',
    confirmJob: 'Supprimer le projet de travail',
    confirmTask: 'Supprimer la tâche',
    taskLabel: 'Tâche',
    irreversible: 'Cette action est irréversible.',
    canStart: ({ count, names }) => count === 1 ? `1 tâche pourra alors commencer : ${names}.` : `${count} tâches pourront alors commencer : ${names}.`,
    andMore: ({ count }) => `${count} autres`,
    stayInJob: ({ count }) => count === 1 ? 'Sa tâche reste dans ce projet de travail.' : `Ses ${count} tâches restent dans ce projet de travail.`,
    stayInList: ({ count }) => count === 1 ? 'Sa tâche reste dans votre liste.' : `Ses ${count} tâches restent dans votre liste.`,
    incomplete: 'Certaines tâches ne peuvent pas être ouvertes ici ; d’autres peuvent donc en dépendre.',
}, {
    makeTask: 'En faire une tâche',
    made: 'Cette étape est maintenant une tâche',
    failed: 'Impossible de faire une tâche de cette étape. Rien n’a été enregistré.',
});
