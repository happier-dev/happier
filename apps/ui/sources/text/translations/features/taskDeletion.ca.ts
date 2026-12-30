import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: ({ title }) => title === null ? 'Vols suprimir aquesta fase?' : `Vols suprimir la fase «${title}»?`,
    jobTitle: ({ title }) => title === null ? 'Vols suprimir aquesta feina?' : `Vols suprimir la feina «${title}»?`,
    taskTitle: ({ title }) => title === null ? 'Vols suprimir aquesta tasca?' : `Vols suprimir «${title}»?`,
    confirmPhase: 'Suprimeix la fase',
    confirmJob: 'Suprimeix la feina',
    confirmTask: 'Suprimeix la tasca',
    taskLabel: 'Tasca',
    irreversible: 'Això no es pot desfer.',
    canStart: ({ count, names }) => count === 1 ? `Llavors podrà començar 1 tasca: ${names}.` : `Llavors podran començar ${count} tasques: ${names}.`,
    andMore: ({ count }) => `${count} més`,
    stayInJob: ({ count }) => count === 1 ? 'La seva tasca es queda en aquesta feina.' : `Les seves ${count} tasques es queden en aquesta feina.`,
    stayInList: ({ count }) => count === 1 ? 'La seva tasca es queda a la teva llista.' : `Les seves ${count} tasques es queden a la teva llista.`,
    incomplete: 'Algunes tasques no es poden obrir aquí, i n’hi pot haver més que en depenguin.',
}, {
    makeTask: 'Converteix en tasca',
    made: 'Aquest pas ja és una tasca',
    failed: 'No s’ha pogut convertir aquest pas en tasca. No s’ha desat res.',
});
