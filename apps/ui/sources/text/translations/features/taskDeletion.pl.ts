import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: ({ title }) => title === null ? 'Usunąć ten etap?' : `Usunąć „${title}”?`,
    jobTitle: ({ title }) => title === null ? 'Usunąć tę pracę?' : `Usunąć „${title}”?`,
    taskTitle: ({ title }) => title === null ? 'Usunąć to zadanie?' : `Usunąć „${title}”?`,
    confirmPhase: 'Usuń etap',
    confirmJob: 'Usuń pracę',
    confirmTask: 'Usuń zadanie',
    taskLabel: 'Zadanie',
    irreversible: 'Tej operacji nie można cofnąć.',
    canStart: ({ count, names }) => count === 1 ? `Będzie można wtedy zacząć 1 zadanie: ${names}.` : `Będzie można wtedy zacząć zadania (${count}): ${names}.`,
    andMore: ({ count }) => `jeszcze ${count}`,
    stayInJob: ({ count, job }) => count === 1 ? `Zadanie pozostanie w „${job}”, bezpośrednio w tej pracy.` : `Zadania z tego etapu (${count}) pozostaną w „${job}”, bezpośrednio w tej pracy.`,
    orderStays: 'To, co na co czeka, się nie zmieni.',
    nothingInside: 'Nic w nim nie ma.',
    stayInList: ({ count }) => count === 1 ? 'Zadanie z niego zostaje na twojej liście.' : `Zadania z niego (${count}) zostają na twojej liście.`,
    incomplete: 'Niektórych zadań nie można tu otworzyć, więc może od niego zależeć więcej.',
}, {
    makeTask: 'Zrób z tego zadanie',
    made: 'Z tego kroku powstało zadanie',
    failed: 'Nie udało się zrobić zadania z tego kroku. Nic nie zapisano.',
    notLinked: 'Z tego kroku powstało zadanie, ale nie jest połączone z tą sesją.',
    linkUnsure: 'Z tego kroku powstało zadanie. Może nie być połączone z tą sesją.',
    link: 'Połącz',
    saveUnsure: 'Zadanie mogło się nie zapisać. Zanim spróbujesz ponownie, zajrzyj do Zadań.',
    undoUnsure: 'Zadanie może nadal istnieć. Zajrzyj do Zadań.',
});
