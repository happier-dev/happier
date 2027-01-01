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
    already: 'Questo passaggio è già un’attività',
    failed: 'Impossibile trasformare questo passaggio in attività. Non è stato salvato nulla.',
    saveUnsure: 'Salvataggio non confermato. Premi di nuovo «Trasforma in attività».',
    undoUnsure: 'L’attività potrebbe esserci ancora. Guarda in Attività.',
}, {
    ready: ({ title }) => `«${title}» è pronta per la revisione`,
    accept: 'Accettala o di’ che cosa deve cambiare',
    merge: 'Uniscila o di’ che cosa deve cambiare',
    several: ({ count }) => `${count} attività`,
});
