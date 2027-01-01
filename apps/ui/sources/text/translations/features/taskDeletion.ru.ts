import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: ({ title }) => title === null ? 'Удалить этот этап?' : `Удалить «${title}»?`,
    jobTitle: ({ title }) => title === null ? 'Удалить эту работу?' : `Удалить «${title}»?`,
    taskTitle: ({ title }) => title === null ? 'Удалить эту задачу?' : `Удалить «${title}»?`,
    confirmPhase: 'Удалить этап',
    confirmJob: 'Удалить работу',
    confirmTask: 'Удалить задачу',
    taskLabel: 'Задача',
    irreversible: 'Это действие нельзя отменить.',
    canStart: ({ count, names }) => count === 1 ? `После этого можно будет начать 1 задачу: ${names}.` : `После этого можно будет начать задачи (${count}): ${names}.`,
    andMore: ({ count }) => `ещё ${count}`,
    stayInJob: ({ count, job }) => count === 1 ? `Задача из этого этапа останется в «${job}», прямо в работе.` : `Задачи из этого этапа (${count}) останутся в «${job}», прямо в работе.`,
    orderStays: 'Что чего ждёт, не изменится.',
    nothingInside: 'Внутри ничего нет.',
    stayInList: ({ count }) => count === 1 ? 'Задача останется в вашем списке.' : `Задачи (${count}) останутся в вашем списке.`,
    incomplete: 'Некоторые задачи здесь нельзя открыть, поэтому от удаляемой могут зависеть и другие.',
}, {
    makeTask: 'Сделать задачей',
    made: 'Из этого шага создана задача',
    already: 'Из этого шага уже есть задача',
    failed: 'Не удалось сделать из этого шага задачу. Ничего не сохранено.',
    saveUnsure: 'Сохранение не подтверждено. Нажмите «Сделать задачей» ещё раз.',
    undoUnsure: 'Возможно, задача всё ещё есть. Посмотрите в «Задачах».',
}, {
    ready: ({ title }) => `«${title}»: готово к проверке`,
    accept: 'Примите или напишите, что нужно изменить',
    merge: 'Слейте или напишите, что нужно изменить',
    several: ({ count }) => `Задач: ${count}`,
});
