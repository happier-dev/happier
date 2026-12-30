import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: 'Удалить этот этап?',
    jobTitle: 'Удалить эту работу?',
    canStart: ({ count, names }) => count === 1 ? `После этого можно будет начать 1 задачу: ${names}.` : `После этого можно будет начать задачи (${count}): ${names}.`,
    andMore: ({ count }) => `ещё ${count}`,
    stayIn: ({ count, title }) => count === 1 ? `Задача из него останется в «${title}».` : `Задачи из него (${count}) останутся в «${title}».`,
    stayInList: ({ count }) => count === 1 ? 'Задача останется в вашем списке.' : `Задачи (${count}) останутся в вашем списке.`,
    incomplete: 'Некоторые задачи здесь нельзя открыть, поэтому от удаляемой могут зависеть и другие.',
}, {
    makeTask: 'Сделать задачей',
    made: 'Из этого шага создана задача',
    failed: 'Не удалось сделать из этого шага задачу. Ничего не сохранено.',
});
