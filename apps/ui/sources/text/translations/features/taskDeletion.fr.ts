import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: ({ title }) => title === null ? 'Supprimer cette phase ?' : `Supprimer « ${title} » ?`,
    jobTitle: ({ title }) => title === null ? 'Supprimer ce projet de travail ?' : `Supprimer « ${title} » ?`,
    taskTitle: ({ title }) => title === null ? 'Supprimer cette tâche ?' : `Supprimer « ${title} » ?`,
    confirmPhase: 'Supprimer la phase',
    confirmJob: 'Supprimer le projet de travail',
    confirmTask: 'Supprimer la tâche',
    taskLabel: 'Tâche',
    irreversible: 'Cette action est irréversible.',
    canStart: ({ count, names }) => count === 1 ? `1 tâche pourra alors commencer : ${names}.` : `${count} tâches pourront alors commencer : ${names}.`,
    andMore: ({ count }) => `${count} autres`,
    stayInJob: ({ count, job }) => count === 1 ? `Sa tâche reste dans « ${job} », directement sous le projet de travail.` : `Ses ${count} tâches restent dans « ${job} », directement sous le projet de travail.`,
    orderStays: 'Ce qui attend quoi ne change pas.',
    nothingInside: 'Il n’y a rien dedans.',
    stayInList: ({ count }) => count === 1 ? 'Sa tâche reste dans votre liste.' : `Ses ${count} tâches restent dans votre liste.`,
    incomplete: 'Certaines tâches ne peuvent pas être ouvertes ici ; d’autres peuvent donc en dépendre.',
}, {
    makeTask: 'En faire une tâche',
    made: 'Cette étape est maintenant une tâche',
    already: 'Cette étape est déjà une tâche',
    failed: 'Impossible de faire une tâche de cette étape. Rien n’a été enregistré.',
    saveUnsure: 'Enregistrement non confirmé. Appuyez à nouveau sur « En faire une tâche ».',
    undoUnsure: 'La tâche est peut-être encore là. Regardez dans Tâches.',
}, {
    ready: ({ title }) => `« ${title} » est prête pour la revue`,
    accept: 'Acceptez-la ou dites ce qu’il faut changer',
    merge: 'Fusionnez-la ou dites ce qu’il faut changer',
    several: ({ count }) => `${count} tâches`,
});
