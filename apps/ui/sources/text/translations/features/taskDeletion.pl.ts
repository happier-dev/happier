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
    already: 'Z tego kroku jest już zadanie',
    failed: 'Nie udało się zrobić zadania z tego kroku. Nic nie zapisano.',
    saveUnsure: 'Nie udało się potwierdzić zapisu. Ponownie wybierz „Zrób z tego zadanie”.',
    undoUnsure: 'Zadanie może nadal istnieć. Zajrzyj do Zadań.',
}, {
    ready: ({ title }) => `„${title}” jest do przeglądu`,
    accept: 'Zaakceptuj albo napisz, co ma się zmienić',
    merge: 'Scal albo napisz, co ma się zmienić',
    several: ({ count }) => count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 10 || count % 100 >= 20) ? `${count} zadania` : `${count} zadań`,
});
