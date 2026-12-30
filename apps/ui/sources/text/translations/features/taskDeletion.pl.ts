import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: 'Usunąć ten etap?',
    jobTitle: 'Usunąć tę pracę?',
    canStart: ({ count, names }) => count === 1 ? `Będzie można wtedy zacząć 1 zadanie: ${names}.` : `Będzie można wtedy zacząć zadania (${count}): ${names}.`,
    andMore: ({ count }) => `jeszcze ${count}`,
    stayIn: ({ count, title }) => count === 1 ? `Jego zadanie zostaje w ${title}.` : `Zadania z niego (${count}) zostają w ${title}.`,
    stayInList: ({ count }) => count === 1 ? 'Zadanie z niego zostaje na twojej liście.' : `Zadania z niego (${count}) zostają na twojej liście.`,
    incomplete: 'Niektórych zadań nie można tu otworzyć, więc może od niego zależeć więcej.',
}, {
    makeTask: 'Zrób z tego zadanie',
    made: 'Z tego kroku powstało zadanie',
    failed: 'Nie udało się zrobić zadania z tego kroku. Nic nie zapisano.',
});
