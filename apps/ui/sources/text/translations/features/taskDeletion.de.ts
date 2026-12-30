import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: ({ title }) => title === null ? 'Diese Phase löschen?' : `Die Phase „${title}“ löschen?`,
    jobTitle: ({ title }) => title === null ? 'Diesen Auftrag löschen?' : `Den Auftrag „${title}“ löschen?`,
    taskTitle: ({ title }) => title === null ? 'Diese Aufgabe löschen?' : `„${title}“ löschen?`,
    confirmPhase: 'Phase löschen',
    confirmJob: 'Auftrag löschen',
    confirmTask: 'Aufgabe löschen',
    taskLabel: 'Aufgabe',
    irreversible: 'Dies kann nicht rückgängig gemacht werden.',
    canStart: ({ count, names }) => count === 1 ? `1 Aufgabe kann dann beginnen: ${names}.` : `${count} Aufgaben können dann beginnen: ${names}.`,
    andMore: ({ count }) => `${count} weitere`,
    stayInJob: ({ count }) => count === 1 ? 'Die Aufgabe darin bleibt in diesem Auftrag.' : `Die ${count} Aufgaben darin bleiben in diesem Auftrag.`,
    stayInList: ({ count }) => count === 1 ? 'Die Aufgabe darin bleibt in deiner Liste.' : `Die ${count} Aufgaben darin bleiben in deiner Liste.`,
    incomplete: 'Einige Aufgaben lassen sich hier nicht öffnen, daher können weitere davon abhängen.',
}, {
    makeTask: 'Als Aufgabe anlegen',
    made: 'Aus diesem Schritt eine Aufgabe gemacht',
    failed: 'Aus diesem Schritt konnte keine Aufgabe werden. Es wurde nichts gespeichert.',
});
