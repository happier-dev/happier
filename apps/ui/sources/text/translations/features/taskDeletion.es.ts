import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: ({ title }) => title === null ? '¿Eliminar esta fase?' : `¿Eliminar «${title}»?`,
    jobTitle: ({ title }) => title === null ? '¿Eliminar este trabajo?' : `¿Eliminar «${title}»?`,
    taskTitle: ({ title }) => title === null ? '¿Eliminar esta tarea?' : `¿Eliminar «${title}»?`,
    confirmPhase: 'Eliminar la fase',
    confirmJob: 'Eliminar el trabajo',
    confirmTask: 'Eliminar la tarea',
    taskLabel: 'Tarea',
    irreversible: 'Esto no se puede deshacer.',
    canStart: ({ count, names }) => count === 1 ? `Entonces podrá empezar 1 tarea: ${names}.` : `Entonces podrán empezar ${count} tareas: ${names}.`,
    andMore: ({ count }) => `${count} más`,
    stayInJob: ({ count, job }) => count === 1 ? `Su tarea se queda en «${job}», directamente en el trabajo.` : `Sus ${count} tareas se quedan en «${job}», directamente en el trabajo.`,
    orderStays: 'Lo que espera a qué no cambia.',
    nothingInside: 'No hay nada dentro.',
    stayInList: ({ count }) => count === 1 ? 'Su tarea se queda en tu lista.' : `Sus ${count} tareas se quedan en tu lista.`,
    incomplete: 'Algunas tareas no se pueden abrir aquí, así que puede haber más que dependan de ella.',
}, {
    makeTask: 'Convertir en tarea',
    made: 'Este paso ya es una tarea',
    failed: 'No se pudo convertir este paso en tarea. No se guardó nada.',
    notLinked: 'Este paso ya es una tarea, pero no está vinculada a esta sesión.',
    linkUnsure: 'Este paso ya es una tarea. Puede que no esté vinculada a esta sesión.',
    link: 'Vincularla',
    saveUnsure: 'Puede que la tarea no se haya guardado. Mira en Tareas antes de volver a intentarlo.',
    undoUnsure: 'Puede que la tarea siga ahí. Mira en Tareas.',
});
