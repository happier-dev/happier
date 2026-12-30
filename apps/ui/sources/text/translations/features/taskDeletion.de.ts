import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: 'Diese Phase löschen?',
    jobTitle: 'Diesen Auftrag löschen?',
    canStart: ({ count, names }) => count === 1 ? `1 Aufgabe kann dann beginnen: ${names}.` : `${count} Aufgaben können dann beginnen: ${names}.`,
    andMore: ({ count }) => `${count} weitere`,
    stayIn: ({ count, title }) => count === 1 ? `Ihre Aufgabe bleibt in ${title}.` : `Ihre ${count} Aufgaben bleiben in ${title}.`,
    stayInList: ({ count }) => count === 1 ? 'Die Aufgabe darin bleibt in deiner Liste.' : `Die ${count} Aufgaben darin bleiben in deiner Liste.`,
    incomplete: 'Einige Aufgaben lassen sich hier nicht öffnen, daher können weitere davon abhängen.',
}, {
    makeTask: 'Als Aufgabe anlegen',
    made: 'Aus diesem Schritt eine Aufgabe gemacht',
    failed: 'Aus diesem Schritt konnte keine Aufgabe werden. Es wurde nichts gespeichert.',
});
