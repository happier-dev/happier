import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: 'Eliminare questa fase?',
    jobTitle: 'Eliminare questo lavoro?',
    canStart: ({ count, names }) => count === 1 ? `1 attività potrà iniziare: ${names}.` : `${count} attività potranno iniziare: ${names}.`,
    andMore: ({ count }) => `altre ${count}`,
    stayIn: ({ count, title }) => count === 1 ? `La sua attività resta in ${title}.` : `Le sue ${count} attività restano in ${title}.`,
    stayInList: ({ count }) => count === 1 ? 'La sua attività resta nel tuo elenco.' : `Le sue ${count} attività restano nel tuo elenco.`,
    incomplete: 'Alcune attività non si possono aprire qui, quindi altre potrebbero dipenderne.',
}, {
    makeTask: 'Trasforma in attività',
    made: 'Questo passaggio ora è un’attività',
    failed: 'Impossibile trasformare questo passaggio in attività. Non è stato salvato nulla.',
});
