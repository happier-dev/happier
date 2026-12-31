import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: ({ title }) => title === null ? 'Eliminare questa fase?' : `Eliminare «${title}»?`,
    jobTitle: ({ title }) => title === null ? 'Eliminare questo lavoro?' : `Eliminare «${title}»?`,
    taskTitle: ({ title }) => title === null ? 'Eliminare questa attività?' : `Eliminare «${title}»?`,
    confirmPhase: 'Elimina la fase',
    confirmJob: 'Elimina il lavoro',
    confirmTask: 'Elimina l’attività',
    taskLabel: 'Attività',
    irreversible: 'Questa azione non può essere annullata.',
    canStart: ({ count, names }) => count === 1 ? `1 attività potrà iniziare: ${names}.` : `${count} attività potranno iniziare: ${names}.`,
    andMore: ({ count }) => `altre ${count}`,
    stayInJob: ({ count, job }) => count === 1 ? `La sua attività resta in «${job}», direttamente nel lavoro.` : `Le sue ${count} attività restano in «${job}», direttamente nel lavoro.`,
    orderStays: 'Ciò che aspetta cosa non cambia.',
    nothingInside: 'Non contiene nulla.',
    stayInList: ({ count }) => count === 1 ? 'La sua attività resta nel tuo elenco.' : `Le sue ${count} attività restano nel tuo elenco.`,
    incomplete: 'Alcune attività non si possono aprire qui, quindi altre potrebbero dipenderne.',
}, {
    makeTask: 'Trasforma in attività',
    made: 'Questo passaggio ora è un’attività',
    failed: 'Impossibile trasformare questo passaggio in attività. Non è stato salvato nulla.',
    notLinked: 'Questo passaggio ora è un’attività, ma non è collegata a questa sessione.',
    linkUnsure: 'Questo passaggio ora è un’attività. Potrebbe non essere collegata a questa sessione.',
    link: 'Collegala',
    saveUnsure: 'L’attività potrebbe non essere stata salvata. Guarda in Attività prima di riprovare.',
    undoUnsure: 'L’attività potrebbe esserci ancora. Guarda in Attività.',
});
