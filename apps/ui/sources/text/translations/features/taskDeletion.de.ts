import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: ({ title }) => title === null ? 'Diese Phase löschen?' : `„${title}“ löschen?`,
    jobTitle: ({ title }) => title === null ? 'Diesen Auftrag löschen?' : `„${title}“ löschen?`,
    taskTitle: ({ title }) => title === null ? 'Diese Aufgabe löschen?' : `„${title}“ löschen?`,
    confirmPhase: 'Phase löschen',
    confirmJob: 'Auftrag löschen',
    confirmTask: 'Aufgabe löschen',
    taskLabel: 'Aufgabe',
    irreversible: 'Dies kann nicht rückgängig gemacht werden.',
    canStart: ({ count, names }) => count === 1 ? `1 Aufgabe kann dann beginnen: ${names}.` : `${count} Aufgaben können dann beginnen: ${names}.`,
    andMore: ({ count }) => `${count} weitere`,
    stayInJob: ({ count, job }) => count === 1 ? `Die Aufgabe darin bleibt in „${job}“, direkt unter dem Auftrag.` : `Die ${count} Aufgaben darin bleiben in „${job}“, direkt unter dem Auftrag.`,
    orderStays: 'Was worauf wartet, bleibt gleich.',
    nothingInside: 'Es ist nichts darin.',
    stayInList: ({ count }) => count === 1 ? 'Die Aufgabe darin bleibt in deiner Liste.' : `Die ${count} Aufgaben darin bleiben in deiner Liste.`,
    incomplete: 'Einige Aufgaben lassen sich hier nicht öffnen, daher können weitere davon abhängen.',
}, {
    makeTask: 'Als Aufgabe anlegen',
    made: 'Aus diesem Schritt eine Aufgabe gemacht',
    failed: 'Aus diesem Schritt konnte keine Aufgabe werden. Es wurde nichts gespeichert.',
    notLinked: 'Aus diesem Schritt eine Aufgabe gemacht, aber sie ist nicht mit dieser Session verknüpft.',
    linkUnsure: 'Aus diesem Schritt eine Aufgabe gemacht. Vielleicht ist sie nicht mit dieser Session verknüpft.',
    link: 'Verknüpfen',
    saveUnsure: 'Die Aufgabe wurde vielleicht nicht gespeichert. Sieh unter „Aufgaben“ nach, bevor du es erneut versuchst.',
    undoUnsure: 'Die Aufgabe ist vielleicht noch da. Sieh unter „Aufgaben“ nach.',
});
