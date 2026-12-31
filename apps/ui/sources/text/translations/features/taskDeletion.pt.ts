import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: ({ title }) => title === null ? 'Eliminar esta fase?' : `Eliminar «${title}»?`,
    jobTitle: ({ title }) => title === null ? 'Eliminar este trabalho?' : `Eliminar «${title}»?`,
    taskTitle: ({ title }) => title === null ? 'Eliminar esta tarefa?' : `Eliminar «${title}»?`,
    confirmPhase: 'Eliminar a fase',
    confirmJob: 'Eliminar o trabalho',
    confirmTask: 'Eliminar a tarefa',
    taskLabel: 'Tarefa',
    irreversible: 'Esta ação não pode ser desfeita.',
    canStart: ({ count, names }) => count === 1 ? `1 tarefa poderá então começar: ${names}.` : `${count} tarefas poderão então começar: ${names}.`,
    andMore: ({ count }) => `mais ${count}`,
    stayInJob: ({ count, job }) => count === 1 ? `A sua tarefa fica em «${job}», diretamente no trabalho.` : `As suas ${count} tarefas ficam em «${job}», diretamente no trabalho.`,
    orderStays: 'O que espera pelo quê não muda.',
    nothingInside: 'Não há nada lá dentro.',
    stayInList: ({ count }) => count === 1 ? 'A sua tarefa fica na sua lista.' : `As suas ${count} tarefas ficam na sua lista.`,
    incomplete: 'Algumas tarefas não podem ser abertas aqui, por isso pode haver mais a depender dela.',
}, {
    makeTask: 'Transformar em tarefa',
    made: 'Este passo agora é uma tarefa',
    already: 'Este passo já é uma tarefa',
    failed: 'Não foi possível transformar este passo em tarefa. Nada foi salvo.',
    saveUnsure: 'O salvamento não foi confirmado. Pressione “Transformar em tarefa” novamente.',
    undoUnsure: 'Talvez a tarefa ainda exista. Veja em Tarefas.',
}, {
    ready: ({ title }) => `“${title}” está pronta para revisão`,
    accept: 'Aceite ou diga o que deve mudar',
    merge: 'Mescle ou diga o que deve mudar',
    several: ({ count }) => `${count} tarefas`,
});
