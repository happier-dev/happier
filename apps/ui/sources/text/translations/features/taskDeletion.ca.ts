import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: 'Vols suprimir aquesta fase?',
    jobTitle: 'Vols suprimir aquesta feina?',
    canStart: ({ count, names }) => count === 1 ? `Llavors podrà començar 1 tasca: ${names}.` : `Llavors podran començar ${count} tasques: ${names}.`,
    andMore: ({ count }) => `${count} més`,
    stayIn: ({ count, title }) => count === 1 ? `La seva tasca es queda a ${title}.` : `Les seves ${count} tasques es queden a ${title}.`,
    stayInList: ({ count }) => count === 1 ? 'La seva tasca es queda a la teva llista.' : `Les seves ${count} tasques es queden a la teva llista.`,
    incomplete: 'Algunes tasques no es poden obrir aquí, i n’hi pot haver més que en depenguin.',
}, {
    makeTask: 'Converteix en tasca',
    made: 'Aquest pas ja és una tasca',
    failed: 'No s’ha pogut convertir aquest pas en tasca. No s’ha desat res.',
});
