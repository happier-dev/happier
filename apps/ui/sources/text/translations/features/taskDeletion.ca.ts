import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: ({ title }) => title === null ? 'Vols suprimir aquesta fase?' : `Vols suprimir «${title}»?`,
    jobTitle: ({ title }) => title === null ? 'Vols suprimir aquesta feina?' : `Vols suprimir «${title}»?`,
    taskTitle: ({ title }) => title === null ? 'Vols suprimir aquesta tasca?' : `Vols suprimir «${title}»?`,
    confirmPhase: 'Suprimeix la fase',
    confirmJob: 'Suprimeix la feina',
    confirmTask: 'Suprimeix la tasca',
    taskLabel: 'Tasca',
    irreversible: 'Això no es pot desfer.',
    canStart: ({ count, names }) => count === 1 ? `Llavors podrà començar 1 tasca: ${names}.` : `Llavors podran començar ${count} tasques: ${names}.`,
    andMore: ({ count }) => `${count} més`,
    stayInJob: ({ count, job }) => count === 1 ? `La seva tasca es queda a «${job}», directament a la feina.` : `Les seves ${count} tasques es queden a «${job}», directament a la feina.`,
    orderStays: 'El que espera què no canvia.',
    nothingInside: 'No hi ha res a dins.',
    stayInList: ({ count }) => count === 1 ? 'La seva tasca es queda a la teva llista.' : `Les seves ${count} tasques es queden a la teva llista.`,
    incomplete: 'Algunes tasques no es poden obrir aquí, i n’hi pot haver més que en depenguin.',
}, {
    makeTask: 'Converteix en tasca',
    made: 'Aquest pas ja és una tasca',
    already: 'Ja hi ha una tasca d’aquest pas',
    failed: 'No s’ha pogut convertir aquest pas en tasca. No s’ha desat res.',
    saveUnsure: 'No s’ha confirmat el desament. Torna a prémer «Converteix en tasca».',
    undoUnsure: 'Potser la tasca encara hi és. Mira-ho a Tasques.',
}, {
    ready: ({ title }) => `«${title}» és a punt per revisar`,
    accept: 'Accepta-la o digues què ha de canviar',
    merge: 'Fusiona-la o digues què ha de canviar',
    several: ({ count }) => `${count} tasques`,
});
