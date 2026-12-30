import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: 'Eliminar esta fase?',
    jobTitle: 'Eliminar este trabalho?',
    canStart: ({ count, names }) => count === 1 ? `1 tarefa poderá então começar: ${names}.` : `${count} tarefas poderão então começar: ${names}.`,
    andMore: ({ count }) => `mais ${count}`,
    stayIn: ({ count, title }) => count === 1 ? `A sua tarefa fica em ${title}.` : `As suas ${count} tarefas ficam em ${title}.`,
    stayInList: ({ count }) => count === 1 ? 'A sua tarefa fica na sua lista.' : `As suas ${count} tarefas ficam na sua lista.`,
    incomplete: 'Algumas tarefas não podem ser abertas aqui, por isso pode haver mais a depender dela.',
}, {
    makeTask: 'Transformar em tarefa',
    made: 'Este passo agora é uma tarefa',
    failed: 'Não foi possível transformar este passo em tarefa. Nada foi salvo.',
});
