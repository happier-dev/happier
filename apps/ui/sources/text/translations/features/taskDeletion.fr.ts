import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: 'Supprimer cette phase ?',
    jobTitle: 'Supprimer ce projet de travail ?',
    canStart: ({ count, names }) => count === 1 ? `1 tâche pourra alors commencer : ${names}.` : `${count} tâches pourront alors commencer : ${names}.`,
    andMore: ({ count }) => `${count} autres`,
    stayIn: ({ count, title }) => count === 1 ? `Sa tâche reste dans ${title}.` : `Ses ${count} tâches restent dans ${title}.`,
    stayInList: ({ count }) => count === 1 ? 'Sa tâche reste dans votre liste.' : `Ses ${count} tâches restent dans votre liste.`,
    incomplete: 'Certaines tâches ne peuvent pas être ouvertes ici ; d’autres peuvent donc en dépendre.',
}, {
    makeTask: 'En faire une tâche',
    made: 'Cette étape est maintenant une tâche',
    failed: 'Impossible de faire une tâche de cette étape. Rien n’a été enregistré.',
});
